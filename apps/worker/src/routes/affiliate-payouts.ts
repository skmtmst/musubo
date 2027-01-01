import {deletePayoutCsvFiles} from '../services/affiliate-payout-files.js';
import { extendedStatementExpiresAt, extendedStatementUntilText, formatYen } from '@line-crm/shared';
import { simplePdf } from '../services/affiliate-statement-pdf.js';
import { customerDownloadEntry } from '../services/download-entrypoints.js';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { Hono, type Context, type Next } from 'hono';
import {
  claimOrGetAffiliateStatement,
  claimStatementRecovery,
  closeAffiliateAccountSettlement,
  confirmAffiliateStatementFile,
  type AffiliatePayoutBatch,
  consumeStepUpGrant,
  createAffiliatePayoutBatch,
  decryptCredential,
  extendAffiliateStatement,
  getAffiliatePayoutBatchExport,
  getAffiliatePayoutDownload,
  getAffiliateStatementReplay,
  getClosedAccountSettlement,
  listUnpaidAccountSettlements,
  getIssuedAffiliateStatement,
  getStatementNoticeState,
  markAffiliatePayoutExported,
  prepareAffiliateStatement,
  previewAffiliateAccountSettlement,
  releaseStatementRecovery,
  STATEMENT_EXTENSION_ACTION,
  rollbackUnstoredAffiliateStatement,
  statementFileState,
  statementLinkState,
  type AffiliateStatementFileState,
  type AffiliateStatementSnapshot,
  type StoredAffiliateStatementRecord,
  countApprovalNotices,
  tenantDueForPurgeCondition,
  tenantDueForPurgeParams,
} from '@line-crm/db';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { auditLog } from '../lib/audit-log.js';
import { adminSessionTokenHashFromRequest, sha256Hex } from '../middleware/auth.js';
import { requireRole } from '../middleware/role-guard.js';
import { getVisibleLineAccountScope } from '../services/account-access.js';
import {
  affiliateStatementNoticeKey,
  buildAffiliateStatementOutboundMeta,
  currentStatementNotice,
  statementNoticeFor,
  deliverAffiliateStatementNotice,
  statementExtensionProblem,
} from '../services/affiliate-notifier.js';

export const affiliatePayouts = new Hono<Env>();

type AffiliatePermission =
  | 'affiliate.report.view'
  | 'affiliate.settlement.close'
  | 'affiliate.payout.export';

export function affiliatePermission(permission: AffiliatePermission) {
  return async (c: Context<Env>, next: Next) => {
    const staff = c.get('staff');
    if (!staff || (staff.role === 'staff' && !staff.permissionKeys?.includes(permission))) {
      return c.json({ success: false, error: 'この操作を行う権限がありません' }, 403);
    }
    await next();
  };
}

export function tenantId(c: Context<Env>): string {
  return c.get('staff')?.tenantId ?? DEFAULT_TENANT_ID;
}

export async function accountVisible(c: Context<Env>, lineAccountId: string): Promise<boolean> {
  const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
  return scope.allowedAccountIds.includes(lineAccountId);
}

function validIso(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));
}

function idempotencyKey(c: Context<Env>): string | null {
  const value = c.req.header('Idempotency-Key')?.trim() ?? '';
  return value.length >= 8 && value.length <= 200 ? value : null;
}

function positiveVersion(value: unknown): number | null {
  return Number.isInteger(value) && Number(value) > 0 ? Number(value) : null;
}

function randomToken(bytes = 32): string {
  const value = crypto.getRandomValues(new Uint8Array(bytes));
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function csvCell(value: string | number): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  // Spreadsheet applications interpret these prefixes even in quoted CSV cells.
  const raw = String(value);
  const text = /^[=+@\-\t\r\n]/.test(raw) ? "'" + raw : raw;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}


affiliatePayouts.get(
  '/api/affiliate-settlements/preview',
  affiliatePermission('affiliate.report.view'),
  async (c) => {
    const lineAccountId = c.req.query('lineAccountId')?.trim();
    const periodFrom = c.req.query('periodFrom');
    const periodTo = c.req.query('periodTo');
    if (!lineAccountId || !validIso(periodFrom) || !validIso(periodTo) || Date.parse(periodFrom) > Date.parse(periodTo)) {
      return c.json({ success: false, error: '対象アカウントと正しい締め期間を指定してください' }, 400);
    }
    if (!await accountVisible(c, lineAccountId)) {
      return c.json({ success: false, error: '締め対象が見つかりません' }, 404);
    }
    try {
      const data = await previewAffiliateAccountSettlement(c.env.DB, {
        tenantId: tenantId(c), lineAccountId, periodFrom, periodTo,
      });
      const notices = await countApprovalNotices(c.env.DB, { tenantId: tenantId(c), lineAccountId });
      return c.json({ success: true, data: { ...data, approvalNoticesLeft: notices.refused, approvalNoticesUnknown: notices.unknown } });
    } catch (error) {
      throw error;
    }
  },
);

affiliatePayouts.get(
  '/api/affiliate-settlements/unpaid',
  requireRole('owner', 'admin'),
  affiliatePermission('affiliate.report.view'),
  async (c) => {
    const lineAccountId = c.req.query('lineAccountId')?.trim();
    const offset = Number(c.req.query('offset') ?? 0);
    if (!lineAccountId || !Number.isSafeInteger(offset) || offset < 0) {
      return c.json({ success: false, error: '対象アカウントと読み出す位置を確認してください' }, 400);
    }
    if (!await accountVisible(c, lineAccountId)) {
      return c.json({ success: false, error: '締め対象が見つかりません' }, 404);
    }
    const data = await listUnpaidAccountSettlements(c.env.DB, {
      tenantId: tenantId(c), lineAccountId, offset,
    });
    return c.json({ success: true, data });
  },
);

/*
 * 締めたあと画面を離れても、明細発行・CSV準備を再開できるよう、
 * 期間で締め済み台帳を引き直す口。締め直しではなく既存台帳の読み出し。
 */
