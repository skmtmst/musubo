import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  claimOrGetAffiliateStatement,
  closeAffiliateAccountSettlement,
  createAffiliatePayoutBatch,
  createAffiliateStatement,
  getAffiliateBankProfile,
  getAffiliatePayoutBatchExport,
  getAffiliatePayoutDownload,
  getAffiliateStatementDownload,
  getClosedAccountSettlement,
  listUnpaidAccountSettlements,
  listAffiliateStatementsForSelf,
  markAffiliatePayoutExported,
  prepareAffiliateStatement,
  previewAffiliateAccountSettlement,
  saveAffiliateBankProfile,
} from '../src/affiliate-payouts.js';
import { setConversionApproval } from '../src/affiliate-offers.js';
import { ensureConversionRewardSnapshot } from '../src/affiliate-settlements.js';
import { asD1 } from './d1-test-helper.js';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
let sqlite: Database.Database;
let db: D1Database;

beforeEach(async () => {
  sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(join(import.meta.dirname, '..', 'bootstrap.sql'), 'utf8'));
  sqlite.prepare(
    `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
     VALUES (?, ?, ?, 'token', 'secret', ?)`,
  ).run('account-1', 'channel-1', '本店', TENANT_ID);
  sqlite.prepare(
    `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
     VALUES (?, ?, ?, 'token', 'secret', ?)`,
  ).run('account-2', 'channel-2', '別店', TENANT_ID);
  sqlite.exec(`
    INSERT INTO friends (id, line_user_id, display_name, line_account_id)
    VALUES ('friend-1', 'U1', '田中', 'account-1'), ('friend-2', 'U2', '別店', 'account-2');
    INSERT INTO affiliates
      (id, name, code, commission_rate, friend_id, tenant_id, line_account_id, hold_days)
    VALUES
      ('affiliate-1', '田中', 'tanaka', 0, 'friend-1', '${TENANT_ID}', 'account-1', 0),
      ('affiliate-2', '別店', 'other', 10, 'friend-2', '${TENANT_ID}', 'account-2', 0);
    INSERT INTO conversion_points (id, name, event_type, value, line_account_id)
    VALUES ('point-1', '購入', 'purchase', 10000, 'account-1'),
           ('point-2', '購入', 'purchase', 10000, 'account-2');
    INSERT INTO mileage_programs (id, code, name, created_at, updated_at)
    VALUES ('default', 'default', 'Harnessマイル', '2026-08-01', '2026-08-01');
    INSERT INTO affiliate_offers (id, name, reward_amount, line_account_id, created_at)
    VALUES ('offer-1', '定期便', 5000, 'account-1', '2026-08-01'),
           ('offer-2', '別店商品', 9999, 'account-2', '2026-08-01');
    INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at)
    VALUES ('link-1', 'affiliate-1', 'ref-1', 'account-1', 'offer-1', '2026-08-01'),
           ('link-2', 'affiliate-2', 'ref-2', 'account-2', 'offer-2', '2026-08-01');
    INSERT INTO conversion_events
      (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code,
       approval_status, approved_at, value_snapshot)
    VALUES
      ('conversion-1', 'point-1', 'friend-1', 'affiliate-1', 'ref-1', 'approved', '2026-08-10T00:00:00.000Z', 10000),
      ('conversion-other', 'point-2', 'friend-2', 'affiliate-2', 'ref-2', 'approved', '2026-08-10T00:00:00.000Z', 10000);
  `);
  db = asD1(sqlite);
  // 承認済みfixtureは承認時に版がある状態にする(全体締めは版だけを使う)。
  await ensureConversionRewardSnapshot(db, 'conversion-1', '2026-08-10T00:00:00.000Z');
  await ensureConversionRewardSnapshot(db, 'conversion-other', '2026-08-10T00:00:00.000Z');
});

