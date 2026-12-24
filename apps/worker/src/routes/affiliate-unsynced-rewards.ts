import { Hono } from 'hono';
import { getApprovalNotice, getUnsyncedReward, listApprovalNotices, listUnsyncedRewards } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { auditLog } from '../lib/audit-log.js';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { requireRole } from '../middleware/role-guard.js';
import { accountVisible, affiliatePermission, tenantId } from './affiliate-payouts.js';
import { NOTICE_TEXT, runConversionApproval } from './conversion-approval-run.js';
import { requireApprovalPermission } from './conversions-definition.js';

const RETRY_NOTICE_TEXT = {
  refused: 'LINEの知らせは、まだ送れていません。一覧からもう一度送れます。',
  sending: 'LINEの知らせは、ほかの操作で送っている途中です。少し待って、読み直してください。',
  unknown: NOTICE_TEXT.unknown,
} as const;

/*
 * 締めを止めている「判断と報酬の記録の食い違い」と、済んでいない承認の知らせを並べ、1件ずつ残りの処理をやり直す口。
 * 判断は変えない。別の店の成果は、店・案件・友だち・注文がわかる値を返事に入れない。
 */
export const affiliateUnsyncedRewards = new Hono<Env>();

affiliateUnsyncedRewards.get(
  '/api/affiliate-settlements/unsynced-rewards',
  affiliatePermission('affiliate.report.view'),
  async (c) => {
    const lineAccountId = c.req.query('lineAccountId')?.trim();
    if (!lineAccountId) return c.json({ success: false, error: '対象アカウントを指定してください' }, 400);
    if (!await accountVisible(c, lineAccountId)) return c.json({ success: false, error: '締め対象が見つかりません' }, 404);
    const scope = { tenantId: tenantId(c), lineAccountId };
    const [unsynced, notices] = await Promise.all([listUnsyncedRewards(c.env.DB, scope), listApprovalNotices(c.env.DB, scope)]);
    return c.json({ success: true, data: { ...unsynced, notices } });
  },
);

affiliateUnsyncedRewards.post(
  '/api/affiliate-settlements/unsynced-rewards/:eventId/retry',
  requireRole('owner', 'admin', 'staff'),
  affiliatePermission('affiliate.settlement.close'),
  requireApprovalPermission,
  inputJsonBoundary(),
  async (c) => {
    const eventId = c.req.param('eventId');
    const { lineAccountId } = await c.req.json<{ lineAccountId?: unknown }>().catch((): { lineAccountId?: unknown } => ({}));
    if (typeof lineAccountId !== 'string' || !lineAccountId) {
      return inputError(c, { success: false, error: '対象アカウントを指定してください' }, 400, ['lineAccountId']);
    }
    const notFound = () => c.json({ success: false, code: 'UNSYNCED_NOT_FOUND', error: 'この成果の食い違いは、もうありません。読み直してください' }, 404);
    if (!await accountVisible(c, lineAccountId)) return notFound();
    const input = { tenantId: tenantId(c), lineAccountId, eventId };
    const audit = (result: 'success' | 'failed', outcome: string) =>
      auditLog(c, 'affiliate.settlement.retry_unsynced', { kind: 'conversion_event', id: eventId }, { result, lineAccountId, after: { outcome } });

    const unsynced = await getUnsyncedReward(c.env.DB, input);
    const notice = unsynced ? null : await getApprovalNotice(c.env.DB, input);
    if (notice && notice.kind !== 'refused') {
      return c.json({ success: false, code: `REWARD_NOTICE_${notice.kind.toUpperCase()}`, error: RETRY_NOTICE_TEXT[notice.kind] }, 409);
    }
    const target = unsynced ?? (notice ? { status: 'approved' as const, fixable: true, place: notice.place } : null);
    if (!target) return notFound();
    if (!target.fixable) {
      return c.json({ success: false, code: 'UNSYNCED_NOT_FIXABLE', error: '紹介者が外れているため、ここでは直せません。運営へお問い合わせください' }, 409);
    }
    // 今の判断をそのまま送り直す。その間に判断が変われば、何も書かずに断られる。
    const run = await runConversionApproval(c, eventId, target.status, target.status);
    if (run.kind === 'unverified') {
      audit('failed', run.kind);
      throw run.cause;
    }
    if (run.kind === 'refused' || run.kind === 'return_limit') {
      audit('failed', 'refused');
      return c.json({ success: false, code: 'VERSION_CONFLICT', error: 'ほかの人が、この成果の判断を変えました。読み直してください' }, 409);
    }
    if (run.kind === 'done' && !run.noticeUnknown) {
      audit('success', run.kind);
      return c.json({ success: true, data: { eventId } });
    }
    if (run.kind === 'done' || run.kind === 'notice_left') {
      const left = run.kind === 'done' ? 'unknown' : run.notice;
      audit('failed', `notice_${left}`);
      return c.json({ success: false, code: `REWARD_NOTICE_${left.toUpperCase()}`, error: `報酬の記録とマイルは済んでいます。${RETRY_NOTICE_TEXT[left]}` }, 422);
    }
    // 残った処理の中身（案件やタグの名前）は返さない。
    const left = await getUnsyncedReward(c.env.DB, input) !== null;
    audit('failed', left ? 'ledger_left' : 'followup_left');
    return c.json(left
      ? { success: false, code: 'REWARD_SYNC_LEFT', error: '残りの処理が終わりませんでした。もう一度押してください' }
      : {
        success: false, code: 'REWARD_FOLLOWUP_LEFT',
        error: `報酬の記録は直りました。知らせ・マイル・案件の動作に残りがあります。${target.place === 'here' ? '' : 'その成果の店の'}成果承認で［残りの処理をやり直す］を押してください`,
      }, 422);
  },
);
