import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  closeAffiliateAccountSettlement,
  createStepUpGrant,
  encryptCredential,
  getClosedAccountSettlement,
  listUnpaidAccountSettlements,
  previewAffiliateAccountSettlement,
  saveAffiliateBankProfile,
  setConversionApproval,
} from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { sha256Hex } from '../middleware/auth.js';
import { deleteCustomerData } from '../services/customer-data-deletion.js';
import { affiliatePayouts } from './affiliate-payouts.js';
import { affiliates } from './affiliates.js';

const TENANT_ID = 't-payout-d';
const ACCOUNT_ID = 'acc-payout-d';
const KEY = Buffer.alloc(32, 9).toString('base64');
const SESSION_TOKEN = 'sess-token-payout-d';
const STAFF = {
  id: 'staff-payout-d',
  name: '経理担当',
  role: 'owner' as const,
  tenantId: TENANT_ID,
  readOnly: false,
  accessLevel: 'full' as const,
};

function createMemoryR2() {
  const objects = new Map<string, { bytes: Uint8Array; customMetadata?: Record<string, string> }>();
  return {
    objects,
    bucket: {
      async list({prefix=''}={}) {return {objects:[...objects.keys()].filter(key=>key.startsWith(prefix)).map(key=>({key})),truncated:false};},
      async put(key: string, value: Uint8Array | ArrayBuffer | string, opts?: { customMetadata?: Record<string, string> }) {
        const bytes =
          typeof value === 'string'
            ? new TextEncoder().encode(value)
            : value instanceof Uint8Array
              ? value
              : new Uint8Array(value);
        objects.set(key, { bytes, customMetadata: opts?.customMetadata });
      },
      async head(key: string) {
        const found = objects.get(key);
        return found ? { customMetadata: found.customMetadata ?? {} } : null;
      },
      async get(key: string) {
        const found = objects.get(key);
        return found ? { body: found.bytes } : null;
      },
      async delete(key: string) {
        objects.delete(key);
      },
    },
  };
}