describe('migration 318 affiliate settlement and payout ledger', () => {
  it('アカウント単位でpreviewし、版と冪等性を守って一度だけ締める', async () => {
    const period = {
      tenantId: TENANT_ID, lineAccountId: 'account-1',
      periodFrom: '2026-08-01T00:00:00.000Z', periodTo: '2026-08-31T23:59:59.000Z',
    };
    const preview = await previewAffiliateAccountSettlement(db, period);
    expect(preview).toMatchObject({
      totalAmount: 5000, conversionCount: 1,
      affiliates: [{ affiliateId: 'affiliate-1', amount: 5000, bankProfileRegistered: false }],
    });
    expect(JSON.stringify(preview)).not.toContain('affiliate-2');

    const closeInput = {
      ...period, actorId: 'staff-1', expectedPreviewVersion: preview.previewVersion,
      idempotencyKey: 'settlement-request-1', requestFingerprint: 'fingerprint-1',
      now: '2026-09-01T00:00:00.000Z',
    };
    const created = await closeAffiliateAccountSettlement(db, closeInput);
    expect(created).toMatchObject({ kind: 'created', totalAmount: 5000, conversionCount: 1, version: 1 });
    expect(await closeAffiliateAccountSettlement(db, closeInput)).toMatchObject({ kind: 'duplicate', totalAmount: 5000 });
    expect(await closeAffiliateAccountSettlement(db, { ...closeInput, requestFingerprint: 'different' }))
      .toEqual({ kind: 'idempotency_conflict' });
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM affiliate_reward_entries').get()).toEqual({ count: 1 });
  });

  it('報酬0円の成果は締め対象から外れ、件数と対象がプレビューに出る(N-219)', async () => {
    // 案件に結びつかない承認済み成果は、版が0円で保存される。
    // 締め対象から外れるのは仕様どおりだが、黙って捨てずに返す。
    sqlite.exec(`
      INSERT INTO conversion_events
        (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code,
         approval_status, approved_at, value_snapshot)
      VALUES ('conversion-zero', 'point-1', 'friend-1', 'affiliate-1', NULL,
        'approved', '2026-08-15T00:00:00.000Z', 10000);
    `);
    await ensureConversionRewardSnapshot(db, 'conversion-zero', '2026-08-15T00:00:00.000Z');
    const calc = sqlite.prepare(
      `SELECT amount_minor FROM affiliate_reward_calculations WHERE conversion_event_id = 'conversion-zero'`,
    ).get() as { amount_minor: number };
    expect(calc.amount_minor).toBe(0);

    const period = {
      tenantId: TENANT_ID, lineAccountId: 'account-1',
      periodFrom: '2026-08-01T00:00:00.000Z', periodTo: '2026-08-31T23:59:59.000Z',
    };
    const preview = await previewAffiliateAccountSettlement(db, period);
    // 締める額・件数は従来どおり0円を数えない。
    expect(preview).toMatchObject({ totalAmount: 5000, conversionCount: 1 });
    // 外れた行は件数と対象を返す。
    expect(preview.excludedZeroAmount.count).toBe(1);
    expect(preview.excludedZeroAmount.rows).toEqual([
      expect.objectContaining({
        conversionEventId: 'conversion-zero',
        affiliateId: 'affiliate-1',
        approvedAt: '2026-08-15T00:00:00.000Z',
        rewardAmount: 0,
      }),
    ]);

    // 締めは従来どおり0円を含めず成立する(除外仕様は変えない)。
    const closed = await closeAffiliateAccountSettlement(db, {
      ...period, actorId: 'staff-1', expectedPreviewVersion: preview.previewVersion,
      idempotencyKey: 'settlement-zero-1', requestFingerprint: 'zero-1',
    });
    expect(closed).toMatchObject({ kind: 'created', totalAmount: 5000, conversionCount: 1 });
  });

  it('承認時の版があれば全体締めも凍結し、entryへ必ず紐付ける', async () => {
    sqlite.exec(`
      INSERT INTO conversion_events
        (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code,
         approval_status, approved_at, value_snapshot)
      VALUES ('conversion-new', 'point-1', 'friend-1', 'affiliate-1', 'ref-1',
        'pending', NULL, 10000);
    `);
    expect(await setConversionApproval(db, 'conversion-new', 'approved')).toBe(true);
    const period = {
      tenantId: TENANT_ID, lineAccountId: 'account-1',
      periodFrom: '2026-08-01T00:00:00.000Z', periodTo: '2099-01-01T00:00:00.000Z',
    };
    const before = await previewAffiliateAccountSettlement(db, period);
    // conversion-1(版あり5000)+conversion-new(版あり5000)
    expect(before).toMatchObject({ totalAmount: 10000, conversionCount: 2 });
    sqlite.exec(`UPDATE affiliate_offers SET reward_amount = 99999 WHERE id = 'offer-1'`);
    const edited = await previewAffiliateAccountSettlement(db, period);
    // 両方とも承認時の版で凍結され、編集で動かない
    expect(edited).toMatchObject({ totalAmount: 10000, conversionCount: 2 });
    const closed = await closeAffiliateAccountSettlement(db, {
      ...period, actorId: 'staff-1', expectedPreviewVersion: edited.previewVersion,
      idempotencyKey: 'settlement-frozen-1', requestFingerprint: 'frozen-1',
    });
    expect(closed).toMatchObject({ kind: 'created', totalAmount: 10000, conversionCount: 2 });
    expect(sqlite.prepare(
      `SELECT COUNT(*) AS c FROM affiliate_reward_entries WHERE reward_calculation_id IS NULL`,
    ).get()).toEqual({ c: 0 });
    expect(sqlite.prepare(
      `SELECT re.amount_minor AS a FROM affiliate_reward_entries re
        JOIN affiliate_reward_calculations c ON c.id = re.reward_calculation_id
       WHERE re.conversion_event_id = 'conversion-new'`,
    ).get()).toEqual({ a: 5000 });
  });

  it('真の同時全体締めでも二重計上せず同一操作は回収する', async () => {
    const period = {
      tenantId: TENANT_ID, lineAccountId: 'account-1',
      periodFrom: '2026-08-01T00:00:00.000Z', periodTo: '2026-08-31T23:59:59.000Z',
    };
    const preview = await previewAffiliateAccountSettlement(db, period);
    const input = {
      ...period, actorId: 'staff-1', expectedPreviewVersion: preview.previewVersion,
      idempotencyKey: 'settlement-race-1', requestFingerprint: 'race-1',
    };
    const [a, b] = await Promise.all([
      closeAffiliateAccountSettlement(db, input),
      closeAffiliateAccountSettlement(db, input),
    ]);
    expect([a.kind, b.kind].sort()).toEqual(['created', 'duplicate']);
    const ids = [a, b].map((r) => (r as { settlementId: string }).settlementId);
    expect(ids[0]).toBe(ids[1]);
    expect(sqlite.prepare(`SELECT COUNT(*) AS c FROM affiliate_settlements`).get()).toEqual({ c: 1 });
    expect(sqlite.prepare(`SELECT COUNT(*) AS c FROM affiliate_reward_entries`).get()).toEqual({ c: 1 });
  });

  it('口座番号を返さず、版競合を409用の結果へ分ける', async () => {
    const base = {
      tenantId: TENANT_ID, lineAccountId: 'account-1', affiliateId: 'affiliate-1',
      bankCode: '0001', bankName: 'テスト銀行', branchCode: '001', branchName: '本店',
      accountType: 'ordinary' as const, encryptedAccountNumber: 'v1.encrypted.payload',
      accountLast4: '4567', accountHolderName: 'ﾀﾅｶ', accountFingerprint: 'fingerprint',
      expectedVersion: 0, idempotencyKey: 'bank-request-1', requestFingerprint: 'request-1',
      now: '2026-09-01T00:00:00.000Z',
    };
    const created = await saveAffiliateBankProfile(db, base);
    expect(created).toMatchObject({ kind: 'created', profile: { accountLast4: '4567', version: 1 } });
    expect(JSON.stringify(created)).not.toContain('v1.encrypted.payload');
    expect(JSON.stringify(await getAffiliateBankProfile(db, base))).not.toContain('v1.encrypted.payload');
    expect(await saveAffiliateBankProfile(db, { ...base, idempotencyKey: 'bank-request-2' }))
      .toEqual({ kind: 'changed' });
  });

  it('締めsnapshotから支払batch・CSV用行・明細を作る', async () => {
    const period = {
      tenantId: TENANT_ID, lineAccountId: 'account-1',
      periodFrom: '2026-08-01T00:00:00.000Z', periodTo: '2026-08-31T23:59:59.000Z',
    };
    const preview = await previewAffiliateAccountSettlement(db, period);
    const settlement = await closeAffiliateAccountSettlement(db, {
      ...period, actorId: 'staff-1', expectedPreviewVersion: preview.previewVersion,
      idempotencyKey: 'settlement-request-1', requestFingerprint: 'settlement-fingerprint',
    });
    if (settlement.kind !== 'created') throw new Error('settlement was not created');
    expect(await getClosedAccountSettlement(db, { ...period, settlementId: 'not-this-settlement' })).toBeNull();
    expect(await getClosedAccountSettlement(db, { ...period, settlementId: settlement.settlementId })).toMatchObject({ settlementId: settlement.settlementId });
    const unpaid = await listUnpaidAccountSettlements(db, { tenantId: TENANT_ID, lineAccountId: 'account-1', offset: 0 });
    expect(unpaid.items).toMatchObject([{ settlementId: settlement.settlementId, csvExported: 0, totalAmount: 5000 }]);
    expect((await previewAffiliateAccountSettlement(db, { ...period, periodFrom: '2026-09-01', periodTo: '2026-09-30' })).totalAmount).toBe(0);
    expect(await createAffiliatePayoutBatch(db, {
      tenantId: TENANT_ID, lineAccountId: 'account-1', settlementId: settlement.settlementId,
      expectedVersion: 1, bankFormat: 'zengin_csv', actorId: 'staff-1',
      idempotencyKey: 'batch-request-missing', requestFingerprint: 'batch-missing',
    })).toMatchObject({ kind: 'bank_missing', missingAffiliateIds: ['affiliate-1'] });

    await saveAffiliateBankProfile(db, {
      tenantId: TENANT_ID, lineAccountId: 'account-1', affiliateId: 'affiliate-1',
      bankCode: '0001', bankName: 'テスト銀行', branchCode: '001', branchName: '本店',
      accountType: 'ordinary', encryptedAccountNumber: 'encrypted-number', accountLast4: '4567',
      accountHolderName: 'ﾀﾅｶ', accountFingerprint: 'bank-fingerprint', expectedVersion: 0,
      idempotencyKey: 'bank-request-1', requestFingerprint: 'bank-fingerprint-1',
    });
    const batchResult = await createAffiliatePayoutBatch(db, {
      tenantId: TENANT_ID, lineAccountId: 'account-1', settlementId: settlement.settlementId,
      expectedVersion: 1, bankFormat: 'zengin_csv', actorId: 'staff-1',
      idempotencyKey: 'batch-request-1', requestFingerprint: 'batch-fingerprint-1',
    });
    if (batchResult.kind !== 'created') throw new Error('batch was not created');
    const exportData = await getAffiliatePayoutBatchExport(db, {
      tenantId: TENANT_ID, lineAccountId: 'account-1', batchId: batchResult.batch.id,
    });
    expect(exportData).toMatchObject({ lines: [{ amount: 5000, encryptedAccountNumber: 'encrypted-number' }] });
    const exportInput = {
      tenantId: TENANT_ID, lineAccountId: 'account-1', batchId: batchResult.batch.id,
      expectedVersion: 1, idempotencyKey: 'export-request-1', requestFingerprint: 'export-fingerprint-1',
      objectKey: 'affiliate-payouts/file.csv', checksum: 'checksum',
      expiresAt: '2026-09-01T01:00:00.000Z', downloadTokenHash: 'token-hash',
      now: '2026-09-01T00:00:00.000Z',
    };
    expect(await markAffiliatePayoutExported(db, exportInput))
      .toMatchObject({ kind: 'exported', batch: { version: 2, state: 'exported' } });
    expect(await markAffiliatePayoutExported(db, {
      ...exportInput, downloadTokenHash: 'replacement-token-hash',
      expiresAt: '2026-09-01T01:15:00.000Z',
    })).toMatchObject({ kind: 'duplicate', batch: { version: 2, state: 'exported' } });
    expect(await getAffiliatePayoutDownload(db, {
      tenantId: TENANT_ID, lineAccountId: 'account-1', batchId: batchResult.batch.id,
      tokenHash: 'replacement-token-hash', now: '2026-09-01T00:30:00.000Z',
    })).toEqual({ objectKey: 'affiliate-payouts/file.csv', fileChecksum: 'checksum', lineCount: batchResult.batch.lineCount });

    expect((await listUnpaidAccountSettlements(db, { tenantId: TENANT_ID, lineAccountId: 'account-1', offset: 0 })).items[0].csvExported).toBe(1);
    expect(await createAffiliatePayoutBatch(db, {
      tenantId: TENANT_ID, lineAccountId: 'account-1', settlementId: settlement.settlementId,
      expectedVersion: 1, bankFormat: 'zengin_csv', actorId: 'staff-1',
      idempotencyKey: 'another-batch-key', requestFingerprint: 'another-batch',
    })).toMatchObject({ kind: 'already_exists' });
    sqlite.prepare("UPDATE affiliate_settlements SET state = 'paid' WHERE id = ?").run(settlement.settlementId);
    expect((await listUnpaidAccountSettlements(db, { tenantId: TENANT_ID, lineAccountId: 'account-1', offset: 0 })).items).toEqual([]);
    sqlite.prepare("UPDATE affiliate_settlements SET state = 'closed' WHERE id = ?").run(settlement.settlementId);
    const snapshot = await prepareAffiliateStatement(db, {
      tenantId: TENANT_ID, lineAccountId: 'account-1',
      settlementId: settlement.settlementId, affiliateId: 'affiliate-1',
    });
    expect(snapshot).toMatchObject({ totalAmount: 5000, lineCount: 1, settlementVersion: 1 });
    if (!snapshot) throw new Error('statement snapshot missing');
    const statement = await createAffiliateStatement(db, {
      tenantId: TENANT_ID, lineAccountId: 'account-1', snapshot,
      objectKey: 'affiliate-statements/file.pdf', checksum: 'pdf-checksum',
      idempotencyKey: 'statement-request-1', requestFingerprint: 'statement-fingerprint-1',
      actorId: 'staff-1', expiresAt: '2026-10-01T00:00:00.000Z',
      now: '2026-09-01T00:00:00.000Z',
    });
    expect(await listAffiliateStatementsForSelf(db, {
      tenantId: TENANT_ID, lineAccountId: 'account-1', affiliateId: 'affiliate-1',
    })).toEqual([statement]);
    expect(await getAffiliateStatementDownload(db, {
      tenantId: TENANT_ID, lineAccountId: 'account-1', affiliateId: 'affiliate-1',
      statementId: statement.id, now: '2026-09-02T00:00:00.000Z',
    })).toMatchObject({ objectKey: 'affiliate-statements/file.pdf' });
    expect(await getAffiliateStatementDownload(db, {
      tenantId: TENANT_ID, lineAccountId: 'account-2', affiliateId: 'affiliate-1',
      statementId: statement.id, now: '2026-09-02T00:00:00.000Z',
    })).toBeNull();
  });
});