affiliatePayouts.get(
  '/api/affiliate-settlements/current',
  requireRole('owner', 'admin'),
  affiliatePermission('affiliate.report.view'),
  async (c) => {
    const lineAccountId = c.req.query('lineAccountId')?.trim();
    const periodFrom = c.req.query('periodFrom');
    const periodTo = c.req.query('periodTo');
    if (!lineAccountId || !validIso(periodFrom) || !validIso(periodTo) || Date.parse(periodFrom) > Date.parse(periodTo)) {
      return c.json({ success: false, error: '対象アカウントと正しい締め期間を指定してください' }, 400);
    }
    if (!await accountVisible(c, lineAccountId)) {
      return c.json({ success: false, error: '締め対象が見つかりません' }, 404);
    }
    try {
      const data = await getClosedAccountSettlement(c.env.DB, {
        tenantId: tenantId(c), lineAccountId, periodFrom, periodTo,
        settlementId: c.req.query('settlementId') || undefined,
      });
      return c.json({ success: true, data });
    } catch (error) {
      throw error;
    }
  },
);

affiliatePayouts.post(
  '/api/affiliate-settlements',
  requireRole('owner', 'admin', 'staff'),
  affiliatePermission('affiliate.settlement.close'),
  inputJsonBoundary(), async (c) => {
    auditLog(c, 'affiliate.settlement.close', { kind: 'affiliate-settlement' });
    const key = idempotencyKey(c);
    type CloseBody = {
      lineAccountId?: unknown; periodFrom?: unknown; periodTo?: unknown; expectedPreviewVersion?: unknown;
    };
    const body = await c.req.json<CloseBody>().catch((): CloseBody => ({}));
    if (!key || typeof body.lineAccountId !== 'string' || !validIso(body.periodFrom)
      || !validIso(body.periodTo) || Date.parse(body.periodFrom) > Date.parse(body.periodTo)
      || typeof body.expectedPreviewVersion !== 'string' || !/^[a-f0-9]{64}$/.test(body.expectedPreviewVersion)) {
      return inputError(c, { success: false, error: '締め期間、版、再実行キーを確認してください' }, 400, ["lineAccountId","periodFrom","periodTo","expectedPreviewVersion"]);
    }
    if (!await accountVisible(c, body.lineAccountId)) {
      return c.json({ success: false, error: '締め対象が見つかりません' }, 404);
    }
    try {
      // 版は入れない。見た対象が変わっても、同じキーなら同じ締めの送り直しとして扱う。
      const requestFingerprint = await sha256Hex(JSON.stringify({
        lineAccountId: body.lineAccountId, periodFrom: body.periodFrom, periodTo: body.periodTo,
      }));
      const result = await closeAffiliateAccountSettlement(c.env.DB, {
        tenantId: tenantId(c), lineAccountId: body.lineAccountId,
        periodFrom: body.periodFrom, periodTo: body.periodTo,
        expectedPreviewVersion: body.expectedPreviewVersion,
        actorId: c.get('staff')!.id, idempotencyKey: key, requestFingerprint,
      });
      if (result.kind === 'empty') return c.json({ success: false, error: '締める成果がありません。何も締めていません', code: 'NOTHING_TO_CLOSE' }, 409);
      if (result.kind === 'changed') return c.json({ success: false, error: '締める成果か差し引きが変わりました。何も締めていません', code: 'VERSION_CONFLICT' }, 409);
      if (result.kind === 'unsynced_rewards') {
        return c.json({
          success: false, code: 'REWARD_SYNC_LEFT',
          error: '取り消しか承認の反映が終わっていない成果があるため、まだ締められません。何も締めていません',
          data: { count: result.count, unfixableCount: result.unfixableCount, friendNames: result.friendNames },
        }, 409);
      }
      if (result.kind === 'debit_left') {
        return c.json({
          success: false, code: 'DEDUCTION_LEFT',
          error: '差し引いた分を、もう一度返す必要がある人がいるため、まだ締められません。何も締めていません',
          data: { affiliateCount: result.affiliateCount, amount: result.amount },
        }, 409);
      }
      if (result.kind === 'too_many') return c.json({ success: false, error: '成果が多すぎて、一度に締められません。何も締めていません', code: 'TOO_MANY_TO_CLOSE' }, 409);
      if (result.kind === 'idempotency_conflict') return c.json({ success: false, error: '同じ再実行キーが別の入力に使われています', code: 'IDEMPOTENCY_CONFLICT' }, 409);
      return c.json({ success: true, data: result }, result.kind === 'created' ? 201 : 200);
    } catch (error) {
      throw error;
    }
  },
);

function payoutAlreadyExported(batch: AffiliatePayoutBatch) {
  return {
    success: false, error: 'この締めの別の振込データはすでに書き出されています',
    code: 'PAYOUT_SETTLEMENT_ALREADY_EXPORTED', data: { batch },
  };
}

const nothingToTransfer = (
  c: Context<Env>,
  excluded?: { excludedDeletedCount?: number; excludedDeletedAmount?: number },
) =>
  (excluded?.excludedDeletedCount ?? 0) > 0
    ? c.json({
        success: false,
        error: '削除済みの紹介者は口座の情報を消したため自動では振り込めません。手で精算してください',
        code: 'NOTHING_TO_TRANSFER',
        data: {
          excludedDeletedCount: excluded!.excludedDeletedCount,
          excludedDeletedAmount: excluded!.excludedDeletedAmount ?? 0,
        },
      }, 409)
    : c.json({ success: false, error: '全員が差し引きなどで0円のため、振り込む相手がいません', code: 'NOTHING_TO_TRANSFER' }, 409);
const amountMismatch = (c: Context<Env>) =>
  c.json({ success: false, error: '金額が合いません。運営へお問い合わせください', code: 'PAYOUT_AMOUNT_MISMATCH' }, 409);

