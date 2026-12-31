export type AffiliateBankAccountType = 'ordinary' | 'checking';

export interface AffiliateBankProfile {
  affiliateId: string;
  lineAccountId: string;
  bankCode: string;
  bankName: string;
  branchCode: string;
  branchName: string;
  accountType: AffiliateBankAccountType;
  accountLast4: string;
  accountHolderName: string;
  version: number;
  updatedAt: string;
}

type BankProfileRow = {
  affiliate_id: string;
  line_account_id: string;
  bank_code: string;
  bank_name: string;
  branch_code: string;
  branch_name: string;
  account_type: AffiliateBankAccountType;
  account_number_encrypted: string;
  account_last4: string;
  account_holder_name: string;
  version: number;
  last_idempotency_key: string;
  last_request_fingerprint: string;
  updated_at: string;
};

function bankProfile(row: BankProfileRow): AffiliateBankProfile {
  return {
    affiliateId: row.affiliate_id,
    lineAccountId: row.line_account_id,
    bankCode: row.bank_code,
    bankName: row.bank_name,
    branchCode: row.branch_code,
    branchName: row.branch_name,
    accountType: row.account_type,
    accountLast4: row.account_last4,
    accountHolderName: row.account_holder_name,
    version: Number(row.version),
    updatedAt: row.updated_at,
  };
}

export async function getAffiliateBankProfile(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; affiliateId: string },
): Promise<AffiliateBankProfile | null> {
  const row = await db.prepare(
    `SELECT * FROM affiliate_bank_profiles
      WHERE organization_id = ? AND line_account_id = ? AND affiliate_id = ?`,
  ).bind(input.tenantId, input.lineAccountId, input.affiliateId).first<BankProfileRow>();
  return row ? bankProfile(row) : null;
}

export type SaveAffiliateBankProfileResult =
  | { kind: 'created'; profile: AffiliateBankProfile }
  | { kind: 'updated'; profile: AffiliateBankProfile }
  | { kind: 'duplicate'; profile: AffiliateBankProfile }
  | { kind: 'changed' }
  | { kind: 'idempotency_conflict' };

export async function saveAffiliateBankProfile(
  db: D1Database,
  input: {
    tenantId: string;
    lineAccountId: string;
    affiliateId: string;
    bankCode: string;
    bankName: string;
    branchCode: string;
    branchName: string;
    accountType: AffiliateBankAccountType;
    encryptedAccountNumber: string;
    accountLast4: string;
    accountHolderName: string;
    accountFingerprint: string;
    expectedVersion: number;
    idempotencyKey: string;
    requestFingerprint: string;
    now?: string;
  },
): Promise<SaveAffiliateBankProfileResult> {
  const existing = await db.prepare(
    `SELECT * FROM affiliate_bank_profiles
      WHERE organization_id = ? AND line_account_id = ? AND affiliate_id = ?`,
  ).bind(input.tenantId, input.lineAccountId, input.affiliateId).first<BankProfileRow>();
  if (existing?.last_idempotency_key === input.idempotencyKey) {
    return existing.last_request_fingerprint === input.requestFingerprint
      ? { kind: 'duplicate', profile: bankProfile(existing) }
      : { kind: 'idempotency_conflict' };
  }
  if ((existing?.version ?? 0) !== input.expectedVersion) return { kind: 'changed' };

  const now = input.now ?? new Date().toISOString();
  if (!existing) {
    await db.prepare(
      `INSERT INTO affiliate_bank_profiles
         (affiliate_id, organization_id, line_account_id, bank_code, bank_name,
          branch_code, branch_name, account_type, account_number_encrypted,
          account_last4, account_holder_name, account_fingerprint, version,
          last_idempotency_key, last_request_fingerprint, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?
       WHERE NOT EXISTS(SELECT 1 FROM affiliates WHERE id=? AND substr(code,1,18)='deleted-affiliate:')`,
    ).bind(
      input.affiliateId, input.tenantId, input.lineAccountId, input.bankCode,
      input.bankName, input.branchCode, input.branchName, input.accountType,
      input.encryptedAccountNumber, input.accountLast4, input.accountHolderName,
      input.accountFingerprint, input.idempotencyKey, input.requestFingerprint, now, now, input.affiliateId,
    ).run();
  } else {
    const changed = await db.prepare(
      `UPDATE affiliate_bank_profiles
          SET bank_code = ?, bank_name = ?, branch_code = ?, branch_name = ?,
              account_type = ?, account_number_encrypted = ?, account_last4 = ?,
              account_holder_name = ?, account_fingerprint = ?, version = version + 1,
              last_idempotency_key = ?, last_request_fingerprint = ?, updated_at = ?
        WHERE affiliate_id = ? AND organization_id = ? AND line_account_id = ? AND version = ? AND NOT EXISTS(SELECT 1 FROM affiliates WHERE id=affiliate_bank_profiles.affiliate_id AND substr(code,1,18)='deleted-affiliate:')`,
    ).bind(
      input.bankCode, input.bankName, input.branchCode, input.branchName,
      input.accountType, input.encryptedAccountNumber, input.accountLast4,
      input.accountHolderName, input.accountFingerprint, input.idempotencyKey,
      input.requestFingerprint, now, input.affiliateId, input.tenantId,
      input.lineAccountId, input.expectedVersion,
    ).run();
    if (Number(changed.meta.changes ?? 0) !== 1) return { kind: 'changed' };
  }
  const profile = await getAffiliateBankProfile(db, input);
  if (!profile) throw new Error('affiliate bank profile was not saved');
  return { kind: existing ? 'updated' : 'created', profile };
}