async function payoutInput(lineAccountId = 'account-1', month = '08') {
  const period = {
    tenantId: TENANT_ID, lineAccountId,
    periodFrom: `2026-${month}-01T00:00:00.000Z`,
    periodTo: `2026-${month}-${month === '08' ? '31' : '30'}T23:59:59.000Z`,
  };
  const preview = await previewAffiliateAccountSettlement(db, period);
  const settlement = await closeAffiliateAccountSettlement(db, {
    ...period, actorId: 'staff-1', expectedPreviewVersion: preview.previewVersion,
    idempotencyKey: `settlement-${lineAccountId}-${month}`, requestFingerprint: `settlement-${lineAccountId}-${month}`,
  });
  if (settlement.kind !== 'created') throw new Error('settlement was not created');
  const affiliateId = lineAccountId === 'account-1' ? 'affiliate-1' : 'affiliate-2';
  const profile = await getAffiliateBankProfile(db, { ...period, affiliateId });
  if (!profile) await saveAffiliateBankProfile(db, {
    ...period, affiliateId, bankCode: '0001', bankName: 'テスト銀行',
    branchCode: '001', branchName: '本店', accountType: 'ordinary',
    encryptedAccountNumber: 'encrypted-number', accountLast4: '4567',
    accountHolderName: 'ﾀﾅｶ', accountFingerprint: 'bank-fingerprint',
    expectedVersion: 0, idempotencyKey: 'bank-request-1', requestFingerprint: 'bank-fingerprint-1',
  });
  return {
    tenantId: TENANT_ID, lineAccountId, settlementId: settlement.settlementId,
    expectedVersion: 1, bankFormat: 'zengin_csv' as const, actorId: 'staff-1',
    idempotencyKey: 'batch-request-1', requestFingerprint: 'batch-fingerprint-1',
  };
}