affiliatePayouts.post(
  '/api/affiliate-payout-batches',
  requireRole('owner', 'admin', 'staff'),
  affiliatePermission('affiliate.payout.export'),
  inputJsonBoundary(), async (c) => {
    auditLog(c, 'affiliate.payout.create', { kind: 'affiliate-payout-batch' });
    const key = idempotencyKey(c);
    type BatchBody = {
      lineAccountId?: unknown; settlementId?: unknown; expectedVersion?: unknown; bankFormat?: unknown;
    };
    const body = await c.req.json<BatchBody>().catch((): BatchBody => ({}));
    const version = positiveVersion(body.expectedVersion);
    if (!key || typeof body.lineAccountId !== 'string' || typeof body.settlementId !== 'string'
      || !version || body.bankFormat !== 'zengin_csv') {
      return inputError(c, { success: false, error: '支払対象、版、銀行形式、再実行キーを確認してください' }, 400, ["lineAccountId","settlementId","expectedVersion","bankFormat"]);
    }
    if (!await accountVisible(c, body.lineAccountId)) {
      return c.json({ success: false, error: '支払対象が見つかりません' }, 404);
    }
    try {
      const requestFingerprint = await sha256Hex(JSON.stringify(body));
      const result = await createAffiliatePayoutBatch(c.env.DB, {
        tenantId: tenantId(c), lineAccountId: body.lineAccountId,
        settlementId: body.settlementId, expectedVersion: version,
        bankFormat: 'zengin_csv', actorId: c.get('staff')!.id,
        idempotencyKey: key, requestFingerprint,
      });
      if (result.kind === 'not_found') return c.json({ success: false, error: '支払対象が見つかりません' }, 404);
      if (result.kind === 'amount_mismatch') return amountMismatch(c);
      if (result.kind === 'nothing_to_transfer') return nothingToTransfer(c, result);
      if (result.kind === 'bank_missing') return c.json({ success: false, error: '振込先が未登録の紹介者がいます', code: 'PAYOUT_BANK_MISSING', missingAffiliateIds: result.missingAffiliateIds }, 409);
      if (result.kind === 'already_exists') return c.json({
        success: false, error: 'この締めの振込データはすでにあります',
        code: 'PAYOUT_BATCH_ALREADY_EXISTS', data: { batch: result.batch },
      }, 409);
      if (result.kind === 'changed' || result.kind === 'idempotency_conflict') {
        return c.json({ success: false, error: '支払対象または再実行キーが競合しました', code: 'VERSION_CONFLICT' }, 409);
      }
      return c.json({ success: true, data: result.batch }, result.kind === 'created' ? 201 : 200);
    } catch (error) {
      throw error;
    }
  },
);