describe('削除済みの紹介者の振込用CSV除外と画面合計・除外額の一致', () => {
  let sqlite: SqliteD1;
  let db: D1Database;
  let r2: ReturnType<typeof createMemoryR2>;

  function makeApp() {
    const app = new Hono<Env>();
    app.use('*', async (c, next) => {
      c.env = {
        ...(c.env as object),
        DB: db,
        IMAGES: r2.bucket as unknown as R2Bucket,
        LINE_CREDENTIAL_ENCRYPTION_KEY: KEY,
      } as unknown as Env['Bindings'];
      c.set('staff', STAFF as never);
      await next();
    });
    app.route('/', affiliatePayouts);
    app.route('/', affiliates);
    return app;
  }

  beforeEach(async () => {
    sqlite = createTestD1();
    sqlite.raw.pragma('foreign_keys = ON');
    const origBatch = sqlite.db.batch.bind(sqlite.db);
    db = new Proxy(sqlite.db, {
      get(target, prop, receiver) {
        if (prop === 'batch') {
          return async <T = unknown>(stmts: D1PreparedStatement[]) => {
            const res = await origBatch<T>(stmts);
            return res.map((r) => ({ ...r, success: r.success ?? true }));
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    r2 = createMemoryR2();

    const encTok = await encryptCredential('tok', KEY);
    const encSec = await encryptCredential('sec', KEY);
    sqlite.raw
      .prepare(
        `INSERT INTO tenants (id, name, status, plan_key) VALUES (?, '検証会社', 'active', 'standard')`,
      )
      .run(TENANT_ID);
    sqlite.raw
      .prepare(
        `INSERT INTO staff_members (id, tenant_id, name, email, role, access_level, is_active, api_key)
         VALUES (?, ?, ?, 'owner@example.com', 'owner', 'full', 1, 'api-key-payout-d')`,
      )
      .run(STAFF.id, TENANT_ID, STAFF.name);
    sqlite.raw
      .prepare(
        `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active)
         VALUES (?, 'ch-d', '本店LINE', ?, ?, ?, 1)`,
      )
      .run(ACCOUNT_ID, encTok, encSec, TENANT_ID);

    sqlite.raw.exec(`
      INSERT OR IGNORE INTO mileage_programs (id, code, name, created_at, updated_at)
      VALUES ('default', 'default', '既定マイル', '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z');

      INSERT INTO friends (id, line_user_id, display_name, line_account_id, is_following)
      VALUES
        ('f-live', 'U-live', '田中太郎', '${ACCOUNT_ID}', 1),
        ('f-del', 'U-del', '佐藤花子', '${ACCOUNT_ID}', 1),
        ('f-buyer-1', 'U-b1', '購入者1', '${ACCOUNT_ID}', 1),
        ('f-buyer-2', 'U-b2', '購入者2', '${ACCOUNT_ID}', 1);

      INSERT INTO affiliates (id, name, code, commission_rate, friend_id, tenant_id, line_account_id, hold_days)
      VALUES
        ('aff-live', '田中太郎', 'tanaka01', 0, 'f-live', '${TENANT_ID}', '${ACCOUNT_ID}', 0),
        ('aff-del', '佐藤花子', 'sato02', 0, 'f-del', '${TENANT_ID}', '${ACCOUNT_ID}', 0);

      INSERT INTO conversion_points (id, name, event_type, value, line_account_id, tenant_id)
      VALUES ('cp-1', '定期購入', 'purchase', 10000, '${ACCOUNT_ID}', '${TENANT_ID}');

      INSERT INTO affiliate_offers (id, name, reward_amount, line_account_id, created_at)
      VALUES
        ('of-live', '通常紹介案件', 5000, '${ACCOUNT_ID}', '2026-08-01T00:00:00.000Z'),
        ('of-del', '特別紹介案件', 3000, '${ACCOUNT_ID}', '2026-08-01T00:00:00.000Z');

      INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at)
      VALUES
        ('lnk-live', 'aff-live', 'ref-live', '${ACCOUNT_ID}', 'of-live', '2026-08-01T00:00:00.000Z'),
        ('lnk-del', 'aff-del', 'ref-del', '${ACCOUNT_ID}', 'of-del', '2026-08-01T00:00:00.000Z');

      INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, value_snapshot, tenant_id, created_at)
      VALUES
        ('ce-live', 'cp-1', 'f-buyer-1', 'aff-live', 'ref-live', 'pending', 10000, '${TENANT_ID}', '2026-08-10T00:00:00.000Z'),
        ('ce-del', 'cp-1', 'f-buyer-2', 'aff-del', 'ref-del', 'pending', 10000, '${TENANT_ID}', '2026-08-11T00:00:00.000Z');
    `);

    await setConversionApproval(db, 'ce-live', 'approved');
    await setConversionApproval(db, 'ce-del', 'approved');
    sqlite.raw.exec(`
      UPDATE conversion_events SET approved_at = '2026-08-12T00:00:00.000Z' WHERE id IN ('ce-live', 'ce-del');
    `);

    await saveAffiliateBankProfile(db, {
      tenantId: TENANT_ID,
      lineAccountId: ACCOUNT_ID,
      affiliateId: 'aff-live',
      bankCode: '0001',
      bankName: 'みずほ銀行',
      branchCode: '001',
      branchName: '東京営業部',
      accountType: 'ordinary',
      encryptedAccountNumber: await encryptCredential('1234567', KEY),
      accountLast4: '4567',
      accountHolderName: 'ﾀﾅｶ ﾀﾛｳ',
      accountFingerprint: 'fp-live',
      expectedVersion: 0,
      idempotencyKey: 'bank-live',
      requestFingerprint: 'bank-live',
    });
    await saveAffiliateBankProfile(db, {
      tenantId: TENANT_ID,
      lineAccountId: ACCOUNT_ID,
      affiliateId: 'aff-del',
      bankCode: '0005',
      bankName: '三菱UFJ銀行',
      branchCode: '002',
      branchName: '渋谷支店',
      accountType: 'ordinary',
      encryptedAccountNumber: await encryptCredential('7654321', KEY),
      accountLast4: '4321',
      accountHolderName: 'ｻﾄｳ ﾊﾅｺ',
      accountFingerprint: 'fp-del',
      expectedVersion: 0,
      idempotencyKey: 'bank-del',
      requestFingerprint: 'bank-del',
    });
  });

  async function issueExportStepUpToken(): Promise<string> {
    const rawToken = `stepup-${crypto.randomUUID()}`;
    await createStepUpGrant(db, {
      staffId: STAFF.id,
      purpose: 'affiliate.payout.export',
      tokenHash: await sha256Hex(rawToken),
      sessionTokenHash: null,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
    return rawToken;
  }

  it('紹介者削除後も締め・取消・持越し計算を変えず、振込用CSVから削除済み紹介者を除外し、画面合計＝ファイル合計＋除外額を守る', async () => {
    const period = {
      tenantId: TENANT_ID,
      lineAccountId: ACCOUNT_ID,
      periodFrom: '2026-08-01T00:00:00.000Z',
      periodTo: '2026-08-31T23:59:59.000Z',
    };

    const beforeDeletePreview = await previewAffiliateAccountSettlement(db, period);
    expect(beforeDeletePreview.totalAmount).toBe(8000);

    // 佐藤花子（紹介者本人）の個人データを実削除する（口座情報は消え、affiliates は削除済みの紹介者へ匿名化される）
    const delResult = await deleteCustomerData(
      { DB: db } as never,
      { kind: 'friend_data', id: 'f-del', friendId: 'f-del', accountId: ACCOUNT_ID, lineUserId: 'U-del' },
      STAFF.id,
    );
    expect(delResult.deleted).toBe(true);

    // 口座情報が消え、紹介者が匿名化されていることを確認
    expect(
      sqlite.raw.prepare("SELECT COUNT(*) AS c FROM affiliate_bank_profiles WHERE affiliate_id = 'aff-del'").get(),
    ).toEqual({ c: 0 });

    // 1. 締め見込みの金額・件数は1円も変わらない
    const preview = await previewAffiliateAccountSettlement(db, period);
    expect(preview.totalAmount).toBe(8000);
    expect(preview.conversionCount).toBe(2);
    const delPreviewRow = preview.affiliates.find((a) => a.affiliateId === 'aff-del');
    expect(delPreviewRow).toMatchObject({
      affiliateName: '削除済みの紹介者',
      code: 'deleted-affiliate:aff-del',
      amount: 3000,
      bankProfileRegistered: false,
      transferRequired: true,
    });

    const app = makeApp();

    // 紹介者CRUDは404のまま、支払い画面の明細・確定記録読取は200で読める
    expect((await app.request('http://localhost/api/affiliates/aff-del')).status).toBe(404);
    const singlePreviewRes = await app.request(
      `http://localhost/api/affiliate-payments/aff-del/preview?lineAccountId=${ACCOUNT_ID}`,
    );
    expect(singlePreviewRes.status).toBe(200);
    expect(await singlePreviewRes.json()).toMatchObject({
      success: true,
      data: { affiliateId: 'aff-del', affiliateName: '削除済みの紹介者', code: 'deleted-affiliate:aff-del', amount: 3000 },
    });

    // 2. 期間を締める（合計 8,000 円）
    const closed = await closeAffiliateAccountSettlement(db, {
      ...period,
      expectedPreviewVersion: preview.previewVersion,
      actorId: STAFF.id,
      idempotencyKey: 'close-aug-1',
      requestFingerprint: 'close-aug-1',
      now: '2026-09-01T00:00:00.000Z',
    });
    expect(closed).toMatchObject({ kind: 'created', totalAmount: 8000, conversionCount: 2 });
    if (closed.kind !== 'created') throw new Error('close failed');

    // 未払いの締め一覧では CSV対象 1人・除外対象の削除済み紹介者 1件 3,000円・合計 8,000円を返す
    const unpaidBefore = await listUnpaidAccountSettlements(db, {
      tenantId: TENANT_ID,
      lineAccountId: ACCOUNT_ID,
      offset: 0,
    });
    expect(unpaidBefore.items).toEqual([
      {
        settlementId: closed.settlementId,
        version: 1,
        periodFrom: period.periodFrom,
        periodTo: period.periodTo,
        totalAmount: 8000,
        payeeCount: 1,
        excludedDeletedCount: 1,
        excludedDeletedAmount: 3000,
      },
    ]);

    // 3. 振込バッチ作成（削除済み紹介者の口座は消えているが PAYOUT_BANK_MISSING にならず、除外件数・除外額付きで作成される）
    const createRes = await app.request('http://localhost/api/affiliate-payout-batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'batch-aug-1' },
      body: JSON.stringify({
        lineAccountId: ACCOUNT_ID,
        settlementId: closed.settlementId,
        expectedVersion: 1,
        bankFormat: 'zengin_csv',
      }),
    });
    expect(createRes.status).toBe(201);
    const createJson = (await createRes.json()) as {
      success: boolean;
      data: {
        id: string;
        version: number;
        totalAmount: number;
        payeeCount: number;
        lineCount: number;
        excludedDeletedCount: number;
        excludedDeletedAmount: number;
      };
    };
    expect(createJson.data).toMatchObject({
      totalAmount: 5000,
      payeeCount: 1,
      lineCount: 1,
      excludedDeletedCount: 1,
      excludedDeletedAmount: 3000,
    });
    // 画面の合計 === ファイルの合計 + 除外額
    expect(closed.totalAmount).toBe(createJson.data.totalAmount + createJson.data.excludedDeletedAmount);

    // DBの affiliate_payout_batch_lines にも削除済みの紹介者が1行も入っていない
    expect(
      sqlite.raw
        .prepare('SELECT affiliate_id, amount_minor FROM affiliate_payout_batch_lines WHERE batch_id = ?')
        .all(createJson.data.id),
    ).toEqual([{ affiliate_id: 'aff-live', amount_minor: 5000 }]);

    // 4. 再開API（GET /api/affiliate-settlements/current）でも削除済み紹介者と除外件数・除外額が一致する
    const resumed = await getClosedAccountSettlement(db, period);
    expect(resumed?.totalAmount).toBe(8000);
    expect(resumed?.affiliates.find((a) => a.affiliateId === 'aff-del')).toMatchObject({
      affiliateName: '削除済みの紹介者',
      code: 'deleted-affiliate:aff-del',
      amount: 3000,
    });
    expect(resumed?.batch).toMatchObject({
      id: createJson.data.id,
      totalAmount: 5000,
      payeeCount: 1,
      excludedDeletedCount: 1,
      excludedDeletedAmount: 3000,
    });

    // 5. CSV書き出し＆ダウンロード：CSVには田中太郎（5,000円）だけが入り、削除済み紹介者は一切入らない
    const stepUpToken = await issueExportStepUpToken();
    const exportRes = await app.request(`http://localhost/api/affiliate-payout-batches/${createJson.data.id}/export`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'export-aug-1',
        'X-Step-Up-Token': stepUpToken,
        Authorization: `Bearer ${SESSION_TOKEN}`,
      },
      body: JSON.stringify({ lineAccountId: ACCOUNT_ID, expectedVersion: createJson.data.version }),
    });
    expect(exportRes.status).toBe(200);
    const exportJson = (await exportRes.json()) as {
      success: boolean;
      data: {
        totalAmount: number;
        excludedDeletedCount: number;
        excludedDeletedAmount: number;
        downloadUrl: string;
      };
    };
    expect(exportJson.data).toMatchObject({
      totalAmount: 5000,
      excludedDeletedCount: 1,
      excludedDeletedAmount: 3000,
    });

    const dlRes = await app.request(`http://localhost${exportJson.data.downloadUrl}`);
    expect(dlRes.status).toBe(200);
    const csvText = await dlRes.text();
    const csvRows = csvText.replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(csvRows).toHaveLength(2); // header + 1 live affiliate
    expect(csvRows[1]).toBe('0001,みずほ銀行,001,東京営業部,1,1234567,ﾀﾅｶ ﾀﾛｳ,5000');
    expect(csvText).not.toContain('7654321');
    expect(csvText).not.toContain('ｻﾄｳ');
    expect(csvText).not.toContain('3000');
    const csvTotal = csvRows
      .slice(1)
      .reduce((sum, line) => sum + Number(line.split(',').at(-1)), 0);
    expect(csvTotal + exportJson.data.excludedDeletedAmount).toBe(closed.totalAmount);

    // 6. 締めた後に削除済みの紹介者の成果を却下した時、翌月へのマイナス持越し計算も従来どおり変わらない
    expect(await setConversionApproval(db, 'ce-del', 'rejected')).toBe(true);
    const nextPeriod = {
      tenantId: TENANT_ID,
      lineAccountId: ACCOUNT_ID,
      periodFrom: '2026-09-01T00:00:00.000Z',
      periodTo: '2026-09-30T23:59:59.000Z',
    };
    const nextPreview = await previewAffiliateAccountSettlement(db, nextPeriod);
    expect(nextPreview.carriedDeduction).toEqual({ count: 1, amount: 3000 });
  });

  it('削除済みの紹介者しかいない締めでは空の振込バッチを作らず、手で精算する案内と除外件数・金額を返す', async () => {
    // 通常紹介者の成果を却下し、削除済みの紹介者（3,000円）だけの締めにする
    await setConversionApproval(db, 'ce-live', 'rejected');
    await deleteCustomerData(
      { DB: db } as never,
      { kind: 'friend_data', id: 'f-del', friendId: 'f-del', accountId: ACCOUNT_ID, lineUserId: 'U-del' },
      STAFF.id,
    );

    const period = {
      tenantId: TENANT_ID,
      lineAccountId: ACCOUNT_ID,
      periodFrom: '2026-08-01T00:00:00.000Z',
      periodTo: '2026-08-31T23:59:59.000Z',
    };
    const preview = await previewAffiliateAccountSettlement(db, period);
    expect(preview.totalAmount).toBe(3000);
    const closed = await closeAffiliateAccountSettlement(db, {
      ...period,
      expectedPreviewVersion: preview.previewVersion,
      actorId: STAFF.id,
      idempotencyKey: 'close-only-del',
      requestFingerprint: 'close-only-del',
    });
    if (closed.kind !== 'created') throw new Error('close failed');

    const app = makeApp();
    const res = await app.request('http://localhost/api/affiliate-payout-batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'batch-only-del' },
      body: JSON.stringify({
        lineAccountId: ACCOUNT_ID,
        settlementId: closed.settlementId,
        expectedVersion: 1,
        bankFormat: 'zengin_csv',
      }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      success: false,
      code: 'NOTHING_TO_TRANSFER',
      error: '削除済みの紹介者は口座の情報を消したため自動では振り込めません。手で精算してください',
      data: {
        excludedDeletedCount: 1,
        excludedDeletedAmount: 3000,
      },
    });
    expect(sqlite.raw.prepare('SELECT COUNT(*) AS c FROM affiliate_payout_batches').get()).toEqual({ c: 0 });
  });

  it('振込データ作成後の削除でも、残った紹介者のCSVを出せる', async () => {
    const period = {
      tenantId: TENANT_ID,
      lineAccountId: ACCOUNT_ID,
      periodFrom: '2026-08-01T00:00:00.000Z',
      periodTo: '2026-08-31T23:59:59.000Z',
    };
    const preview = await previewAffiliateAccountSettlement(db, period);
    const closed = await closeAffiliateAccountSettlement(db, {
      ...period,
      expectedPreviewVersion: preview.previewVersion,
      actorId: STAFF.id,
      idempotencyKey: 'close-before-del',
      requestFingerprint: 'close-before-del',
    });
    if (closed.kind !== 'created') throw new Error('close failed');

    const app = makeApp();
    const createRes = await app.request('http://localhost/api/affiliate-payout-batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'batch-before-del' },
      body: JSON.stringify({
        lineAccountId: ACCOUNT_ID,
        settlementId: closed.settlementId,
        expectedVersion: 1,
        bankFormat: 'zengin_csv',
      }),
    });
    expect(createRes.status).toBe(201);
    const batch = ((await createRes.json()) as { data: { id: string; version: number } }).data;

    await deleteCustomerData({ DB: db, IMAGES:r2.bucket } as never,
      { kind:'friend_data',id:'f-del',friendId:'f-del',accountId:ACCOUNT_ID,lineUserId:'U-del' }, STAFF.id);
    const current=await getClosedAccountSettlement(db,period);
    const stepUpToken = await issueExportStepUpToken();
    const exportRes = await app.request(`http://localhost/api/affiliate-payout-batches/${batch.id}/export`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'export-after-del',
        'X-Step-Up-Token': stepUpToken,
        Authorization: `Bearer ${SESSION_TOKEN}`,
      },
      body: JSON.stringify({ lineAccountId: ACCOUNT_ID, expectedVersion: current!.batch!.version }),
    });
    expect(exportRes.status).toBe(200);
    expect(await exportRes.json()).toMatchObject({data:{totalAmount:5000,excludedDeletedAmount:3000}});
    expect(r2.objects.size).toBe(1);
  });
  it.each(['before-batch','before-export','prepared','received','legacy-export','failed'])('以前の削除で行が無い紹介者の額も一度だけ計上する %s', async (when) => {
    const period = {
      tenantId: TENANT_ID,
      lineAccountId: ACCOUNT_ID,
      periodFrom: '2026-08-01T00:00:00.000Z',
      periodTo: '2026-08-31T23:59:59.000Z',
    };
    const preview = await previewAffiliateAccountSettlement(db, period);
    const closed = await closeAffiliateAccountSettlement(db, {
      ...period,
      expectedPreviewVersion: preview.previewVersion,
      actorId: STAFF.id,
      idempotencyKey: 'close-before-del',
      requestFingerprint: 'close-before-del',
    });
    if (closed.kind !== 'created') throw new Error('close failed');

    const legacyDelete = () => {
    sqlite.raw.pragma('foreign_keys = OFF');
    for (const table of ['affiliate_settlement_lines','affiliate_payout_batch_lines','affiliate_payout_results']) {
      sqlite.raw.prepare(`UPDATE ${table} SET affiliate_id_history=affiliate_id,affiliate_id=NULL WHERE affiliate_id='aff-del'`).run();
    }
    sqlite.raw.exec("DELETE FROM affiliate_bank_profiles WHERE affiliate_id='aff-del'; DELETE FROM affiliates WHERE id='aff-del';");
    sqlite.raw.pragma('foreign_keys = ON');

    };
    if (when === 'before-batch') legacyDelete();
    const app = makeApp();
    const createRes = await app.request('http://localhost/api/affiliate-payout-batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'batch-before-del' },
      body: JSON.stringify({
        lineAccountId: ACCOUNT_ID,
        settlementId: closed.settlementId,
        expectedVersion: 1,
        bankFormat: 'zengin_csv',
      }),
    });
    expect(createRes.status).toBe(201);
    const batch = ((await createRes.json()) as { data: { id: string; version: number } }).data;

    if (['prepared','received','legacy-export','failed'].includes(when)) {
      sqlite.raw.prepare("UPDATE affiliate_payout_batches SET state='exported',exported_at='2026-08-31T00:00:00Z' WHERE id=?").run(batch.id);
      if (when === 'prepared') sqlite.raw.prepare("INSERT INTO audit_events(id,tenant_id,category,action,target_kind,target_id,result) VALUES('prep',?,'business','affiliate.payout.prepared','batch',?,'success')").run(TENANT_ID,batch.id);
      if (when === 'received') sqlite.raw.prepare("INSERT INTO audit_events(id,tenant_id,category,action,target_kind,target_id,result) VALUES('received',?,'business','affiliate.payout.received','batch',?,'success')").run(TENANT_ID,batch.id);
      if (when === 'failed') sqlite.raw.prepare("INSERT INTO affiliate_payout_results(id,batch_id,affiliate_id,result,paid_amount_minor,settlement_line_id,imported_by) SELECT 'failed',?,'aff-del','failed',0,id,'staff' FROM affiliate_settlement_lines WHERE affiliate_id='aff-del' LIMIT 1").run(batch.id);
    }
    if (when !== 'before-batch') legacyDelete();
    const detail = await app.request(`http://localhost/api/affiliate-payments/aff-del/preview?lineAccountId=${ACCOUNT_ID}`);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({data:{code:'deleted-affiliate:aff-del',amount:0,conversionCount:0}});
    expect((await app.request(`http://localhost/api/affiliate-payments/unknown/preview?lineAccountId=${ACCOUNT_ID}`)).status).toBe(404);
    expect((await app.request('http://localhost/api/affiliate-payments/aff-del/preview?lineAccountId=other-shop')).status).toBe(404);
    const current=await getClosedAccountSettlement(db,period);
    const stepUpToken = await issueExportStepUpToken();
    const exportRes = await app.request(`http://localhost/api/affiliate-payout-batches/${batch.id}/export`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'export-after-del',
        'X-Step-Up-Token': stepUpToken,
        Authorization: `Bearer ${SESSION_TOKEN}`,
      },
      body: JSON.stringify({ lineAccountId: ACCOUNT_ID, expectedVersion: current!.batch!.version }),
    });
    expect(exportRes.status).toBe(200);
    const result = await exportRes.json() as {data:{csvAmount:number;excludedDeletedAmount?:number;receivedDeletedAmount:number;failedDeletedAmount:number}};
    const data = result.data;
    const download = await app.request('http://localhost'+(result as unknown as {data:{downloadUrl:string}}).data.downloadUrl);
    expect(download.status).toBe(200);
    expect(data.csvAmount + (data.excludedDeletedAmount ?? 0) + data.receivedDeletedAmount + data.failedDeletedAmount).toBe(8000);
    expect(data.receivedDeletedAmount).toBe(['received','legacy-export'].includes(when) ? 3000 : 0);
    // 振込データの行が減る時だけ記録する。ふつうの書き出しは、操作履歴の「削除」に数えない。
    const recorded = (action: string) => (sqlite.raw.prepare('SELECT COUNT(*) AS n FROM audit_events WHERE target_id=? AND action=?').get(batch.id, action) as { n: number }).n;
    expect(recorded('affiliate.payout.manual_settlement')).toBe(['before-export','prepared'].includes(when) ? 1 : 0);
    expect(recorded('affiliate.payout.prepared')).toBe(['before-batch','before-export','prepared'].includes(when) ? 1 : 0);
    expect(sqlite.raw.prepare("SELECT action FROM audit_events WHERE target_id=? AND lower(action) LIKE '%delete%'").all(batch.id)).toEqual([]);
    const resumed = await getClosedAccountSettlement(db,period);
    expect(resumed!.affiliates.find(a=>a.affiliateId==='aff-del')).toMatchObject({code:'deleted-affiliate:aff-del',amount:3000});
    expect([...r2.objects.values()].every(o=>!new TextDecoder().decode(o.bytes).includes('7654321'))).toBe(true);
    expect(resumed!.affiliates.find(a=>a.affiliateId==='aff-del')!.payoutStatus).toBe(when==='failed'?'failed':['received','legacy-export'].includes(when)?'received':undefined);
    const again = await app.request(`http://localhost/api/affiliate-payout-batches/${batch.id}/export`, {
      method:'POST', headers:{'Content-Type':'application/json','Idempotency-Key':'export-again-after-del','X-Step-Up-Token':await issueExportStepUpToken(),Authorization:`Bearer ${SESSION_TOKEN}`},
      body:JSON.stringify({lineAccountId:ACCOUNT_ID,expectedVersion:resumed!.batch!.version}),
    });
    expect(again.status).toBe(200);
    const repeated = (await again.json() as {data:typeof data}).data;
    expect(repeated.receivedDeletedAmount).toBe(data.receivedDeletedAmount);
    expect(repeated.excludedDeletedAmount??0).toBe(data.excludedDeletedAmount??0);
    expect(repeated.csvAmount + (repeated.excludedDeletedAmount??0) + repeated.receivedDeletedAmount + repeated.failedDeletedAmount).toBe(8000);
    expect(r2.objects.size).toBe(1);
  });
});