async function nextMonthPayoutInput() {
  sqlite.exec(`INSERT INTO conversion_events
    (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, approved_at, value_snapshot)
    VALUES ('conversion-next', 'point-1', 'friend-1', 'affiliate-1', 'ref-1', 'approved', '2026-09-10T00:00:00.000Z', 10000)`);
  await ensureConversionRewardSnapshot(db, 'conversion-next', '2026-09-10T00:00:00.000Z');
  return payoutInput('account-1', '09');
}

function expectPayoutCounts(batches: number, lines: number) {
  expect(sqlite.prepare('SELECT COUNT(*) AS count FROM affiliate_payout_batches').get()).toEqual({ count: batches });
  expect(sqlite.prepare('SELECT COUNT(*) AS count FROM affiliate_payout_batch_lines').get()).toEqual({ count: lines });
  expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
}

async function createPayoutFixture(input: Awaited<ReturnType<typeof payoutInput>>) {
  const result = await createAffiliatePayoutBatch(db, input);
  if (result.kind !== 'created') throw new Error('batch was not created');
  return result.batch;
}

function duplicateLegacyBatch(batchId: string, duplicateId = 'legacy-duplicate') {
  sqlite.prepare(`INSERT INTO affiliate_payout_batches
    (id, organization_id, line_account_id, settlement_id, total_amount_minor, currency, line_count,
     state, bank_format, created_by, version, idempotency_key, request_fingerprint)
    SELECT ?, organization_id, line_account_id, settlement_id, total_amount_minor, currency, line_count,
     'created', bank_format, created_by, 1, ?, request_fingerprint FROM affiliate_payout_batches WHERE id=?`)
    .run(duplicateId, duplicateId, batchId);
  sqlite.prepare(`INSERT INTO affiliate_payout_batch_lines
    (id, batch_id, settlement_line_id, affiliate_id, amount_minor, bank_code, bank_name, branch_code,
     branch_name, account_type, account_number_encrypted, account_last4, account_holder_name)
    SELECT 'legacy-'||id, ?, settlement_line_id, affiliate_id, amount_minor, bank_code, bank_name,
     branch_code, branch_name, account_type, account_number_encrypted, account_last4, account_holder_name
    FROM affiliate_payout_batch_lines WHERE batch_id=?`).run(duplicateId, batchId);
  return duplicateId;
}