affiliatePayouts.post(
  '/api/affiliate-payout-batches/:id/export',
  requireRole('owner', 'admin', 'staff'),
  affiliatePermission('affiliate.payout.export'),
  inputJsonBoundary(), async (c) => {
    auditLog(c, 'affiliate.payout.export', { kind: 'affiliate-payout-batch', id: c.req.param('id') });
    const key = idempotencyKey(c);
    type ExportBody = { lineAccountId?: unknown; expectedVersion?: unknown };
    const body = await c.req.json<ExportBody>().catch((): ExportBody => ({}));
    const version = positiveVersion(body.expectedVersion);
    if (!key || typeof body.lineAccountId !== 'string' || !version) {
      return inputError(c, { success: false, error: '支払バッチ、版、再実行キーを確認してください' }, 400, ["lineAccountId","expectedVersion"]);
    }
    const lineAccountId = body.lineAccountId;
    const batchId = c.req.param('id');
    if (!batchId || !await accountVisible(c, lineAccountId)) {
      return c.json({ success: false, error: '支払バッチが見つかりません' }, 404);
    }
    try {
      const exportData = await getAffiliatePayoutBatchExport(c.env.DB, {
        tenantId: tenantId(c), lineAccountId, batchId,
      });
      if (!exportData) return c.json({ success: false, error: '支払バッチが見つかりません' }, 404);
      const deletionRunning = async () => !!await c.env.DB.prepare(`SELECT 1 FROM operation_audit d JOIN affiliates a ON a.friend_id=d.target_id JOIN affiliate_settlement_lines sl ON sl.affiliate_id=a.id WHERE sl.settlement_id=? AND d.target_kind='customer_deletion' AND d.action='deleting' AND json_extract(d.detail_json,'$.leaseUntil')>? LIMIT 1`).bind(exportData.batch.settlement_id,Date.now()).first();
      const deletionResponse = () => c.json({success:false,error:'お客さまの削除中です。少し待ってから、もう一度押してください',code:'CUSTOMER_DELETION_RUNNING'},409);
      if (await deletionRunning()) return deletionResponse();
      const storedObject = exportData.batch.export_object_key ? await c.env.IMAGES.head(exportData.batch.export_object_key) : null;
      const requestFingerprint = await sha256Hex(JSON.stringify(body));
      const replay = ['exported','imported'].includes(exportData.batch.state)
        && exportData.batch.export_idempotency_key === key
        && exportData.batch.export_request_fingerprint === requestFingerprint;
      if (!replay && exportData.otherExportedBatch) return c.json(payoutAlreadyExported(exportData.otherExportedBatch), 409);
      if (!replay && (Number(exportData.batch.version) !== version || !['created','exported','imported'].includes(exportData.batch.state))) {
        return c.json({ success: false, error: '支払バッチが更新されています', code: 'VERSION_CONFLICT' }, 409);
      }
      if (!exportData.amountsAgree) return amountMismatch(c);
      if (exportData.lines.length === 0) {
        await deletePayoutCsvFiles(c.env.IMAGES,lineAccountId,batchId);
        if (!replay) return c.json({success:false,error:'CSVに含められる紹介者はいません。削除済みの紹介者の支払い状況を確認してください',code:'NOTHING_TO_TRANSFER'},409);
        // 書き出し済みの記録はそのまま。送金の行が1つも無いので、銀行用のファイルは渡さない。
        c.set('outputAudit', { count: 0, accountId: lineAccountId, targetId: batchId, phase: 'requested' });
        return c.json({ success: true, data: { id: exportData.batch.id, state: 'exported', version: Number(exportData.batch.version), totalAmount: 0, payeeCount: 0, downloadUrl: null } });
      }
      // Original exporter identity lives with the immutable CSV; legacy exports
      // without this metadata always require a new step-up grant (no migration).
      // 消去済みの口座を含む旧ファイルは、現在の行で作り直す。
      const recipientFingerprint = await sha256Hex(JSON.stringify(exportData.lines));
      const filteredHistoricalRows = exportData.lines.reduce((sum,line)=>sum+line.amount,0)!==Number(exportData.batch.total_amount_minor);
      const originalObject = storedObject && (!filteredHistoricalRows || storedObject.customMetadata?.recipientFingerprint===recipientFingerprint) ? storedObject : null;
      const exportAge = Date.now() - Date.parse(exportData.batch.exported_at ?? '');
      const sameStaffRetry = replay
        && originalObject?.customMetadata?.exportedByStaffId === c.get('staff')!.id
        && exportAge >= 0 && exportAge <= 15 * 60_000;
      if (!sameStaffRetry) {
        const stepUpToken = c.req.header('X-Step-Up-Token')?.trim();
        if (!stepUpToken || !await consumeStepUpGrant(c.env.DB, {
          tokenHash: await sha256Hex(stepUpToken), staffId: c.get('staff')!.id,
          purpose: 'affiliate.payout.export',
          sessionTokenHash: await adminSessionTokenHashFromRequest(c),
        })) {
          return c.json({ success: false, error: 'CSV出力には二段階認証による再認証が必要です', code: 'STEP_UP_REQUIRED' }, 428);
        }
      }
      let objectKey = exportData.batch.export_object_key;
      let checksum = exportData.batch.file_checksum;
      if (!originalObject) {
        const unchanged = async () => {
          const current = await getAffiliatePayoutBatchExport(c.env.DB,{tenantId:tenantId(c),lineAccountId,batchId});
          return !!current && Number(current.batch.version)===Number(exportData.batch.version) && !await deletionRunning();
        };
        if (!await unchanged() || !await deletePayoutCsvFiles(c.env.IMAGES,lineAccountId,batchId,unchanged)) return await deletionRunning() ? deletionResponse() : c.json({success:false,error:'支払バッチが更新されています',code:'VERSION_CONFLICT'},409);
        if(exportData.batch.export_object_key)await c.env.IMAGES.delete(exportData.batch.export_object_key);
        const decrypted = await Promise.all(exportData.lines.map(async (line) => ({
          ...line,
          accountNumber: await decryptCredential(line.encryptedAccountNumber, c.env.LINE_CREDENTIAL_ENCRYPTION_KEY),
        })));
        const csv = '\uFEFF' + [
          ['bank_code', 'bank_name', 'branch_code', 'branch_name', 'account_type', 'account_number', 'account_holder', 'amount_jpy'],
          ...decrypted.map((line) => [
            line.bankCode, line.bankName, line.branchCode, line.branchName,
            line.accountType === 'ordinary' ? '1' : '2', line.accountNumber,
            line.accountHolderName, line.amount,
          ]),
        ].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
        const bytes = new TextEncoder().encode(csv);
        checksum = await sha256Hex(csv);
        objectKey = `affiliate-payouts/${lineAccountId}/${batchId}-${recipientFingerprint}.csv`;
        await c.env.IMAGES.put(objectKey, bytes, {
          httpMetadata: { contentType: 'text/csv; charset=utf-8' },
          customMetadata: { exportedByStaffId: c.get('staff')!.id, recipientFingerprint },
        });
      }
      if (!objectKey || !checksum) return c.json({ success: false, error: '出力ファイルが見つかりません' }, 404);
      const token = randomToken();
      const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
      // put の間に削除が進んだ場合は、そのファイルを公開しない。
      if (!originalObject) {
        const current = await getAffiliatePayoutBatchExport(c.env.DB, { tenantId: tenantId(c), lineAccountId, batchId });
        const deleting = await c.env.DB.prepare(`SELECT 1 FROM operation_audit d JOIN affiliates a ON a.friend_id=d.target_id JOIN affiliate_settlement_lines sl ON sl.affiliate_id=a.id WHERE sl.settlement_id=? AND d.target_kind='customer_deletion' AND d.action='deleting' AND json_extract(d.detail_json,'$.leaseUntil')>? LIMIT 1`).bind(exportData.batch.settlement_id,Date.now()).first();
        const purging=await c.env.DB.prepare(`SELECT 1 FROM tenants WHERE id=? AND (data_purged_at IS NOT NULL OR (${tenantDueForPurgeCondition()}))`).bind(tenantId(c), ...tenantDueForPurgeParams(new Date().toISOString())).first();
        if (!current || deleting || purging || Number(current.batch.version)!==Number(exportData.batch.version)) {
          if (deleting || purging || current?.batch.export_object_key !== objectKey) await c.env.IMAGES.delete(objectKey);
          if (deleting) return deletionResponse();
          return c.json({success:false,error:'支払バッチが更新されています',code:'VERSION_CONFLICT'},409);
        }
      }
      let result;
      try {
      result = await markAffiliatePayoutExported(c.env.DB, {
        tenantId: tenantId(c), lineAccountId, batchId,
        expectedVersion: version, observedVersion:Number(exportData.batch.version), replaceMissing:!originalObject, allowRepeat:true, idempotencyKey: key, requestFingerprint, objectKey,
        checksum, expiresAt, downloadTokenHash: await sha256Hex(token),
      });
      } catch (error) {
        const recorded = await getAffiliatePayoutBatchExport(c.env.DB, {tenantId:tenantId(c),lineAccountId,batchId});
        if (!originalObject && recorded?.batch.export_object_key !== objectKey) await c.env.IMAGES.delete(objectKey);
        throw error;
      }
      if (result.kind === 'settlement_already_exported') {
        if (!originalObject) {
          const saved=await getAffiliatePayoutBatchExport(c.env.DB,{tenantId:tenantId(c),lineAccountId,batchId});
          if(saved?.batch.export_object_key!==objectKey) await c.env.IMAGES.delete(objectKey);
        }
        return c.json(payoutAlreadyExported(result.batch), 409);
      }
      if (result.kind === 'changed' || result.kind === 'idempotency_conflict') {
        if (!originalObject) {
          const saved=await getAffiliatePayoutBatchExport(c.env.DB,{tenantId:tenantId(c),lineAccountId,batchId});
          if(saved?.batch.export_object_key!==objectKey) await c.env.IMAGES.delete(objectKey);
        }
        return c.json({ success: false, error: '支払バッチまたは再実行キーが競合しました', code: 'VERSION_CONFLICT' }, 409);
      }
      c.set('outputAudit', { count: exportData.lines.length, accountId: lineAccountId, targetId: batchId, phase: 'requested' });
      return c.json({
        success: true,
        data: {
          ...result.batch,
          downloadUrl: `/api/affiliate-payout-batches/${result.batch.id}/download?lineAccountId=${encodeURIComponent(lineAccountId)}&token=${encodeURIComponent(token)}`,
        },
      });
    } catch (error) {
      throw error;
    }
  },
);