function exportInput(batchId: string, lineAccountId = 'account-1') {
  return {
    tenantId: TENANT_ID, lineAccountId, batchId,
    expectedVersion: 1, idempotencyKey: 'export-' + batchId, requestFingerprint: 'export-fingerprint',
    objectKey: batchId + '.csv', checksum: 'checksum', expiresAt: '2099-01-01T00:00:00.000Z',
    downloadTokenHash: 'token-' + batchId, now: '2026-09-01T00:00:00.000Z',
  };
}

describe('同じ締めの振込準備と書き出しを一度に限る', () => {
  it.each(['created', 'approved', 'exported', 'imported'])('別の鍵では作り直さず、同じ鍵は再送できる（%s）', async state => {
    const input = await payoutInput();
    const batch = await createPayoutFixture(input);
    sqlite.prepare('UPDATE affiliate_payout_batches SET state=? WHERE id=?').run(state, batch.id);
    const existing = { ...batch, state };
    expect(await createAffiliatePayoutBatch(db, { ...input, idempotencyKey: 'new-key' }))
      .toEqual({ kind: 'already_exists', batch: existing });
    expect(await createAffiliatePayoutBatch(db, input)).toEqual({ kind: 'duplicate', batch: existing });
    expect(await createAffiliatePayoutBatch(db, { ...input, requestFingerprint: 'changed' }))
      .toEqual({ kind: 'idempotency_conflict' });
    expectPayoutCounts(1, 1);
  });

  it('同時に別の鍵が届いてもバッチと明細は一つだけ', async () => {
    const input = await payoutInput();
    const batch = db.batch.bind(db);
    let attempted = 0;
    db.batch = async <T>(statements: D1PreparedStatement[]) => {
      attempted++;
      return batch<T>(statements);
    };
    const results = await Promise.all([
      createAffiliatePayoutBatch(db, input),
      createAffiliatePayoutBatch(db, { ...input, idempotencyKey: 'parallel-key' }),
    ]);
    expect(attempted).toBe(2);
    expect(results.map(result => result.kind).sort()).toEqual(['already_exists', 'created']);
    const ids = results.map(result => 'batch' in result ? result.batch.id : null);
    expect(ids[0]).toBe(ids[1]);
    expectPayoutCounts(1, 1);
  });

  it('同じ鍵の同時再送は同じバッチを返す', async () => {
    const input = await payoutInput();
    const results = await Promise.all([
      createAffiliatePayoutBatch(db, input),
      createAffiliatePayoutBatch(db, input),
    ]);
    expect(results.map(result => result.kind).sort()).toEqual(['created', 'duplicate']);
    const ids = results.map(result => 'batch' in result ? result.batch.id : null);
    expect(ids[0]).not.toBeNull();
    expect(ids[1]).toBe(ids[0]);
    expectPayoutCounts(1, 1);
  });

  it('同じ店舗の別々の締めに同じ鍵が同時に使われたら片方は競合になる', async () => {
    const first = await payoutInput();
    const second = await nextMonthPayoutInput();
    const results = await Promise.all([
      createAffiliatePayoutBatch(db, first),
      createAffiliatePayoutBatch(db, { ...second, requestFingerprint: 'second-settlement' }),
    ]);
    expect(results.map(result => result.kind).sort()).toEqual(['created', 'idempotency_conflict']);
    expectPayoutCounts(1, 1);
  });

  it('返事を失って別の鍵で再送しても既存を返し、訂正前の口座明細を上書きしない', async () => {
    const input = await payoutInput();
    await createAffiliatePayoutBatch(db, input);
    const original = sqlite.prepare('SELECT * FROM affiliate_payout_batches').get() as { id: string };
    const lines = sqlite.prepare('SELECT * FROM affiliate_payout_batch_lines').all();
    expect(await saveAffiliateBankProfile(db, {
      ...input, affiliateId: 'affiliate-1', bankCode: '0002', bankName: '変更後銀行',
      branchCode: '002', branchName: '変更後支店', accountType: 'ordinary',
      encryptedAccountNumber: 'new-encrypted-number', accountLast4: '5678',
      accountHolderName: 'ﾀﾅｶ', accountFingerprint: 'new-bank-fingerprint',
      expectedVersion: 1, idempotencyKey: 'bank-new', requestFingerprint: 'bank-new',
    })).toMatchObject({ kind: 'updated', profile: { bankCode: '0002', accountLast4: '5678', version: 2 } });
    expect(await createAffiliatePayoutBatch(db, { ...input, idempotencyKey: 'lost-response' }))
      .toMatchObject({ kind: 'already_exists', batch: { id: original.id, state: 'created' } });
    expect(sqlite.prepare('SELECT * FROM affiliate_payout_batches').get()).toEqual(original);
    expect(sqlite.prepare('SELECT * FROM affiliate_payout_batch_lines').all()).toEqual(lines);
    expect(await getAffiliatePayoutBatchExport(db, { ...input, batchId: original.id }))
      .toMatchObject({ lines: [{ bankCode: '0001', encryptedAccountNumber: 'encrypted-number' }] });
    expectPayoutCounts(1, 1);
  });

  it.each(['version', 'state'])('締めの%sが読取後に変わったらバッチも明細も作らない', async field => {
    const input = await payoutInput();
    const batch = db.batch.bind(db);
    db.batch = async <T>(statements: D1PreparedStatement[]) => {
      if (field === 'version') sqlite.prepare('UPDATE affiliate_settlements SET version=version+1 WHERE id=?').run(input.settlementId);
      else sqlite.prepare("UPDATE affiliate_settlements SET state='exported' WHERE id=?").run(input.settlementId);
      return batch<T>(statements);
    };
    expect(await createAffiliatePayoutBatch(db, input)).toEqual({ kind: 'changed' });
    expectPayoutCounts(0, 0);
  });

  it.each(['exported', 'imported'])('古い2つのバッチで片方が%sなら別の書き出しを止める', async state => {
    const batch = await createPayoutFixture(await payoutInput());
    const duplicateId = duplicateLegacyBatch(batch.id);
    const exported = await markAffiliatePayoutExported(db, exportInput(batch.id));
    expect(exported).toMatchObject({ kind: 'exported' });
    if (state === 'imported') sqlite.prepare("UPDATE affiliate_payout_batches SET state='imported', exported_at=NULL WHERE id=?").run(batch.id);
    expect(await getAffiliatePayoutBatchExport(db, { tenantId: TENANT_ID, lineAccountId: 'account-1', batchId: duplicateId }))
      .toMatchObject({ batch: { id: duplicateId }, otherExportedBatch: { id: batch.id, state } });
    const duplicate = sqlite.prepare('SELECT * FROM affiliate_payout_batches WHERE id=?').get(duplicateId);
    expect(await markAffiliatePayoutExported(db, exportInput(duplicateId)))
      .toMatchObject({ kind: 'settlement_already_exported', batch: { id: batch.id, state } });
    expect(sqlite.prepare('SELECT * FROM affiliate_payout_batches WHERE id=?').get(duplicateId)).toEqual(duplicate);
    expectPayoutCounts(2, 2);
    if (state === 'exported') {
      expect(await markAffiliatePayoutExported(db, { ...exportInput(batch.id), downloadTokenHash: 'replay-token' }))
        .toMatchObject({ kind: 'duplicate', batch: { id: batch.id, state: 'exported', version: 2 }, objectKey: batch.id + '.csv' });
      expect(await getAffiliatePayoutDownload(db, {
        tenantId: TENANT_ID, lineAccountId: 'account-1', batchId: batch.id,
        tokenHash: 'replay-token', now: '2026-09-01T00:00:00.000Z',
      })).toMatchObject({ objectKey: batch.id + '.csv' });
    }
  });

  it.each([
    ['古い方', 'exported'], ['新しい方', 'exported'], ['古い方', 'imported'], ['新しい方', 'imported'],
  ])('古い2つのバッチで%sが%sなら、締めの読み出しも作り直しの断りもそちらを返す', async (which, state) => {
    const input = await payoutInput();
    const batch = await createPayoutFixture(input);
    const duplicateId = duplicateLegacyBatch(batch.id);
    sqlite.prepare("UPDATE affiliate_payout_batches SET created_at='2026-08-31T00:00:00.000Z' WHERE id=?").run(batch.id);
    sqlite.prepare("UPDATE affiliate_payout_batches SET created_at='2026-09-01T00:00:00.000Z' WHERE id=?").run(duplicateId);
    const exportedId = which === '古い方' ? batch.id : duplicateId;
    sqlite.prepare('UPDATE affiliate_payout_batches SET state=? WHERE id=?').run(state, exportedId);
    const period = sqlite.prepare('SELECT period_from AS periodFrom, period_to AS periodTo FROM affiliate_settlements WHERE id=?')
      .get(input.settlementId) as { periodFrom: string; periodTo: string };
    expect(await getClosedAccountSettlement(db, { tenantId: TENANT_ID, lineAccountId: 'account-1', ...period }))
      .toMatchObject({ settlementId: input.settlementId, batch: { id: exportedId, state } });
    expect(await createAffiliatePayoutBatch(db, { ...input, idempotencyKey: 'new-key' }))
      .toMatchObject({ kind: 'already_exists', batch: { id: exportedId, state } });
    expectPayoutCounts(2, 2);
  });

  it('古い未書き出し2件に同時に書き出しが来ても先に確定した一件だけ通る', async () => {
    const batch = await createPayoutFixture(await payoutInput());
    const duplicateId = duplicateLegacyBatch(batch.id);
    const results = await Promise.all([
      markAffiliatePayoutExported(db, exportInput(batch.id)),
      markAffiliatePayoutExported(db, exportInput(duplicateId)),
    ]);
    expect(results.map(result => result.kind).sort()).toEqual(['exported', 'settlement_already_exported']);
    const winner = results.find(result => result.kind === 'exported');
    expect(results.find(result => result.kind === 'settlement_already_exported')).toMatchObject({
      batch: { id: winner && 'batch' in winner ? winner.batch.id : null },
    });
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM affiliate_payout_batches WHERE state='exported'").get()).toEqual({ count: 1 });
    expectPayoutCounts(2, 2);
  });

  it('既に両方書き出し済みの古いデータでも同じバッチの再ダウンロードを維持する', async () => {
    const batch = await createPayoutFixture(await payoutInput());
    const duplicateId = duplicateLegacyBatch(batch.id);
    await markAffiliatePayoutExported(db, exportInput(batch.id));
    const old = exportInput(duplicateId);
    sqlite.prepare(`UPDATE affiliate_payout_batches SET state='exported', version=2,
      export_idempotency_key=?, export_request_fingerprint=?, export_object_key=?, file_checksum=?, exported_at=?
      WHERE id=?`).run(old.idempotencyKey, old.requestFingerprint, old.objectKey, old.checksum, old.now, duplicateId);
    expect(await markAffiliatePayoutExported(db, { ...old, downloadTokenHash: 'legacy-token' }))
      .toMatchObject({ kind: 'duplicate', batch: { id: duplicateId, state: 'exported', version: 2 }, objectKey: old.objectKey });
    expect(await getAffiliatePayoutDownload(db, {
      tenantId: TENANT_ID, lineAccountId: 'account-1', batchId: duplicateId,
      tokenHash: 'legacy-token', now: '2026-09-01T00:00:00.000Z',
    })).toMatchObject({ objectKey: old.objectKey });
    expectPayoutCounts(2, 2);
  });

  it('別の店舗・別の締めは作成も書き出しも妨げない', async () => {
    const first = await createPayoutFixture(await payoutInput());
    const other = await createPayoutFixture(await payoutInput('account-2'));
    const next = await createPayoutFixture({ ...await nextMonthPayoutInput(), idempotencyKey: 'next-month' });
    expect(await markAffiliatePayoutExported(db, exportInput(first.id))).toMatchObject({ kind: 'exported' });
    expect(await markAffiliatePayoutExported(db, exportInput(other.id, 'account-2'))).toMatchObject({ kind: 'exported' });
    expect(await markAffiliatePayoutExported(db, exportInput(next.id))).toMatchObject({ kind: 'exported' });
    expectPayoutCounts(3, 3);
  });
});