affiliatePayouts.get(
  '/api/affiliate-payout-batches/:id/download',
  affiliatePermission('affiliate.payout.export'),
  async (c) => {
    auditLog(c, 'affiliate.payout.download', { kind: 'affiliate-payout-batch', id: c.req.param('id') });
    const lineAccountId = c.req.query('lineAccountId')?.trim();
    const token = c.req.query('token')?.trim();
    const batchId = c.req.param('id');
    if (!lineAccountId || !token || !batchId || !await accountVisible(c, lineAccountId)) {
      return c.json({ success: false, error: '出力ファイルが見つかりません' }, 404);
    }
    const file = await getAffiliatePayoutDownload(c.env.DB, {
      tenantId: tenantId(c), lineAccountId, batchId, tokenHash: await sha256Hex(token),
    });
    if (!file) return c.json({ success: false, error: '出力ファイルが見つからないか期限切れです' }, 404);
    c.set('outputAudit', { count: file.lineCount, accountId: lineAccountId, targetId: batchId });
    const object = await c.env.IMAGES.get(file.objectKey);
    if (!object) return c.json({ success: false, error: '出力ファイルが見つかりません' }, 404);
    const receipt=await c.env.DB.prepare(`INSERT INTO audit_events(id,source_kind,source_id,tenant_id,line_account_id,category,action,target_kind,target_id,result,risk_level,retention_class)
      SELECT ?, 'export_request', ?, ?, ?, 'business','affiliate.payout.received','export',?,'success','high','security'
      WHERE EXISTS(SELECT 1 FROM affiliate_payout_batches WHERE id=? AND organization_id=? AND line_account_id=? AND download_token_hash=? AND export_object_key=? AND export_expires_at>?) RETURNING id`).bind(crypto.randomUUID(),crypto.randomUUID(),tenantId(c),lineAccountId,batchId,batchId,tenantId(c),lineAccountId,await sha256Hex(token),file.objectKey,new Date().toISOString()).first<{id:string}>();
    if(!receipt)return c.json({success:false,error:'出力ファイルが更新されています'},409);
    return new Response(object.body, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="affiliate-payout-${batchId}.csv"`,
        'Cache-Control': 'private, no-store',
      },
    });
  },
);

/** 明細を作った時に、リンクを開ける長さ。延ばす時は日本時間のその日の終わりにそろえる（extendedStatementExpiresAt）。 */
const STATEMENT_OPEN_MS = 30 * 24 * 60 * 60_000;

function statementNoticeMessage(c: Context<Env>, totalAmount: number, statementId: string, extendedUntil: string | null = null): string {
  const origin = c.env.WORKER_PUBLIC_URL || c.env.WORKER_URL || new URL(c.req.url).origin;
  const lead = extendedUntil ? `前にお知らせした支払明細を、${extendedStatementUntilText(extendedUntil)}まで開けるようにしました。` : '支払明細を発行しました。';
  return `${lead}確定額: ${formatYen(totalAmount)}。LINEで本人確認して確認できます。\n${customerDownloadEntry(origin, 'statements', statementId)}`;
}

function parseStoredStatementSnapshot(
  snapshotJson: string | undefined,
  fallback: AffiliateStatementSnapshot | null,
): AffiliateStatementSnapshot | null {
  if (typeof snapshotJson === 'string' && snapshotJson.trim()) {
    try {
      const parsed = JSON.parse(snapshotJson) as Partial<AffiliateStatementSnapshot>;
      if (
        typeof parsed.affiliateCode === 'string'
        && typeof parsed.periodFrom === 'string'
        && typeof parsed.periodTo === 'string'
        && typeof parsed.totalAmount === 'number'
        && typeof parsed.currency === 'string'
      ) {
        return parsed as AffiliateStatementSnapshot;
      }
    } catch {
      return fallback;
    }
  }
  return fallback;
}

/** 保存済みの明細が、発行の途中か・止まったか・済んだか。発行と送り直しのどの口も、これで決める。 */
async function storedStatementState(c: Context<Env>, record: StoredAffiliateStatementRecord): Promise<AffiliateStatementFileState> {
  if (!record.objectKey) return 'stalled';
  const notice = await getStatementNoticeState(c.env.DB, { idempotencyKey: (await currentStatementNotice(c.env.DB, record.statement.id)).key });
  return statementFileState({
    fileChecksum: record.fileChecksum, createdAt: record.statement.createdAt, noticePending: notice.pending, nowMs: Date.now(),
  });
}

function statementPreparing(c: Context<Env>) {
  return c.json({
    success: false,
    error: '明細を作っている途中です。知らせは送っていません。少し待って読み直してください',
    code: 'STATEMENT_PREPARING',
  }, 409);
}

const STATEMENT_LINK_REFUSAL = {
  expired: { code: 'STATEMENT_LINK_EXPIRED', error: '明細のリンクの期限が切れています。知らせは送っていません' },
  ending: { code: 'STATEMENT_LINK_EXPIRED', error: '明細のリンクの期限まで1日を切っています。届いた時に開けないおそれがあるため、知らせは送っていません' },
  store_unready: { code: 'STATEMENT_LINK_STORE_UNREADY', error: 'この店はLINEの設定（LIFF）が終わっていないため送れません。知らせは送っていません' },
  unopenable: { code: 'STATEMENT_LINK_UNOPENABLE', error: '明細のリンクを開けない状態です。知らせは送っていません。この方が今もこの店の友だちか確かめてください' },
} as const;

async function ensureExistingStatementPdf(
  c: Context<Env>,
  record: StoredAffiliateStatementRecord,
  fallbackSnapshot: AffiliateStatementSnapshot | null,
): Promise<'ready' | 'preparing' | 'failed'> {
  if (!record.objectKey) {
    const objectKey = `affiliate-statements/recovered/${record.statement.id}/${crypto.randomUUID()}.pdf`;
    await c.env.DB.prepare("UPDATE affiliate_statements SET pdf_object_key=? WHERE id=? AND pdf_object_key=''").bind(objectKey, record.statement.id).run();
    const current = await c.env.DB.prepare('SELECT pdf_object_key FROM affiliate_statements WHERE id=?').bind(record.statement.id).first<{pdf_object_key:string}>();
    if (!current?.pdf_object_key) return 'failed';
    record = {...record, objectKey:current.pdf_object_key};
  }
  const issued = record.fileChecksum !== null;
  if (issued && await c.env.IMAGES.head(record.objectKey)) return 'ready';
  const resolvedSnapshot = parseStoredStatementSnapshot(record.snapshotJson, fallbackSnapshot);
  if (!resolvedSnapshot) return await c.env.IMAGES.head(record.objectKey) ? 'ready' : 'failed';
  const statementId = record.statement.id;
  // 発行済みでファイルだけ無い時は、明細の記録に触らず、同じ中身を置き直す。
  const recovery = issued ? null : await claimStatementRecovery(c.env.DB, {
    statementId, createdAt: record.statement.createdAt,
    noticeKey: await affiliateStatementNoticeKey(statementId), now: new Date().toISOString(),
  });
  if (!issued && !recovery) return 'preparing';
  const pdf = simplePdf({
    ...resolvedSnapshot,
    exportedBy: record.generatedBy || c.get('staff')!.id,
    exportedAt: recovery?.createdAt ?? record.statement.createdAt,
  });
  const checksum = await sha256Hex(new TextDecoder().decode(pdf));
  try {
    await c.env.IMAGES.put(record.objectKey, pdf, { httpMetadata: { contentType: 'application/pdf' } });
  } catch {
    if (recovery) await releaseStatementRecovery(c.env.DB, { statementId, ...recovery });
    return 'failed';
  }
  if (!recovery) return 'ready';
  const saved = await confirmAffiliateStatementFile(c.env.DB, { statementId, checksum, ...recovery });
  if (saved === 'stored') return 'ready';
  // ほかの処理が引き継いだ時は、置いたファイルはそちらの物でもあるので消さない。
  if (saved === 'taken') return 'preparing';
  await c.env.IMAGES.delete(record.objectKey).catch(() => undefined);
  return 'failed';
}

affiliatePayouts.post(
  '/api/affiliate-statements',
  requireRole('owner', 'admin'),
  inputJsonBoundary(), async (c) => {
    auditLog(c, 'affiliate.statement.generate', { kind: 'affiliate-statement' });
    const key = idempotencyKey(c);
    type StatementBody = {
      lineAccountId?: unknown; settlementId?: unknown; affiliateId?: unknown; expectedVersion?: unknown;
    };
    const body = await c.req.json<StatementBody>().catch((): StatementBody => ({}));
    const version = positiveVersion(body.expectedVersion);
    if (!key || typeof body.lineAccountId !== 'string' || typeof body.settlementId !== 'string'
      || typeof body.affiliateId !== 'string' || !version) {
      return inputError(c, { success: false, error: '締め、紹介者、版、再実行キーを確認してください' }, 400, ["lineAccountId","settlementId","affiliateId","expectedVersion"]);
    }
    if (!await accountVisible(c, body.lineAccountId)) {
      return c.json({ success: false, error: '明細対象が見つかりません' }, 404);
    }
    const requestFingerprint = await sha256Hex(JSON.stringify(body));
    const replay = await getAffiliateStatementReplay(c.env.DB, {
      tenantId: tenantId(c), lineAccountId: body.lineAccountId, idempotencyKey: key,
    });
    if (replay) {
      if (replay.requestFingerprint !== requestFingerprint) {
        return c.json({ success: false, error: '同じ再実行キーが別の入力に使われています', code: 'IDEMPOTENCY_CONFLICT' }, 409);
      }
      if (await storedStatementState(c, replay) === 'preparing') return statementPreparing(c);
      const fallbackSnapshot = await prepareAffiliateStatement(c.env.DB, {
        tenantId: tenantId(c), lineAccountId: body.lineAccountId,
        settlementId: body.settlementId, affiliateId: body.affiliateId,
      });
      const file = await ensureExistingStatementPdf(c, replay, fallbackSnapshot);
      if (file === 'preparing') return statementPreparing(c);
      if (file === 'failed') {
        return c.json({ success: false, error: '支払明細ファイルの保存に失敗しました。もう一度お試しください', code: 'STATEMENT_STORAGE_FAILED' }, 502);
      }
      const notice = await deliverAffiliateStatementNotice({
        db: c.env.DB,
        env: c.env,
        lineAccountId: body.lineAccountId,
        affiliateId: body.affiliateId,
        statementId: replay.statement.id,
        text: (until) => statementNoticeMessage(c, replay.statement.totalAmount, replay.statement.id, until),
        mode: 'retry_failed_only',
      });
      return c.json({
        success: true,
        data: replay.statement,
        created: false,
        alreadyIssued: true,
        ...(notice.attempted ? { notificationAttempted: true, notificationRetried: true } : {}),
        notificationStatus: notice.status,
        notificationRetryable: notice.retryable,
        notificationRecorded: notice.recorded !== false,
        ...(notice.link ? { statementLinkState: notice.link } : {}),
      });
    }

    const snapshot = await prepareAffiliateStatement(c.env.DB, {
      tenantId: tenantId(c), lineAccountId: body.lineAccountId,
      settlementId: body.settlementId, affiliateId: body.affiliateId,
    });
    if (!snapshot) return c.json({ success: false, error: '明細対象が見つかりません' }, 404);
    if (snapshot.settlementVersion !== version) {
      return c.json({ success: false, error: '締め内容が更新されています', code: 'VERSION_CONFLICT' }, 409);
    }

    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + STATEMENT_OPEN_MS).toISOString();
    const candidateStatementId = crypto.randomUUID();
    const candidateObjectKey = `affiliate-statements/${body.lineAccountId}/${randomToken(18)}.pdf`;
    const candidateNoticeText = statementNoticeMessage(c, snapshot.totalAmount, candidateStatementId);
    const outboundNotice = await buildAffiliateStatementOutboundMeta(candidateStatementId, candidateNoticeText);
    const staffId = c.get('staff')!.id;

    const claim = await claimOrGetAffiliateStatement(c.env.DB, {
      tenantId: tenantId(c),
      lineAccountId: body.lineAccountId,
      statementId: candidateStatementId,
      snapshot,
      objectKey: candidateObjectKey,
      idempotencyKey: key,
      requestFingerprint,
      actorId: staffId,
      expiresAt,
      now,
      outboundNotice,
    });

    if (claim.kind === 'idempotency_conflict') {
      return c.json({ success: false, error: '同じ再実行キーが別の入力に使われています', code: 'IDEMPOTENCY_CONFLICT' }, 409);
    }

    if (claim.kind === 'existing') {
      if (await storedStatementState(c, claim) === 'preparing') return statementPreparing(c);
      const file = await ensureExistingStatementPdf(c, claim, snapshot);
      if (file === 'preparing') return statementPreparing(c);
      if (file === 'failed') {
        return c.json({ success: false, error: '支払明細ファイルの保存に失敗しました。もう一度お試しください', code: 'STATEMENT_STORAGE_FAILED' }, 502);
      }
      const notice = await deliverAffiliateStatementNotice({
        db: c.env.DB,
        env: c.env,
        lineAccountId: body.lineAccountId,
        affiliateId: body.affiliateId,
        statementId: claim.statement.id,
        text: (until) => statementNoticeMessage(c, claim.statement.totalAmount, claim.statement.id, until),
        mode: 'retry_failed_only',
      });
      return c.json({
        success: true,
        data: claim.statement,
        created: false,
        alreadyIssued: true,
        ...(notice.attempted ? { notificationAttempted: true, notificationRetried: notice.retried } : {}),
        notificationStatus: notice.status,
        notificationRetryable: notice.retryable,
        notificationRecorded: notice.recorded !== false,
        ...(notice.link ? { statementLinkState: notice.link } : {}),
      });
    }

    const { createdAt } = claim.statement;
    const pdf = simplePdf({ ...snapshot, exportedBy: staffId, exportedAt: createdAt });
    const checksum = await sha256Hex(new TextDecoder().decode(pdf));
    try {
      await c.env.IMAGES.put(claim.objectKey, pdf, { httpMetadata: { contentType: 'application/pdf' } });
    } catch {
      await rollbackUnstoredAffiliateStatement(c.env.DB, {
        statementId: claim.statement.id,
        createdAt,
        outboundIdempotencyKey: outboundNotice.idempotencyKey,
      });
      return c.json({ success: false, error: '支払明細ファイルの保存に失敗しました。もう一度お試しください', code: 'STATEMENT_STORAGE_FAILED' }, 502);
    }
    const saved = await confirmAffiliateStatementFile(c.env.DB, { statementId: claim.statement.id, checksum, owner: createdAt, createdAt });
    if (saved === 'taken') return statementPreparing(c);
    if (saved === 'gone') {
      await c.env.IMAGES.delete(claim.objectKey).catch(() => undefined);
      await rollbackUnstoredAffiliateStatement(c.env.DB, {
        statementId: claim.statement.id,
        createdAt,
        outboundIdempotencyKey: outboundNotice.idempotencyKey,
      }).catch(() => undefined);
      return c.json({ success: false, error: '支払明細ファイルの保存に失敗しました。もう一度お試しください', code: 'STATEMENT_STORAGE_FAILED' }, 502);
    }

    const notice = await deliverAffiliateStatementNotice({
      db: c.env.DB,
      env: c.env,
      lineAccountId: body.lineAccountId,
      affiliateId: body.affiliateId,
      statementId: claim.statement.id,
      text: (until) => statementNoticeMessage(c, snapshot.totalAmount, claim.statement.id, until),
      mode: 'initial',
    });

    return c.json({
      success: true,
      data: claim.statement,
      created: true,
      alreadyIssued: false,
      notificationAttempted: notice.attempted,
      notificationStatus: notice.status,
      notificationRetryable: notice.retryable,
      notificationRecorded: true,
      ...(notice.link ? { statementLinkState: notice.link } : {}),
    }, 201);
  },
);

/** 保存済みの明細の知らせだけを送り直す。どの場合も、明細もファイルも作らない。 */
affiliatePayouts.post(
  '/api/affiliate-statements/:id/resend-notice',
  requireRole('owner', 'admin'),
  inputJsonBoundary(), async (c) => {
    auditLog(c, 'affiliate.statement.resend_notice', { kind: 'affiliate-statement', id: c.req.param('id') });
    type ResendBody = { lineAccountId?: unknown; settlementId?: unknown; affiliateId?: unknown };
    const body = await c.req.json<ResendBody>().catch((): ResendBody => ({}));
    if (typeof body.lineAccountId !== 'string' || typeof body.settlementId !== 'string' || typeof body.affiliateId !== 'string') {
      return inputError(c, { success: false, error: '締めと紹介者を確認してください' }, 400, ["lineAccountId","settlementId","affiliateId"]);
    }
    const stored = await accountVisible(c, body.lineAccountId)
      ? await getIssuedAffiliateStatement(c.env.DB, {
        tenantId: tenantId(c), lineAccountId: body.lineAccountId,
        settlementId: body.settlementId, affiliateId: body.affiliateId, statementId: c.req.param('id'),
      })
      : null;
    if (!stored) {
      return c.json({ success: false, error: '送り直す明細が見つかりません。知らせは送っていません', code: 'STATEMENT_NOT_FOUND' }, 404);
    }
    const fileState = await storedStatementState(c, stored);
    if (fileState === 'preparing') {
      // 保存の確定記録と実ファイルの両方がある時だけ、知らせの予約へ進む。
      const storedFile = stored.fileChecksum !== null
        && await c.env.IMAGES.head(stored.objectKey).catch(() => null);
      if (!storedFile) return statementPreparing(c);
    }
    if (fileState === 'stalled') {
      return c.json({
        success: false,
        error: '明細のファイルがまだ保存されていません。知らせは送っていません。明細を作り直してください',
        code: 'STATEMENT_NOT_STORED',
      }, 409);
    }
    const notice = await deliverAffiliateStatementNotice({
      db: c.env.DB,
      env: c.env,
      lineAccountId: body.lineAccountId,
      affiliateId: body.affiliateId,
      statementId: stored.statement.id,
      text: (until) => statementNoticeMessage(c, stored.statement.totalAmount, stored.statement.id, until),
      mode: 'retry_failed_only',
    });
    if (notice.link) return c.json({ success: false, ...STATEMENT_LINK_REFUSAL[notice.link] }, 409);
    return c.json({
      success: true,
      data: { statementId: stored.statement.id },
      notificationAttempted: notice.attempted,
      notificationStatus: notice.status,
      notificationRetryable: notice.retryable,
      notificationRecorded: notice.recorded !== false,
    });
  },
);

const STATEMENT_EXTENSION_REFUSAL = {
  not_linked: { code: 'STATEMENT_NOT_LINKED', error: 'この方はLINEにつながっていないため知らせられません。期限は延ばしていません' },
  store_unready: { code: 'STATEMENT_LINK_STORE_UNREADY', error: 'この店はLINEの設定（LIFF）が終わっていないため知らせられません。期限は延ばしていません' },
  unopenable: { code: 'STATEMENT_LINK_UNOPENABLE', error: '明細のリンクを開けない状態です。期限は延ばしていません。この方が今もこの店の友だちか確かめてください' },
} as const;

/** 期限が切れた明細の期限を、30日後の日本時間のその日の終わりまで延ばし、もう一度だけ知らせる。番号・金額・ファイルは変えない。 */
affiliatePayouts.post(
  '/api/affiliate-statements/:id/extend',
  requireRole('owner', 'admin'),
  inputJsonBoundary(), async (c) => {
    const id = c.req.param('id');
    type ExtendBody = { lineAccountId?: unknown; settlementId?: unknown; affiliateId?: unknown; expectedExpiresAt?: unknown };
    const body = await c.req.json<ExtendBody>().catch((): ExtendBody => ({}));
    const { lineAccountId, settlementId, affiliateId, expectedExpiresAt } = body;
    if (typeof lineAccountId !== 'string' || typeof settlementId !== 'string' || typeof affiliateId !== 'string' || !validIso(expectedExpiresAt)) {
      return inputError(c, { success: false, error: '締めと紹介者と、今の期限を確認してください' }, 400, ["lineAccountId","settlementId","affiliateId","expectedExpiresAt"]);
    }
    const refuse = (status: 404 | 409, code: string, error: string) => {
      auditLog(c, STATEMENT_EXTENSION_ACTION, { kind: 'affiliate-statement', id }, { result: 'failed', lineAccountId, after: { code } });
      return c.json({ success: false, code, error }, status);
    };
    const stored = await accountVisible(c, lineAccountId)
      ? await getIssuedAffiliateStatement(c.env.DB, { tenantId: tenantId(c), lineAccountId, settlementId, affiliateId, statementId: id })
      : null;
    if (!stored) return refuse(404, 'STATEMENT_NOT_FOUND', '延ばす明細が見つかりません。期限は延ばしていません');
    if (await storedStatementState(c, stored) !== 'ready') {
      return refuse(409, 'STATEMENT_NOT_STORED', '明細のファイルがまだ保存されていません。期限は延ばしていません');
    }
    const { statement } = stored;
    const changed = () => refuse(409, 'STATEMENT_EXPIRY_CHANGED', '明細の期限が、画面で見た時から変わっています。期限は延ばしていません。読み直してください');
    if (statement.expiresAt !== expectedExpiresAt) return changed();
    const nowMs = Date.now();
    if (statementLinkState(statement.expiresAt, nowMs) !== 'expired') {
      return refuse(409, 'STATEMENT_NOT_EXPIRED', '明細のリンクは、まだ期限が切れていません。期限は延ばしていません');
    }
    const problem = await statementExtensionProblem({ env: c.env, lineAccountId, affiliateId, statementId: id, expiresAt: expectedExpiresAt });
    if (problem) return refuse(409, STATEMENT_EXTENSION_REFUSAL[problem].code, STATEMENT_EXTENSION_REFUSAL[problem].error);

    const now = new Date(nowMs).toISOString();
    const expiresAt = extendedStatementExpiresAt(new Date(nowMs));
    const text = (until: string | null) => statementNoticeMessage(c, statement.totalAmount, id, until);
    // 前の知らせは、画面で見た期限（書き換える条件と同じ値）から選ぶ。今の期限を読み直すと、同じ日に延ばした別の人の知らせを選んでしまう。
    const before = await statementNoticeFor(c.env.DB, id, expectedExpiresAt);
    const noticeRow = async (until: string | null) => {
      const { idempotencyKey, ...row } = await buildAffiliateStatementOutboundMeta(id, text(until), until);
      return { key: idempotencyKey, ...row };
    };
    const staff = c.get('staff')!;
    const extended = await extendAffiliateStatement(c.env.DB, {
      tenantId: tenantId(c), lineAccountId, statementId: id, expectedExpiresAt, expiresAt, now,
      actorId: staff.id, actorRole: staff.role,
      notice: await noticeRow(expiresAt), previousNotice: await noticeRow(before.extendedUntil),
    });
    if (!extended) return changed();
    // 操作の記録は、期限の書き換えと同じまとまりで残してある。
    c.set('auditRecorded', true);

    const notice = await deliverAffiliateStatementNotice({
      db: c.env.DB, env: c.env, lineAccountId, affiliateId, statementId: id, text, mode: 'retry_failed_only',
    }).catch(() => ({ attempted: false, status: 'unknown' as const, retryable: false, recorded: true, link: undefined }));
    return c.json({
      success: true,
      data: { statementId: id, expiresAt },
      notificationAttempted: notice.attempted,
      notificationStatus: notice.status,
      notificationRetryable: notice.retryable,
      notificationRecorded: notice.recorded !== false,
      ...(notice.link ? { statementLinkState: notice.link } : {}),
    });
  },
);