it('明細の履歴トリガーを含む更新件数でも新規と再試行を識別する', async () => {
  const period = {
    tenantId: TENANT_ID, lineAccountId: 'account-1',
    periodFrom: '2026-08-01T00:00:00.000Z', periodTo: '2026-08-31T23:59:59.000Z',
  };
  const preview = await previewAffiliateAccountSettlement(db, period);
  const closed = await closeAffiliateAccountSettlement(db, {
    ...period, actorId: 'staff-1', expectedPreviewVersion: preview.previewVersion,
    idempotencyKey: 'trigger-settlement', requestFingerprint: 'trigger-fingerprint',
    now: '2026-09-01T00:00:00.000Z',
  });
  if (closed.kind !== 'created') throw new Error('settlement missing');
  const snapshot = await prepareAffiliateStatement(db, {
    tenantId: TENANT_ID, lineAccountId: 'account-1', settlementId: closed.settlementId,
    affiliateId: 'affiliate-1',
  });
  if (!snapshot) throw new Error('statement snapshot missing');
  const originalBatch = db.batch.bind(db);
  const triggerDb = {
    ...db,
    async batch(statements: D1PreparedStatement[]) {
      const before = sqlite.prepare('SELECT total_changes() AS count').get() as { count: number };
      const results = await originalBatch(statements);
      const after = sqlite.prepare('SELECT total_changes() AS count').get() as { count: number };
      results[0].meta.changes = after.count - before.count;
      return results;
    },
  } as D1Database;
  const input = {
    ...period, snapshot, objectKey: 'statements/trigger.pdf',
    idempotencyKey: 'trigger-statement', requestFingerprint: 'trigger-statement-fingerprint',
    actorId: 'staff-1', expiresAt: '2026-10-01T00:00:00.000Z',
    now: '2026-09-01T00:00:00.000Z',
  };
  expect(await claimOrGetAffiliateStatement(triggerDb, input)).toMatchObject({
    kind: 'created', objectKey: input.objectKey, requestFingerprint: input.requestFingerprint,
    generatedBy: input.actorId, fileChecksum: null, snapshotJson: JSON.stringify(snapshot),
    statement: {
      lineAccountId: input.lineAccountId, affiliateId: snapshot.affiliateId,
      settlementId: snapshot.settlementId, totalAmount: snapshot.totalAmount,
      status: 'generated', version: 1, expiresAt: input.expiresAt, createdAt: input.now,
    },
  });
  expect(await claimOrGetAffiliateStatement(triggerDb, input)).toMatchObject({ kind: 'existing', sameKey: true });
  expect(await claimOrGetAffiliateStatement(triggerDb, { ...input, idempotencyKey: 'another-key' }))
    .toMatchObject({ kind: 'existing', sameKey: false });
  expect(sqlite.prepare('SELECT COUNT(*) AS count FROM affiliate_statements').get()).toEqual({ count: 1 });
});
