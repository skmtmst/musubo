import type { AffiliateBankAccountType } from './affiliate-bank-profile.js';
import { hasConversionApprovalRevision } from './conversion-approval-revision.js';
import { conversionLineSql, isReturnLineSql, planSettlementCarries, returnedDeductionMonths, settlementCarries, SETTLEMENT_CARRIES_SQL, type SettlementCarry } from './affiliate-settlement-carry.js';
import {
  isDeletedOwnerSql, payoutOwnerPossiblyReceivedSql, batchCsvPayeeCountSql, batchCsvAmountSql, batchAmountsAgreeSql, batchPayeeCountSql, excludedDeletedAmountSql, excludedDeletedPayeeCountSql, isDeletedAffiliateCode, needsTransfer, SETTLEMENT_AMOUNTS_UNCHANGED_SQL, settlementAmountsAgree, settlementAmountsUnchangedBinds, TRANSFER_ACCOUNT_COLUMNS, transferLines,
} from './affiliate-transfer.js';
import { settlementSurvived, settlementWriteStatements, UNSYNCED_REWARDS_SQL, unsettledConversionBinds, unsettledConversionsSql } from './affiliate-settlements.js';

export {
  getAffiliateBankProfile,
  saveAffiliateBankProfile,
  type AffiliateBankAccountType,
  type AffiliateBankProfile,
  type SaveAffiliateBankProfileResult,
} from './affiliate-bank-profile.js';

export type EligibleRewardRow = {
  conversion_event_id: string;
  affiliate_id: string;
  affiliate_name: string;
  affiliate_code: string;
  offer_id: string | null;
  approved_at: string;
  reward_amount: number;
  bank_profile_version: number | null;
  calculation_id: string;
  close_key: string;
};

export interface AffiliateSettlementPreviewRow {
  affiliateId: string;
  affiliateName: string;
  code: string;
  /** 今回払う額。grossAmount + returned - deduction。 */
  amount: number;
  /** 今回の成果の報酬額。返す分だけの人は 0。 */
  grossAmount: number;
  /** 今回差し引く取消額。無いときは 0。 */
  deduction: number;
  /** 前に差し引いた後で認め直され、今回返す額。無いときは 0。 */
  returned: number;
  conversionCount: number;
  bankProfileRegistered: boolean;
  /** 振り込む物があるか。差し引きと返す分で0円になった人は false。 */
  transferRequired: boolean;
}

/**
 * 締め対象から外れた成果。報酬が0円(以下)の行は支払えないため締めへ
 * 含めないのは仕様どおりだが、件数と対象を運用者が確認できるよう
 * プレビューへ出す。
 */
export interface AffiliateSettlementExcludedRow {
  conversionEventId: string;
  affiliateId: string;
  affiliateName: string;
  code: string;
  approvedAt: string;
  /** 丸め後の報酬額(円)。0円以下が対象。 */
  rewardAmount: number;
}

/** 除外行の明細は先頭分だけ返す。残りは件数で分かる。 */
export const EXCLUDED_ZERO_AMOUNT_PREVIEW_ROWS = 100;

export interface AffiliateAccountSettlementPreview {
  lineAccountId: string;
  periodFrom: string;
  periodTo: string;
  currency: 'JPY';
  totalAmount: number;
  conversionCount: number;
  affiliates: AffiliateSettlementPreviewRow[];
  /** 報酬0円で対象から外れた成果の件数と明細(先頭100件)。 */
  excludedZeroAmount: {
    count: number;
    rows: AffiliateSettlementExcludedRow[];
  };
  /**
   * 期間の始まりより前に承認され、まだ締められていない繰越分。
   * 月をまたいで保留が明けた成果や前月の積み残しをここで数える。
   */
  carriedOver: {
    count: number;
    amount: number;
  };
  /** 今回差し引く取消額の合計。 */
  totalDeduction: number;
  /** 前に差し引いた後で認め直され、今回返す額の合計。 */
  totalReturned: number;
  /**
   * 今回引ききれず次回へ繰り越す取消額。次回200円・取消300円なら
   * 200を引き、残り100を繰り越す(正の振込はしない)。
   */
  carriedDeduction: {
    count: number;
    amount: number;
  };
  /** 判断と台帳が食い違う成果。1件でもあれば見込みの額は当てにならず、締められない。 */
  unsyncedRewards: UnsyncedRewards;
  previewVersion: string;
}

async function sha256(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * 締め対象候補の全行。0円以下の行も含めて返すので、呼び出し側が
 * 「含める行」と「外れた行」を分けて数えられる。
 */
async function eligibleRewardRows(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; periodFrom: string; periodTo: string },
): Promise<EligibleRewardRow[]> {
  // 全体締めも承認時の版だけを使う。版が無い承認済み行は対象外にして
  // 安全に止める(現在値での再計算はしない)。版は承認時と移行で作られる。
  // 期間の始まりは条件に入れない。前の締めに間に合わなかった承認済みの成果は、繰越として今回に含める。
  const result = await db.prepare(
    `SELECT ce.id AS conversion_event_id,
            a.id AS affiliate_id,
            a.name AS affiliate_name,
            a.code AS affiliate_code,
            calc.offer_id AS offer_id,
            ce.approved_at,
            calc.amount_minor AS reward_amount,
            (SELECT bp.version FROM affiliate_bank_profiles bp
              WHERE bp.affiliate_id = a.id AND bp.organization_id = a.tenant_id
                AND bp.line_account_id = a.line_account_id) AS bank_profile_version,
            calc.id AS calculation_id,
            ${closeTargetKeySql(await hasConversionApprovalRevision(db))} AS close_key
       ${unsettledConversionsSql('account')}
      ORDER BY a.id, ce.approved_at, ce.id`,
  ).bind(...unsettledConversionBinds({ ...input, now: input.periodTo })).all<EligibleRewardRow>();
  return result.results;
}

function isPayableReward(row: EligibleRewardRow): boolean {
  return Math.round(Number(row.reward_amount)) > 0;
}

async function eligibleRewards(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; periodFrom: string; periodTo: string },
): Promise<EligibleRewardRow[]> {
  return (await eligibleRewardRows(db, input)).filter(isPayableReward);
}

/**
 * 締めの対象にする成果1件の印。画面の版と、締めを書く瞬間の条件は、どちらもこの式だけから作る。
 * 金額・承認の時刻と版・計算・保留日数のどれか1つでも違えば、別の印になる。
 */
const closeTargetKeySql = (hasRevision: boolean) =>
  `ce.id || ':' || a.id || ':' || CAST(ROUND(calc.amount_minor) AS INTEGER) || ':' || ce.approved_at || ':' || calc.id
     || ':' || ${hasRevision ? "COALESCE(ce.approval_revision, '-')" : "'-'"} || ':' || COALESCE(a.hold_days, 0)`;

/** 締める物の全部。版の計算と、書く瞬間の照合に、同じ一覧を渡す。 */
type CloseTargets = { conversions: string[]; carries: string[] };
const closeTargets = (rows: EligibleRewardRow[], carries: SettlementCarry[]): CloseTargets =>
  ({ conversions: rows.map((row) => row.close_key), carries: carries.map((carry) => carry.closeKey) });

/**
 * 画面に見せた締めの版。店・期間と、締める物の全部から作る。
 * 差し引きと返す分の割り当ては、この一覧から決まる。
 */
async function accountPreviewVersion(
  input: { tenantId: string; lineAccountId: string; periodFrom: string; periodTo: string },
  targets: CloseTargets,
): Promise<string> {
  return sha256(JSON.stringify([
    input.tenantId, input.lineAccountId, input.periodFrom, input.periodTo, targets.conversions, targets.carries,
  ]));
}

/** source の key が、渡した一覧（JSON の配列）と過不足なく同じか。件数が同じで、一覧に無い行が無ければ同じ。 */
const sameSetSql = (source: string) =>
  `(SELECT COUNT(*) = ? AND COALESCE(SUM(key NOT IN (SELECT value FROM json_each(?))), 0) = 0 FROM (${source}))`;
const sameSetBinds = (keys: string[]) => [keys.length, JSON.stringify(keys)];

/** 締めの見出しを書く条件。見せた対象と差し引き・返す分が、書く瞬間の物と全部同じ時だけ真になる。 */
const closeTargetsUnchangedSql = (hasRevision: boolean) => `${sameSetSql(
  `SELECT ${closeTargetKeySql(hasRevision)} AS key ${unsettledConversionsSql('account')} AND ROUND(calc.amount_minor) > 0`,
)} AND ${sameSetSql(`SELECT close_key AS key FROM (${SETTLEMENT_CARRIES_SQL})`)}
     AND NOT EXISTS (SELECT 1 ${UNSYNCED_REWARDS_SQL})`;
const closeTargetsUnchangedBinds = (input: { tenantId: string; lineAccountId: string; periodTo: string }, targets: CloseTargets) => [
  ...sameSetBinds(targets.conversions),
  ...unsettledConversionBinds({ lineAccountId: input.lineAccountId, tenantId: input.tenantId, now: input.periodTo }),
  ...sameSetBinds(targets.carries),
  input.tenantId, input.lineAccountId,
  input.tenantId, input.lineAccountId,
];

/**
 * 締めを止めている成果。unfixableCount は、この店の成果承認の一覧に出ず、画面から直せない件数。
 * friendNames は直せる成果の先頭の何件かだけ。友だちがこの店にいなければ、件数だけ数えて名前を伏せる。
 */
export interface UnsyncedRewards { count: number; unfixableCount: number; friendNames: string[] }
const UNSYNCED_REWARD_NAMES = 3;

async function unsyncedRewards(db: D1Database, input: { tenantId: string; lineAccountId: string }): Promise<UnsyncedRewards> {
  const rows = await db.prepare(
    `SELECT COUNT(*) OVER () AS total, SUM(fixable) OVER () AS fixable_total, fixable, friend_name FROM (
       SELECT ce.id, ce.created_at,
              COALESCE(ce.affiliate_id = credit.affiliate_id AND EXISTS (SELECT 1 FROM conversion_points cp
                WHERE cp.id = ce.conversion_point_id AND cp.line_account_id = credit.line_account_id), 0) AS fixable,
              (SELECT f.display_name FROM friends f
                WHERE f.id = ce.friend_id AND f.line_account_id = credit.line_account_id) AS friend_name
         ${UNSYNCED_REWARDS_SQL})
      ORDER BY fixable DESC, friend_name IS NULL, created_at DESC, id LIMIT ?`,
  ).bind(input.tenantId, input.lineAccountId, UNSYNCED_REWARD_NAMES)
    .all<{ total: number; fixable_total: number; fixable: number; friend_name: string | null }>();
  const count = Number(rows.results[0]?.total ?? 0);
  return {
    count,
    unfixableCount: count - Number(rows.results[0]?.fixable_total ?? 0),
    friendNames: rows.results.flatMap((row) => row.fixable && row.friend_name ? [row.friend_name] : []),
  };
}

const grossOf = (rows: EligibleRewardRow[]): Map<string, number> => {
  const gross = new Map<string, number>();
  for (const row of rows) gross.set(row.affiliate_id, (gross.get(row.affiliate_id) ?? 0) + Math.round(Number(row.reward_amount)));
  return gross;
};

export async function previewAffiliateAccountSettlement(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; periodFrom: string; periodTo: string },
): Promise<AffiliateAccountSettlementPreview> {
  const candidates = await eligibleRewardRows(db, input);
  const rows = candidates.filter(isPayableReward);
  // 0円以下で外れた行は黙って捨てない。件数と対象を締めプレビューへ
  // 出し、運用者が「外れる成果」を確かめてから締められるようにする。
  const excluded = candidates
    .filter((row) => !isPayableReward(row))
    .map((row) => ({
      conversionEventId: row.conversion_event_id,
      affiliateId: row.affiliate_id,
      affiliateName: row.affiliate_name,
      code: row.affiliate_code,
      approvedAt: row.approved_at,
      rewardAmount: Math.round(Number(row.reward_amount)),
    }));
  const grossByAffiliate = grossOf(rows);
  // 締めた後の取り消しは差し引き、差し引いた後で認め直された分は返す。
  // 返す分だけの人も、振込先の登録と一緒に見込みへ並べる。
  const carries = await settlementCarries(db, input);
  const plan = planSettlementCarries(grossByAffiliate, carries);
  const grouped = new Map<string, AffiliateSettlementPreviewRow>();
  const include = (person: Pick<AffiliateSettlementPreviewRow, 'affiliateId' | 'affiliateName' | 'code' | 'bankProfileRegistered'>) => {
    const current = grouped.get(person.affiliateId);
    if (current) return current;
    const grossAmount = grossByAffiliate.get(person.affiliateId) ?? 0;
    const { deduction, returned } = plan.perAffiliate.get(person.affiliateId) ?? { deduction: 0, returned: 0 };
    const amount = grossAmount + returned - deduction;
    const created = { ...person, amount, grossAmount, deduction, returned, conversionCount: 0, transferRequired: needsTransfer(amount) };
    grouped.set(person.affiliateId, created);
    return created;
  };
  for (const row of rows) {
    include({
      affiliateId: row.affiliate_id, affiliateName: row.affiliate_name, code: row.affiliate_code,
      bankProfileRegistered: row.bank_profile_version !== null,
    }).conversionCount += 1;
  }
  for (const carry of carries) {
    if (carry.left < 0) {
      include({
        affiliateId: carry.affiliateId, affiliateName: carry.affiliateName, code: carry.affiliateCode,
        bankProfileRegistered: carry.bankProfileRegistered,
      });
    }
  }
  // 期間の始まりより前の承認分は「繰越」として別に数える。
  // 時刻は julianday 相当の瞬時比較(new Date の時刻値)で揃える。
  const periodFromMs = new Date(input.periodFrom).getTime();
  const carried = rows.filter((row) => new Date(row.approved_at).getTime() < periodFromMs);
  return {
    lineAccountId: input.lineAccountId,
    periodFrom: input.periodFrom,
    periodTo: input.periodTo,
    currency: 'JPY',
    totalAmount: Array.from(grouped.values()).reduce((sum, item) => sum + item.amount, 0),
    conversionCount: rows.length,
    affiliates: Array.from(grouped.values()),
    excludedZeroAmount: {
      count: excluded.length,
      rows: excluded.slice(0, EXCLUDED_ZERO_AMOUNT_PREVIEW_ROWS),
    },
    carriedOver: {
      count: carried.length,
      amount: carried.reduce((sum, row) => sum + Math.round(Number(row.reward_amount)), 0),
    },
    totalDeduction: plan.totalDeduction,
    totalReturned: plan.totalReturned,
    carriedDeduction: plan.carried,
    unsyncedRewards: await unsyncedRewards(db, input),
    previewVersion: await accountPreviewVersion(input, closeTargets(rows, carries)),
  };
}

/** D1が実行の前に断ったと言い切れる文。ほかの失敗は、書けたかもしれないので含めない。 */
const REFUSED_BEFORE_RUN = /SQLITE_TOOBIG|string or blob too big|too many SQL variables|statement too long/i;

export type CloseAffiliateAccountSettlementResult =
  | { kind: 'created' | 'duplicate'; settlementId: string; totalAmount: number; conversionCount: number; version: number; closedAt: string }
  | { kind: 'empty' | 'changed' | 'idempotency_conflict' | 'too_many' }
  /** 2回目の返しが要る人がいて、店の締めごと書けない。amount はその額の合計。 */
  | { kind: 'debit_left'; affiliateCount: number; amount: number }
  | ({ kind: 'unsynced_rewards' } & UnsyncedRewards);

/** 同じキーで済んだ締め。件数は、差し引きと返す行を除いた成果の数。 */
async function findClosedByKey(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; idempotencyKey: string; requestFingerprint: string },
): Promise<CloseAffiliateAccountSettlementResult | null> {
  const row = await db.prepare(
    `SELECT id, total_amount_minor, version, closed_at, request_fingerprint,
            (SELECT COUNT(*) FROM affiliate_settlement_lines sl WHERE sl.settlement_id = s.id AND ${conversionLineSql('sl')}) AS line_count
       FROM affiliate_settlements s
      WHERE organization_id = ? AND line_account_id = ? AND idempotency_key = ?`,
  ).bind(input.tenantId, input.lineAccountId, input.idempotencyKey).first<{
    id: string; total_amount_minor: number; version: number; closed_at: string;
    request_fingerprint: string; line_count: number;
  }>();
  if (!row) return null;
  if (row.request_fingerprint !== input.requestFingerprint) return { kind: 'idempotency_conflict' };
  return {
    kind: 'duplicate', settlementId: row.id,
    totalAmount: Number(row.total_amount_minor), conversionCount: Number(row.line_count),
    version: Number(row.version), closedAt: row.closed_at,
  };
}

export async function closeAffiliateAccountSettlement(
  db: D1Database,
  input: {
    tenantId: string;
    lineAccountId: string;
    periodFrom: string;
    periodTo: string;
    actorId: string;
    expectedPreviewVersion: string;
    idempotencyKey: string;
    requestFingerprint: string;
    now?: string;
  },
): Promise<CloseAffiliateAccountSettlementResult> {
  // 行集合は1回だけ取得し、版照合と明細書込みの両方に使う。
  // 照合後に取り直すと、その隙に承認・締めが変わってheaderと明細がずれる。
  const rows = await eligibleRewards(db, input);
  const carries = await settlementCarries(db, input);
  const unsynced = await unsyncedRewards(db, input);
  // 対象より後に読む。対象を読む前に済んだ同じ操作の締めは、必ずここで見つかる。
  const existing = await findClosedByKey(db, input);
  if (existing) return existing;
  if (unsynced.count > 0) return { kind: 'unsynced_rewards', ...unsynced };
  if (rows.length === 0 && carries.every((carry) => carry.left > 0)) return { kind: 'empty' };
  // プレビューと同じ差し引き計画を作り、版で照合する。
  // 報酬だけでなく未適用の取消も版に入るため、プレビュー後に来た
  // 取消は changed で止まる(黙って別額では締めない)。
  const grossByAffiliate = grossOf(rows);
  const plan = planSettlementCarries(grossByAffiliate, carries);
  const targets = closeTargets(rows, carries);
  if (await accountPreviewVersion(input, targets) !== input.expectedPreviewVersion) {
    return { kind: 'changed' };
  }
  // 承認の口が2回目の返しを断るので、普段は起きない。残っていれば、黙って払い足りないまま締めない。
  const left = carries.filter((carry) => carry.left < 0 && carry.returnedBefore);
  if (left.length > 0) {
    return {
      kind: 'debit_left',
      affiliateCount: new Set(left.map((carry) => carry.affiliateId)).size,
      amount: left.reduce((sum, carry) => sum - carry.left, 0),
    };
  }
  const totalAmount = Array.from(grossByAffiliate.values()).reduce((sum, gross) => sum + gross, 0)
    + plan.totalReturned - plan.totalDeduction;
  const now = input.now ?? new Date().toISOString();
  const settlementId = crypto.randomUUID();
  const statements: D1PreparedStatement[] = [db.prepare(
    `INSERT INTO affiliate_settlements
       (id, organization_id, line_account_id, affiliate_id, period_from, period_to,
        timezone, currency, total_amount_minor, state, closed_by, version,
        idempotency_key, closed_at, created_at, request_fingerprint)
     SELECT ?, ?, ?, NULL, ?, ?, 'Asia/Tokyo', 'JPY', ?, 'closed', ?, 1, ?, ?, ?, ?
      WHERE ${closeTargetsUnchangedSql(await hasConversionApprovalRevision(db))}`,
  ).bind(
    settlementId, input.tenantId, input.lineAccountId, input.periodFrom, input.periodTo,
    totalAmount, input.actorId, input.idempotencyKey, now, now, input.requestFingerprint,
    ...closeTargetsUnchangedBinds(input, targets),
  )];
  // 版は承認時と移行で作り済みのため、ここでは紐付けるだけ(作らない)。
  // 見出しが書けなければ明細も差し引きも書かない。個別締めと同じ書込み時fenceも通す。
  statements.push(...settlementWriteStatements(db, {
    tenantId: input.tenantId,
    lineAccountId: input.lineAccountId,
    settlementId,
    now,
    asOf: input.periodTo,
    targets: rows.map((row) => ({
      conversionEventId: row.conversion_event_id,
      affiliateId: row.affiliate_id,
      calculationId: row.calculation_id,
      amount: Math.round(Number(row.reward_amount)),
      approvedAt: row.approved_at,
    })),
    // 差し引きと返す行。1行でも書けなければ、締めごと巻き戻る。
    carryLines: plan.lines,
  }));
  try {
    await db.batch(statements);
  } catch (error) {
    // 値の大きさ・値の数・文の長さの上限は、実行の前に断られる。この呼び出しでは1行も書かれていない。
    // その間に同じ操作の先の送信が締めていれば、そちらを返す。
    if (REFUSED_BEFORE_RUN.test(error instanceof Error ? error.message : String(error))) return await findClosedByKey(db, input) ?? { kind: 'too_many' };
    // 並行する締めが先に書いた場合は読み直して回収する。同一操作は冪等な
    // duplicateへ、別内容だけ409相当へ。勝者が無い制約違反は投げ直す。
    if (!/UNIQUE|constraint|busy|locked/i.test(error instanceof Error ? error.message : String(error))) throw error;
    const winner = await findClosedByKey(db, input);
    if (winner) return winner;
    return { kind: 'changed' };
  }
  // fenceが1件でも落ちていれば、この締めは同じトランザクションで巻き戻り
  // headerごと消えている。金額を保証できないので確定にはしない。
  // 同じ操作の締めが先に書けていれば、そちらを返す。
  if (!await settlementSurvived(db, settlementId)) return await findClosedByKey(db, input) ?? { kind: 'changed' };
  return {
    kind: 'created', settlementId, totalAmount,
    conversionCount: rows.length, version: 1, closedAt: now,
  };
}

type PayoutBatchRow = {
  id: string; organization_id: string; line_account_id: string; settlement_id: string;
  total_amount_minor: number; currency: string; line_count: number; state: string;
  bank_format: string | null; file_checksum: string | null; version: number;
  idempotency_key: string | null; request_fingerprint: string | null;
  export_object_key: string | null; export_expires_at: string | null;
  exported_at: string | null;
  download_token_hash: string | null; export_idempotency_key: string | null;
  export_request_fingerprint: string | null; created_at: string; payee_count?: number;
  excluded_deleted_count?: number; excluded_deleted_amount?: number; received_deleted_count?:number; received_deleted_amount?:number; failed_deleted_amount?:number; csv_payee_count?:number; csv_amount?:number;
};

export interface AffiliatePayoutBatch {
  id: string; lineAccountId: string; settlementId: string; totalAmount: number;
  currency: string; lineCount: number; state: string; bankFormat: string | null;
  fileChecksum: string | null; version: number; downloadExpiresAt: string | null;
  createdAt: string;
  csvPayeeCount?:number; csvAmount?:number;
  /** 銀行用CSVに出る人の数。数えていない返事では付けない。 */
  payeeCount?: number;
  /** 口座情報を消去済みのため銀行用CSVの除外対象となる削除済みの紹介者の件数（該当者がいる時だけ付ける）。 */
  excludedDeletedCount?: number;
  /** 口座情報を消去済みのため銀行用CSVの除外対象となる削除済みの紹介者の合計額（該当者がいる時だけ付ける）。 */
  excludedDeletedAmount?: number;
  receivedDeletedCount?: number; receivedDeletedAmount?: number;
  failedDeletedAmount?: number;
}

function excludedDeletedFields(row: { excluded_deleted_count?: number | null; excluded_deleted_amount?: number | null }) {
  const count = Number(row.excluded_deleted_count ?? 0);
  if (count <= 0) return {};
  return {
    excludedDeletedCount: count,
    excludedDeletedAmount: Number(row.excluded_deleted_amount ?? 0),
  };
}

function payoutBatch(row: PayoutBatchRow): AffiliatePayoutBatch {
  return {
    id: row.id, lineAccountId: row.line_account_id, settlementId: row.settlement_id,
    totalAmount: Number(row.total_amount_minor), currency: row.currency,
    lineCount: Number(row.line_count), state: row.state, bankFormat: row.bank_format,
    fileChecksum: row.file_checksum, version: Number(row.version),
    downloadExpiresAt: row.export_expires_at, createdAt: row.created_at,
    ...(row.payee_count == null ? {} : { payeeCount: Number(row.payee_count) }),
    ...excludedDeletedFields(row),
    csvPayeeCount:Number(row.csv_payee_count ?? row.payee_count ?? row.line_count),
    csvAmount:Number(row.csv_amount ?? row.total_amount_minor),
    receivedDeletedCount:Number(row.received_deleted_count ?? 0),
    receivedDeletedAmount:Number(row.received_deleted_amount ?? 0),
    failedDeletedAmount:Number(row.failed_deleted_amount ?? 0),
  };
}

export type CreateAffiliatePayoutBatchResult =
  | { kind: 'created'; batch: AffiliatePayoutBatch }
  | { kind: 'duplicate'; batch: AffiliatePayoutBatch }
  | { kind: 'already_exists'; batch: AffiliatePayoutBatch }
  | { kind: 'not_found' }
  | { kind: 'changed' }
  /** 銀行用CSVへ振り込む相手がいない（全員が0円、または削除済みの紹介者のみ）。 */
  | { kind: 'nothing_to_transfer'; excludedDeletedCount?: number; excludedDeletedAmount?: number }
  /** 締めの合計・行の合計・人ごとの振込額のどれかが違うか、CSVに出る行が1人1行のプラスの額にならない。 */
  | { kind: 'amount_mismatch' }
  | { kind: 'bank_missing'; missingAffiliateIds: string[] }
  | { kind: 'idempotency_conflict' };

// 同じ締めに古い準備が2つある時に選ぶ1つ。未書き出しの方を出すと、書き出しで断られて先へ進めない。
const payoutBatchPriority = `ORDER BY CASE WHEN state IN ('exported','imported') OR exported_at IS NOT NULL THEN 0 ELSE 1 END,
               created_at, id`;
/** 書いた行が合わない時に、作成のまとまりを丸ごと取り消すための、わざと断られる更新の返事。 */
const PAYOUT_BATCH_REFUSED = /NOT NULL constraint failed: affiliate_payout_batches\.line_count/;
const PAYOUT_BATCH_EXCLUDED_COLS = `${batchCsvPayeeCountSql('b.id')} AS csv_payee_count, ${batchCsvAmountSql('b.id')} AS csv_amount, (SELECT COALESCE(SUM(bl.amount_minor),0) FROM affiliate_payout_batch_lines bl WHERE bl.batch_id=b.id AND ${isDeletedOwnerSql("COALESCE(bl.affiliate_id,bl.affiliate_id_history)")} AND ${payoutOwnerPossiblyReceivedSql("b","COALESCE(bl.affiliate_id,bl.affiliate_id_history)")} AND (NOT EXISTS(SELECT 1 FROM affiliate_payout_results r WHERE r.batch_id=b.id AND COALESCE(r.affiliate_id,r.affiliate_id_history)=COALESCE(bl.affiliate_id,bl.affiliate_id_history) AND r.result IN ('failed','returned')) OR EXISTS(SELECT 1 FROM affiliate_payout_results r WHERE r.batch_id=b.id AND COALESCE(r.affiliate_id,r.affiliate_id_history)=COALESCE(bl.affiliate_id,bl.affiliate_id_history) AND r.result='paid')) AND NOT EXISTS(SELECT 1 FROM affiliate_payout_results r WHERE r.batch_id=b.id AND COALESCE(r.affiliate_id,r.affiliate_id_history)=COALESCE(bl.affiliate_id,bl.affiliate_id_history) AND r.result='paid' GROUP BY r.affiliate_id HAVING SUM(r.paid_amount_minor)>=(SELECT SUM(person.amount_minor) FROM affiliate_payout_batch_lines person WHERE person.batch_id=b.id AND COALESCE(person.affiliate_id,person.affiliate_id_history)=COALESCE(bl.affiliate_id,bl.affiliate_id_history)))) AS received_deleted_amount, (SELECT COUNT(DISTINCT COALESCE(bl.affiliate_id,bl.affiliate_id_history)) FROM affiliate_payout_batch_lines bl WHERE bl.batch_id=b.id AND ${isDeletedOwnerSql("COALESCE(bl.affiliate_id,bl.affiliate_id_history)")} AND ${payoutOwnerPossiblyReceivedSql("b","COALESCE(bl.affiliate_id,bl.affiliate_id_history)")} AND (NOT EXISTS(SELECT 1 FROM affiliate_payout_results r WHERE r.batch_id=b.id AND COALESCE(r.affiliate_id,r.affiliate_id_history)=COALESCE(bl.affiliate_id,bl.affiliate_id_history) AND r.result IN ('failed','returned')) OR EXISTS(SELECT 1 FROM affiliate_payout_results r WHERE r.batch_id=b.id AND COALESCE(r.affiliate_id,r.affiliate_id_history)=COALESCE(bl.affiliate_id,bl.affiliate_id_history) AND r.result='paid')) AND NOT EXISTS(SELECT 1 FROM affiliate_payout_results r WHERE r.batch_id=b.id AND COALESCE(r.affiliate_id,r.affiliate_id_history)=COALESCE(bl.affiliate_id,bl.affiliate_id_history) AND r.result='paid' GROUP BY r.affiliate_id HAVING SUM(r.paid_amount_minor)>=(SELECT SUM(person.amount_minor) FROM affiliate_payout_batch_lines person WHERE person.batch_id=b.id AND COALESCE(person.affiliate_id,person.affiliate_id_history)=COALESCE(bl.affiliate_id,bl.affiliate_id_history)))) AS received_deleted_count, (SELECT COALESCE(SUM(bl.amount_minor),0) FROM affiliate_payout_batch_lines bl WHERE bl.batch_id=b.id AND ${isDeletedOwnerSql("COALESCE(bl.affiliate_id,bl.affiliate_id_history)")} AND ${payoutOwnerPossiblyReceivedSql("b","COALESCE(bl.affiliate_id,bl.affiliate_id_history)")} AND EXISTS(SELECT 1 FROM affiliate_payout_results r WHERE r.batch_id=b.id AND COALESCE(r.affiliate_id,r.affiliate_id_history)=COALESCE(bl.affiliate_id,bl.affiliate_id_history) AND r.result IN ('failed','returned')) AND NOT EXISTS(SELECT 1 FROM affiliate_payout_results r WHERE r.batch_id=b.id AND COALESCE(r.affiliate_id,r.affiliate_id_history)=COALESCE(bl.affiliate_id,bl.affiliate_id_history) AND r.result='paid')) AS failed_deleted_amount, ${excludedDeletedPayeeCountSql('b.settlement_id')} AS excluded_deleted_count, ${excludedDeletedAmountSql('b.settlement_id')} AS excluded_deleted_amount`;
const PAYOUT_BATCH_SQL = `SELECT b.*, ${batchPayeeCountSql('b')} AS payee_count, ${PAYOUT_BATCH_EXCLUDED_COLS} FROM affiliate_payout_batches b`;

export async function createAffiliatePayoutBatch(
  db: D1Database,
  input: {
    tenantId: string; lineAccountId: string; settlementId: string; expectedVersion: number;
    bankFormat: 'zengin_csv'; actorId: string; idempotencyKey: string;
    requestFingerprint: string; now?: string;
  },
): Promise<CreateAffiliatePayoutBatchResult> {
  const readReplay = () => db.prepare(
    `${PAYOUT_BATCH_SQL}
      WHERE organization_id = ? AND line_account_id = ? AND idempotency_key = ?`,
  ).bind(input.tenantId, input.lineAccountId, input.idempotencyKey).first<PayoutBatchRow>();
  const replayResult = (row: PayoutBatchRow): CreateAffiliatePayoutBatchResult =>
    row.request_fingerprint === input.requestFingerprint
      ? { kind: 'duplicate', batch: payoutBatch(row) }
      : { kind: 'idempotency_conflict' };
  const readExisting = () => db.prepare(
    `${PAYOUT_BATCH_SQL}
      WHERE organization_id = ? AND line_account_id = ? AND settlement_id = ?
      ${payoutBatchPriority} LIMIT 1`,
  ).bind(input.tenantId, input.lineAccountId, input.settlementId).first<PayoutBatchRow>();
  const replay = await readReplay();
  if (replay) return replayResult(replay);
  const existing = await readExisting();
  if (existing) return { kind: 'already_exists', batch: payoutBatch(existing) };
  const settlement = await db.prepare(
    `SELECT id, version, state, total_amount_minor FROM affiliate_settlements
      WHERE id = ? AND organization_id = ? AND line_account_id = ?`,
  ).bind(input.settlementId, input.tenantId, input.lineAccountId).first<{
    id: string; version: number; state: string; total_amount_minor: number;
  }>();
  if (!settlement) return { kind: 'not_found' };
  if (Number(settlement.version) !== input.expectedVersion || settlement.state !== 'closed') {
    return { kind: 'changed' };
  }
  const lines = await db.prepare(
    `SELECT sl.id AS settlement_line_id, COALESCE(sl.affiliate_id, sl.affiliate_id_history) AS affiliate_id, sl.amount_minor,
            a.code AS affiliate_code,
            bp.bank_code, bp.bank_name, bp.branch_code, bp.branch_name, bp.account_type,
            bp.account_number_encrypted, bp.account_last4, bp.account_holder_name
       FROM affiliate_settlement_lines sl
       LEFT JOIN affiliates a
         ON a.id = COALESCE(sl.affiliate_id, sl.affiliate_id_history)
       LEFT JOIN affiliate_bank_profiles bp
         ON bp.affiliate_id = sl.affiliate_id AND bp.organization_id = ? AND bp.line_account_id = ?
      WHERE sl.settlement_id = ? AND sl.status = 'included'
      ORDER BY sl.affiliate_id, sl.id`,
  ).bind(input.tenantId, input.lineAccountId, input.settlementId).all<{
    settlement_line_id: string; affiliate_id: string; amount_minor: number; affiliate_code: string | null;
    bank_code: string | null; bank_name: string | null; branch_code: string | null;
    branch_name: string | null; account_type: AffiliateBankAccountType | null;
    account_number_encrypted: string | null; account_last4: string | null;
    account_holder_name: string | null;
  }>();
  const liveLines = lines.results.filter((line) => line.affiliate_code != null && !(line.affiliate_code == null || isDeletedAffiliateCode(line.affiliate_code)));
  const deletedLines = lines.results.filter((line) => (line.affiliate_code == null || isDeletedAffiliateCode(line.affiliate_code)));
  const transfers = transferLines(liveLines);
  const excluded = transferLines(deletedLines);
  if (!settlementAmountsAgree(Number(settlement.total_amount_minor), lines.results, transfers.totalAmount + excluded.totalAmount)) {
    return { kind: 'amount_mismatch' };
  }
  if (transfers.payeeCount === 0) {
    return excluded.payeeCount > 0
      ? { kind: 'nothing_to_transfer', excludedDeletedCount: excluded.payeeCount, excludedDeletedAmount: excluded.totalAmount }
      : { kind: 'nothing_to_transfer' };
  }
  const missing = Array.from(new Set(transfers.lines
    .filter((line) => !line.account_number_encrypted)
    .map((line) => line.affiliate_id)));
  if (missing.length > 0) return { kind: 'bank_missing', missingAffiliateIds: missing };
  const id = crypto.randomUUID();
  const now = input.now ?? new Date().toISOString();
  const statements: D1PreparedStatement[] = [db.prepare(
    `INSERT INTO affiliate_payout_batches
       (id, organization_id, line_account_id, settlement_id, total_amount_minor,
        currency, line_count, state, bank_format, created_by, created_at,
        version, idempotency_key, request_fingerprint)
     SELECT ?, s.organization_id, s.line_account_id, s.id, ?,
            'JPY', ?, 'created', ?, ?, ?, 1, ?, ?
       FROM affiliate_settlements s
      WHERE s.id = ? AND s.organization_id = ? AND s.line_account_id = ?
        AND s.version = ? AND s.state = 'closed'
        AND ${SETTLEMENT_AMOUNTS_UNCHANGED_SQL}
        AND NOT EXISTS (
          SELECT 1 FROM affiliate_payout_batches existing
           WHERE existing.organization_id = s.organization_id AND existing.line_account_id = s.line_account_id
             AND existing.settlement_id = s.id)
        AND NOT EXISTS (
          SELECT 1 FROM affiliate_payout_batches replay
           WHERE replay.organization_id = s.organization_id AND replay.line_account_id = s.line_account_id
             AND replay.idempotency_key = ?)`,
  ).bind(
    id, transfers.totalAmount, transfers.payeeCount, input.bankFormat, input.actorId, now,
    input.idempotencyKey, input.requestFingerprint, input.settlementId,
    input.tenantId, input.lineAccountId, input.expectedVersion,
    ...settlementAmountsUnchangedBinds(transfers, excluded), input.idempotencyKey,
  )];
  for (const line of transfers.lines) {
    statements.push(db.prepare(
      `INSERT INTO affiliate_payout_batch_lines
         (id, batch_id, settlement_line_id, affiliate_id, amount_minor, bank_code,
          bank_name, branch_code, branch_name, account_type, account_number_encrypted,
          account_last4, account_holder_name, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM affiliate_payout_batches WHERE id = ?)`,
    ).bind(
      crypto.randomUUID(), id, line.settlement_line_id, line.affiliate_id,
      Number(line.amount_minor), line.bank_code!, line.bank_name!, line.branch_code!,
      line.branch_name!, line.account_type!, line.account_number_encrypted!,
      line.account_last4!, line.account_holder_name!, now, id,
    ));
  }
  // 実際に書いた行を、書き出す時と同じ式で確かめる。合わなければこの更新が断られ、見出しも行も残らない。
  statements.push(db.prepare(
    `UPDATE affiliate_payout_batches AS target SET line_count = NULL WHERE id = ? AND ${batchAmountsAgreeSql('target')} IS NOT 1`,
  ).bind(id));
  let inserted: D1Result;
  try {
    [inserted] = await db.batch(statements);
  } catch (error) {
    if (PAYOUT_BATCH_REFUSED.test(error instanceof Error ? error.message : String(error))) return { kind: 'amount_mismatch' };
    throw error;
  }
  // 先に作った人がいるか、確かめた後に締めの版か額が変わった。1行も書いていない。
  if (Number(inserted.meta.changes ?? 0) !== 1) {
    const winnerByKey = await readReplay();
    if (winnerByKey) return replayResult(winnerByKey);
    const winner = await readExisting();
    return winner ? { kind: 'already_exists', batch: payoutBatch(winner) } : { kind: 'changed' };
  }
  const row = await db.prepare(`${PAYOUT_BATCH_SQL} WHERE id = ?`).bind(id).first<PayoutBatchRow>();
  if (!row) throw new Error('affiliate payout batch was not created');
  return { kind: 'created', batch: payoutBatch(row) };
}

// 支払結果の取込済みも、既に銀行用データを書き出した締めとして扱う。
const exportedPayoutCondition = "(other.state IN ('exported','imported') OR other.exported_at IS NOT NULL)";

async function otherExportedPayoutBatch(db: D1Database, batch: PayoutBatchRow): Promise<AffiliatePayoutBatch | null> {
  const other = await db.prepare(
    `SELECT other.*, ${batchPayeeCountSql('other')} AS payee_count,
            ${excludedDeletedPayeeCountSql('other.settlement_id')} AS excluded_deleted_count,
            ${excludedDeletedAmountSql('other.settlement_id')} AS excluded_deleted_amount
       FROM affiliate_payout_batches other
      WHERE other.organization_id = ? AND other.line_account_id = ? AND other.settlement_id = ?
        AND other.id <> ? AND ${exportedPayoutCondition}
      ORDER BY other.exported_at, other.id LIMIT 1`,
  ).bind(batch.organization_id, batch.line_account_id, batch.settlement_id, batch.id).first<PayoutBatchRow>();
  return other ? payoutBatch(other) : null;
}

export async function getAffiliatePayoutBatchExport(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; batchId: string },
): Promise<{ batch: PayoutBatchRow; amountsAgree: boolean; otherExportedBatch: AffiliatePayoutBatch | null; lines: Array<{
  affiliateId: string; amount: number; bankCode: string; bankName: string;
  branchCode: string; branchName: string; accountType: AffiliateBankAccountType;
  encryptedAccountNumber: string; accountLast4: string; accountHolderName: string;
}> } | null> {
  const batch = await db.prepare(
    `SELECT b.*, ${batchAmountsAgreeSql('b')} AS amounts_agree FROM affiliate_payout_batches b
      WHERE id = ? AND organization_id = ? AND line_account_id = ?`,
  ).bind(input.batchId, input.tenantId, input.lineAccountId).first<PayoutBatchRow & { amounts_agree: number | null }>();
  if (!batch) return null;
  const result = await db.prepare(
    `SELECT COALESCE(affiliate_id, affiliate_id_history) AS affiliate_id, SUM(amount_minor) AS amount_minor, ${TRANSFER_ACCOUNT_COLUMNS}
       FROM affiliate_payout_batch_lines WHERE batch_id = ?
        AND NOT ${isDeletedOwnerSql('COALESCE(affiliate_id,affiliate_id_history)')}
      GROUP BY COALESCE(affiliate_id, affiliate_id_history), ${TRANSFER_ACCOUNT_COLUMNS}
      ORDER BY affiliate_id`,
  ).bind(input.batchId).all<{
    affiliate_id: string; amount_minor: number; bank_code: string; bank_name: string;
    branch_code: string; branch_name: string; account_type: AffiliateBankAccountType;
    account_number_encrypted: string; account_last4: string; account_holder_name: string;
  }>();
  return {
    batch, amountsAgree: batch.amounts_agree === 1, otherExportedBatch: await otherExportedPayoutBatch(db, batch),
    lines: transferLines(result.results).lines.map((row) => ({
      affiliateId: row.affiliate_id, amount: Number(row.amount_minor), bankCode: row.bank_code,
      bankName: row.bank_name, branchCode: row.branch_code, branchName: row.branch_name,
      accountType: row.account_type, encryptedAccountNumber: row.account_number_encrypted,
      accountLast4: row.account_last4, accountHolderName: row.account_holder_name,
    })),
  };
}

export type MarkAffiliatePayoutExportedResult =
  | { kind: 'exported'; batch: AffiliatePayoutBatch; objectKey: string }
  | { kind: 'duplicate'; batch: AffiliatePayoutBatch; objectKey: string }
  | { kind: 'settlement_already_exported'; batch: AffiliatePayoutBatch }
  | { kind: 'changed' }
  | { kind: 'idempotency_conflict' };

export async function markAffiliatePayoutExported(
  db: D1Database,
  input: {
    tenantId: string; lineAccountId: string; batchId: string; expectedVersion: number;
    idempotencyKey: string; requestFingerprint: string; objectKey: string;
    checksum: string; expiresAt: string; downloadTokenHash: string; now?: string;
    observedVersion?:number; replaceMissing?:boolean; allowRepeat?:boolean;
  },
): Promise<MarkAffiliatePayoutExportedResult> {
  const current = await db.prepare(
    `SELECT * FROM affiliate_payout_batches
      WHERE id = ? AND organization_id = ? AND line_account_id = ?`,
  ).bind(input.batchId, input.tenantId, input.lineAccountId).first<PayoutBatchRow>();
  if (!current) return { kind: 'changed' };
  const sameRequest=current.export_idempotency_key===input.idempotencyKey;
  if(sameRequest && current.export_request_fingerprint!==input.requestFingerprint)return {kind:'idempotency_conflict'};
  const observed=input.observedVersion ?? (sameRequest ? Number(current.version) : input.expectedVersion);
  if(Number(current.version)!==observed)return {kind:'changed'};
  if(current.state!=='created' && !sameRequest && !input.replaceMissing && !input.allowRepeat)return {kind:'changed'};
  if(current.state==='created' && observed!==input.expectedVersion)return {kind:'changed'};
  const now = input.now ?? new Date().toISOString();
  const excludedOwners = await db.prepare(`SELECT DISTINCT COALESCE(bl.affiliate_id,bl.affiliate_id_history) AS id FROM affiliate_payout_batch_lines bl JOIN affiliate_payout_batches b ON b.id=bl.batch_id WHERE b.id=? AND ${isDeletedOwnerSql('COALESCE(bl.affiliate_id,bl.affiliate_id_history)')} AND NOT ${payoutOwnerPossiblyReceivedSql('b','COALESCE(bl.affiliate_id,bl.affiliate_id_history)')}`).bind(input.batchId).all<{id:string}>();
  const updates = await db.batch([db.prepare(
    `UPDATE affiliate_payout_batches AS target
        SET state = CASE WHEN state='created' THEN 'exported' ELSE state END, file_checksum = ?, export_object_key = ?,
            export_expires_at = ?, download_token_hash = ?, exported_at = COALESCE(exported_at, ?),
            export_idempotency_key = ?, export_request_fingerprint = ?, version = version + ${sameRequest && !input.replaceMissing ? 0 : 1}
      WHERE id = ? AND organization_id = ? AND line_account_id = ?
        AND version = ?
        AND ${batchAmountsAgreeSql('target')}
        AND (${sameRequest ? 1 : 0}=1 OR NOT EXISTS (
          SELECT 1 FROM affiliate_payout_batches other
           WHERE other.organization_id = target.organization_id AND other.line_account_id = target.line_account_id
             AND other.settlement_id = target.settlement_id AND other.id <> target.id
             AND ${exportedPayoutCondition}))`,
  ).bind(
    input.checksum, input.objectKey, input.expiresAt, input.downloadTokenHash, now,
    input.idempotencyKey, input.requestFingerprint, input.batchId, input.tenantId,
    input.lineAccountId, observed,
  ), ...(excludedOwners.results.length === 0 ? [] : [db.prepare(`INSERT INTO audit_events(id,tenant_id,line_account_id,category,action,target_kind,target_id,result,after_json,risk_level,retention_class) SELECT ?,?,?,'business','affiliate.payout.manual_settlement','export',?,'success',?,'high','security' WHERE changes()=1`).bind(crypto.randomUUID(),input.tenantId,input.lineAccountId,input.batchId,JSON.stringify(excludedOwners.results.map(row=>row.id)))]), db.prepare(`INSERT INTO audit_events(id,source_kind,source_id,tenant_id,line_account_id,category,action,target_kind,target_id,result,risk_level,retention_class) SELECT ?, 'export_request', ?, ?, ?, 'business','affiliate.payout.prepared','export',?,'success','high','security' WHERE changes()=1 AND ?='created'`).bind(crypto.randomUUID(),crypto.randomUUID(),input.tenantId,input.lineAccountId,input.batchId,current.state)]);
  const result=updates[0];
  if (Number(result.meta.changes ?? 0) !== 1) {
    const winner = await otherExportedPayoutBatch(db, current);
    return winner ? { kind: 'settlement_already_exported', batch: winner } : { kind: 'changed' };
  }
  const updated = await db.prepare(
    `SELECT b.*, ${PAYOUT_BATCH_EXCLUDED_COLS} FROM affiliate_payout_batches b WHERE b.id = ?`,
  ).bind(input.batchId).first<PayoutBatchRow>();
  if (!updated) throw new Error('affiliate payout batch disappeared');
  return { kind: sameRequest ? 'duplicate' : 'exported', batch: payoutBatch(updated), objectKey: input.objectKey };
}

export async function getAffiliatePayoutDownload(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; batchId: string; tokenHash: string; now?: string },
): Promise<{ objectKey: string; fileChecksum: string | null; lineCount: number } | null> {
  const row = await db.prepare(
    `SELECT export_object_key, file_checksum, line_count FROM affiliate_payout_batches
      WHERE id = ? AND organization_id = ? AND line_account_id = ?
        AND state IN ('exported','imported') AND download_token_hash = ? AND export_expires_at > ?`,
  ).bind(
    input.batchId, input.tenantId, input.lineAccountId, input.tokenHash,
    input.now ?? new Date().toISOString(),
  ).first<{ export_object_key: string; file_checksum: string | null; line_count: number }>();
  return row ? { objectKey: row.export_object_key, fileChecksum: row.file_checksum, lineCount: row.line_count } : null;
}

export interface AffiliateStatementSnapshot {
  settlementId: string; settlementVersion: number; affiliateId: string;
  affiliateName: string; affiliateCode: string; periodFrom: string; periodTo: string;
  totalAmount: number; currency: string; lineCount: number;
  /** 明細でも元報酬・差し引きを分けて見せる。無いときは 0。 */
  grossAmount: number;
  deductionAmount: number;
  /** 前に差し引いた後で認め直され、この確定で返した額。無いときは 0。 */
  returnedAmount: number;
  /** 返した分を、元は何月の締めで差し引いたか（YYYY-MM）。台帳の行が消えていれば空。 */
  returnedFrom: string[];
}

const STATEMENT_LINE_OWNER = 'COALESCE(sl.affiliate_id, sl.affiliate_id_history)';

/**
 * 1つの確定の中の「その人の行」と「ほかの人の行」の集計。`?` は5つとも紹介者の番号。
 * 元の報酬が消えても行は残るので、報酬の台帳ではなく締めの行そのものから数える。
 */
export const STATEMENT_LINE_TOTALS_SQL = `
  COALESCE(SUM(CASE WHEN ${STATEMENT_LINE_OWNER} = ? AND sl.status = 'included' AND ${conversionLineSql('sl')} THEN sl.amount_minor END), 0) AS gross_amount,
  COALESCE(SUM(CASE WHEN ${STATEMENT_LINE_OWNER} = ? AND sl.status = 'included' AND ${isReturnLineSql('sl')} THEN sl.amount_minor END), 0) AS returned_amount,
  COALESCE(SUM(CASE WHEN ${STATEMENT_LINE_OWNER} = ? AND sl.status = 'included' AND sl.amount_minor < 0 THEN -sl.amount_minor END), 0) AS deduction_amount,
  COUNT(CASE WHEN ${STATEMENT_LINE_OWNER} = ? AND sl.status = 'included' THEN 1 END) AS line_count,
  COUNT(CASE WHEN ${STATEMENT_LINE_OWNER} IS NOT ? THEN 1 END) AS other_line_count`;

/** 明細を作れる確定か。店の締め（closed）と、1件ずつの確定（partial）で持ち主も全行もその本人の物だけ。 */
export function isStatementIssuable(input: {
  state: string; ownerId: string | null; affiliateId: string; lineCount: number; otherLineCount: number;
}): boolean {
  if (input.lineCount === 0) return false;
  if (input.state === 'closed') return true;
  return input.state === 'partial' && input.ownerId === input.affiliateId && input.otherLineCount === 0;
}

/** 明細の元になる確定の内容。明細を作れない確定では null。 */
export async function prepareAffiliateStatement(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; settlementId: string; affiliateId: string },
): Promise<AffiliateStatementSnapshot | null> {
  const { affiliateId } = input;
  const row = await db.prepare(
    `SELECT s.id AS settlement_id, s.version, s.state, s.period_from, s.period_to, s.currency,
            COALESCE(s.affiliate_id, s.affiliate_id_history) AS owner_id,
            (SELECT a.name FROM affiliates a WHERE a.id = ? AND a.tenant_id = s.organization_id) AS affiliate_name,
            (SELECT a.code FROM affiliates a WHERE a.id = ? AND a.tenant_id = s.organization_id) AS affiliate_code,
            ${STATEMENT_LINE_TOTALS_SQL}
       FROM affiliate_settlements s
       JOIN affiliate_settlement_lines sl ON sl.settlement_id = s.id
      WHERE s.id = ? AND s.organization_id = ? AND s.line_account_id = ?
      GROUP BY s.id`,
  ).bind(
    ...Array<string>(7).fill(affiliateId),
    input.settlementId, input.tenantId, input.lineAccountId,
  ).first<{
    settlement_id: string; version: number; state: string; period_from: string; period_to: string; currency: string;
    owner_id: string | null; affiliate_name: string | null; affiliate_code: string | null;
    gross_amount: number; returned_amount: number; deduction_amount: number; line_count: number; other_line_count: number;
  }>();
  if (!row || !isStatementIssuable({
    state: row.state, ownerId: row.owner_id, affiliateId,
    lineCount: Number(row.line_count), otherLineCount: Number(row.other_line_count),
  })) return null;
  const grossAmount = Number(row.gross_amount);
  const deductionAmount = Number(row.deduction_amount);
  const returnedAmount = Number(row.returned_amount);
  return {
    settlementId: row.settlement_id, settlementVersion: Number(row.version), affiliateId,
    affiliateName: row.affiliate_name ?? '削除済みの紹介者', affiliateCode: row.affiliate_code ?? '',
    periodFrom: row.period_from, periodTo: row.period_to,
    totalAmount: grossAmount + returnedAmount - deductionAmount, currency: row.currency, lineCount: Number(row.line_count),
    grossAmount, deductionAmount, returnedAmount,
    returnedFrom: returnedAmount > 0 ? await returnedDeductionMonths(db, { settlementId: row.settlement_id, affiliateId }) : [],
  };
}

type StatementRow = {
  id: string; line_account_id: string; affiliate_id: string | null; affiliate_id_history?: string | null; settlement_id: string;
  total_amount_minor: number; status: string; version: number; pdf_object_key: string; generated_by: string;
  idempotency_key: string | null; request_fingerprint: string | null;
  snapshot_json: string; file_checksum: string | null; expires_at: string | null; created_at: string;
};

export const STATEMENT_NOTICE_PENDING_CODE = 'STATEMENT_NOTICE_PENDING';
export const STATEMENT_NOTICE_SKIPPED_CODE = 'STATEMENT_NOTICE_SKIPPED';
export const LINE_STATEMENT_RETRY_KEY_TTL_MS = 86_400_000;

export type AffiliateStatementNotificationStatus = 'sent' | 'failed' | 'unknown' | 'skipped';

/** 明細の知らせの今の状態。recorded が false の時は送信の記録が無く、知らせたかどうかを言えない。 */
export interface AffiliateStatementNoticeState {
  status: AffiliateStatementNotificationStatus;
  retryable: boolean;
  recorded: boolean;
  /** 明細と一緒に作った、まだ一度も送っていない知らせか。 */
  pending: boolean;
}

/** 発行の処理がこれより長く終わらない時は、途中で止まったと見る。 */
export const STATEMENT_PREPARING_LIMIT_MS = 10 * 60_000;

/**
 * preparing は発行の処理中、stalled はファイルが無いまま処理が止まった物、ready は保存済み。
 * preparing の間は、発行が失敗して明細が無くなることがあるので、知らせを送り直してはいけない。
 */
export type AffiliateStatementFileState = 'preparing' | 'stalled' | 'ready';

export function statementFileState(input: {
  fileChecksum: string | null; createdAt: string; noticePending: boolean; nowMs: number;
}): AffiliateStatementFileState {
  if (input.fileChecksum !== null && !input.noticePending) return 'ready';
  const createdMs = Date.parse(input.createdAt);
  if (Number.isFinite(createdMs) && input.nowMs - createdMs < STATEMENT_PREPARING_LIMIT_MS) return 'preparing';
  return input.fileChecksum === null ? 'stalled' : 'ready';
}

/**
 * 知らせを送ってから受取人が開くまでの余裕。LINE をその日のうちに見ない人もいるので、
 * 明細の期限までの残りがこれより短い時は、着いた時に開けないおそれがあるとみて送らない。
 */
export const STATEMENT_LINK_MARGIN_MS = 24 * 60 * 60_000;

/** open は開ける、ending は残りが余裕より短い、expired は期限切れ、store_unready はお店の LINE の設定が無い、unopenable はそのほかの理由で開けない。 */
export type AffiliateStatementLinkState = 'open' | 'ending' | 'expired' | 'store_unready' | 'unopenable';

export function statementLinkState(expiresAt: string | null, nowMs: number): AffiliateStatementLinkState {
  const expiresMs = expiresAt === null ? NaN : Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs)) return 'unopenable';
  if (expiresMs <= nowMs) return 'expired';
  return expiresMs - nowMs < STATEMENT_LINK_MARGIN_MS ? 'ending' : 'open';
}

export interface AffiliateStatement {
  id: string; lineAccountId: string; affiliateId: string; settlementId: string;
  totalAmount: number; status: string; version: number; expiresAt: string | null; createdAt: string;
}

export interface StoredAffiliateStatementRecord {
  statement: AffiliateStatement;
  requestFingerprint: string;
  objectKey: string;
  fileChecksum: string | null;
  generatedBy: string;
  snapshotJson: string;
}

export type ClaimAffiliateStatementResult =
  | ({ kind: 'created' } & StoredAffiliateStatementRecord)
  | ({ kind: 'existing'; sameKey: boolean } & StoredAffiliateStatementRecord)
  | { kind: 'idempotency_conflict' };

function affiliateStatement(row: StatementRow): AffiliateStatement {
  return {
    id: row.id, lineAccountId: row.line_account_id, affiliateId: row.affiliate_id ?? row.affiliate_id_history ?? '',
    settlementId: row.settlement_id, totalAmount: Number(row.total_amount_minor),
    status: row.status, version: Number(row.version), expiresAt: row.expires_at, createdAt: row.created_at,
  };
}

function storedAffiliateStatementRecord(row: StatementRow): StoredAffiliateStatementRecord {
  return {
    statement: affiliateStatement(row),
    requestFingerprint: row.request_fingerprint ?? '',
    objectKey: row.pdf_object_key,
    fileChecksum: row.file_checksum ?? null,
    generatedBy: row.generated_by,
    snapshotJson: row.snapshot_json,
  };
}

export async function getAffiliateStatementReplay(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; idempotencyKey: string },
): Promise<StoredAffiliateStatementRecord | null> {
  const row = await db.prepare(
    `SELECT * FROM affiliate_statements
      WHERE organization_id = ? AND line_account_id = ? AND idempotency_key = ?`,
  ).bind(input.tenantId, input.lineAccountId, input.idempotencyKey).first<StatementRow>();
  return row ? storedAffiliateStatementRecord(row) : null;
}

/** 送り直す明細を、明細のID・確定・紹介者・店・組織のすべてが合う時だけ返す（読むだけ）。 */
export async function getIssuedAffiliateStatement(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; settlementId: string; affiliateId: string; statementId: string },
): Promise<StoredAffiliateStatementRecord | null> {
  const row = await db.prepare(
    `SELECT st.* FROM affiliate_statements st
       JOIN affiliate_settlements s
         ON s.id = st.settlement_id AND s.organization_id = st.organization_id AND s.line_account_id = st.line_account_id
      WHERE st.id = ? AND st.organization_id = ? AND st.line_account_id = ? AND st.settlement_id = ?
        AND COALESCE(st.affiliate_id, st.affiliate_id_history) = ? AND st.status = 'generated'
        AND s.state IN ('closed', 'exported', 'paid', 'partial')`,
  ).bind(input.statementId, input.tenantId, input.lineAccountId, input.settlementId, input.affiliateId).first<StatementRow>();
  return row ? storedAffiliateStatementRecord(row) : null;
}

export async function claimOrGetAffiliateStatement(
  db: D1Database,
  input: {
    tenantId: string; lineAccountId: string; statementId?: string; snapshot: AffiliateStatementSnapshot;
    objectKey: string; idempotencyKey: string; requestFingerprint: string;
    actorId: string; expiresAt: string; now?: string;
    outboundNotice?: {
      idempotencyKey: string;
      resourceId: string;
      payloadHash: string;
    };
  },
): Promise<ClaimAffiliateStatementResult> {
  const id = input.statementId ?? crypto.randomUUID();
  const now = input.now ?? new Date().toISOString();
  const snapshotJson = JSON.stringify(input.snapshot);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const batchStmts: D1PreparedStatement[] = [
      db.prepare(
        `INSERT INTO affiliate_statements
           (id, organization_id, line_account_id, affiliate_id, affiliate_id_history, settlement_id,
            total_amount_minor, status, version, pdf_object_key, generated_by,
            expires_at, created_at, idempotency_key, request_fingerprint, snapshot_json, file_checksum)
         SELECT ?, ?, ?, (SELECT id FROM affiliates WHERE id = ?), ?, ?, ?, 'generated', 1, ?, ?, ?, ?, ?, ?, ?, NULL
          WHERE NOT EXISTS (
            SELECT 1 FROM affiliate_statements st
             WHERE st.organization_id = ?
               AND st.line_account_id = ?
               AND st.settlement_id = ?
               AND COALESCE(st.affiliate_id, st.affiliate_id_history) = ?
               AND st.status = 'generated'
          )
          AND NOT EXISTS (
            SELECT 1 FROM affiliate_statements st2
             WHERE st2.organization_id = ?
               AND st2.line_account_id = ?
               AND st2.idempotency_key = ?
          )`,
      ).bind(
        id, input.tenantId, input.lineAccountId, input.snapshot.affiliateId, input.snapshot.affiliateId,
        input.snapshot.settlementId, input.snapshot.totalAmount, input.objectKey,
        input.actorId, input.expiresAt, now, input.idempotencyKey, input.requestFingerprint, snapshotJson,
        input.tenantId, input.lineAccountId, input.snapshot.settlementId, input.snapshot.affiliateId,
        input.tenantId, input.lineAccountId, input.idempotencyKey,
      ),
    ];

    if (input.outboundNotice) {
      batchStmts.push(
        db.prepare(
          `INSERT INTO outbound_send_requests
             (idempotency_key, channel, resource_id, payload_hash, line_account_id, status,
              failure_code, attempt_count, retryable, next_retry_at, last_failed_at,
              lease_token, lease_expires_at, created_at, updated_at)
           SELECT ?, 'line', ?, ?, ?, 'failed', ?, 1, 1, NULL, ?, NULL, NULL, ?, ?
            WHERE EXISTS (SELECT 1 FROM affiliate_statements WHERE id = ?)
              AND NOT EXISTS (SELECT 1 FROM outbound_send_requests WHERE idempotency_key = ?)`,
        ).bind(
          input.outboundNotice.idempotencyKey,
          input.outboundNotice.resourceId,
          input.outboundNotice.payloadHash,
          input.lineAccountId,
          STATEMENT_NOTICE_PENDING_CODE,
          now,
          now,
          now,
          id,
          input.outboundNotice.idempotencyKey,
        ),
      );
    }

    const results = await db.batch(batchStmts);
    // D1 の更新件数には履歴トリガーも含まれるため、自分の新規IDで取得する。
    const inserted = await db.prepare(
      `SELECT * FROM affiliate_statements
        WHERE id = ? AND organization_id = ? AND line_account_id = ?`,
    ).bind(id, input.tenantId, input.lineAccountId).first<StatementRow>();
    if (Number(results[0]?.meta?.changes ?? 0) > 0 && inserted) {
      return { kind: 'created', ...storedAffiliateStatementRecord(inserted) };
    }

    const byKey = await getAffiliateStatementReplay(db, {
      tenantId: input.tenantId,
      lineAccountId: input.lineAccountId,
      idempotencyKey: input.idempotencyKey,
    });
    if (byKey) {
      if (byKey.requestFingerprint !== input.requestFingerprint) {
        return { kind: 'idempotency_conflict' };
      }
      if (byKey.statement.status === 'generated') {
        return { kind: 'existing', sameKey: true, ...byKey };
      }
    }

    const active = await db.prepare(
      `SELECT * FROM affiliate_statements
        WHERE organization_id = ?
          AND line_account_id = ?
          AND settlement_id = ?
          AND COALESCE(affiliate_id, affiliate_id_history) = ?
          AND status = 'generated'
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
    ).bind(
      input.tenantId,
      input.lineAccountId,
      input.snapshot.settlementId,
      input.snapshot.affiliateId,
    ).first<StatementRow>();

    if (active) {
      return { kind: 'existing', sameKey: false, ...storedAffiliateStatementRecord(active) };
    }
  }

  throw new Error('affiliate statement claim lost without active record');
}

export async function createAffiliateStatement(
  db: D1Database,
  input: {
    tenantId: string; lineAccountId: string; snapshot: AffiliateStatementSnapshot;
    objectKey: string; checksum: string; idempotencyKey: string; requestFingerprint: string;
    actorId: string; expiresAt: string; now?: string;
  },
): Promise<AffiliateStatement> {
  const id = crypto.randomUUID();
  const now = input.now ?? new Date().toISOString();
  await db.prepare(
    `INSERT INTO affiliate_statements
       (id, organization_id, line_account_id, affiliate_id, affiliate_id_history, settlement_id,
        total_amount_minor, status, version, pdf_object_key, generated_by,
        expires_at, created_at, idempotency_key, request_fingerprint, snapshot_json, file_checksum)
     VALUES (?, ?, ?, (SELECT id FROM affiliates WHERE id = ?), ?, ?, ?, 'generated', 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    id, input.tenantId, input.lineAccountId, input.snapshot.affiliateId, input.snapshot.affiliateId,
    input.snapshot.settlementId, input.snapshot.totalAmount, input.objectKey,
    input.actorId, input.expiresAt, now, input.idempotencyKey, input.requestFingerprint,
    JSON.stringify(input.snapshot), input.checksum,
  ).run();
  return {
    id, lineAccountId: input.lineAccountId, affiliateId: input.snapshot.affiliateId,
    settlementId: input.snapshot.settlementId, totalAmount: input.snapshot.totalAmount,
    status: 'generated', version: 1, expiresAt: input.expiresAt, createdAt: now,
  };
}

export async function listAffiliateStatementsForSelf(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; affiliateId: string },
): Promise<AffiliateStatement[]> {
  const rows = await db.prepare(
    `SELECT * FROM affiliate_statements
      WHERE organization_id = ? AND line_account_id = ? AND affiliate_id = ?
        AND status = 'generated'
        AND EXISTS(SELECT 1 FROM affiliates a WHERE a.id=affiliate_statements.affiliate_id AND substr(a.code,1,18)<>'deleted-affiliate:')
      ORDER BY created_at DESC, id DESC`,
  ).bind(input.tenantId, input.lineAccountId, input.affiliateId).all<StatementRow>();
  return rows.results.map(affiliateStatement);
}

/** 開けない明細の理由を言い分けるために、期限が過ぎているかだけを読む。 */
export async function isStatementExpired(db: D1Database, statementId: string, nowMs: number): Promise<boolean> {
  const row = await db.prepare(`SELECT expires_at FROM affiliate_statements WHERE id = ? AND status = 'generated'`)
    .bind(statementId).first<{ expires_at: string | null }>();
  return row !== null && statementLinkState(row.expires_at, nowMs) === 'expired';
}

export async function getAffiliateStatementDownload(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; affiliateId: string; statementId: string; now?: string },
): Promise<{ statement: AffiliateStatement; objectKey: string; checksum: string | null } | null> {
  const row = await db.prepare(
    `SELECT * FROM affiliate_statements
      WHERE id = ? AND organization_id = ? AND line_account_id = ? AND affiliate_id = ?
        AND EXISTS(SELECT 1 FROM affiliates a WHERE a.id=affiliate_statements.affiliate_id AND substr(a.code,1,18)<>'deleted-affiliate:')
        AND status = 'generated' AND expires_at IS NOT NULL AND expires_at > ?`,
  ).bind(
    input.statementId, input.tenantId, input.lineAccountId, input.affiliateId,
    input.now ?? new Date().toISOString(),
  ).first<StatementRow>();
  return row ? { statement: affiliateStatement(row), objectKey: row.pdf_object_key, checksum: row.file_checksum } : null;
}

/**
 * 締め済み台帳の再開情報。画面を離れても `closed` 状態が消えるだけで
 * 台帳自体は残るため、期間で引き直して明細発行・CSV準備を再開できる
 * ようにする。
 */
export interface AffiliateSettlementResume {
  settlementId: string;
  state: string;
  version: number;
  closedAt: string | null;
  totalAmount: number;
  conversionCount: number;
  periodFrom: string;
  periodTo: string;
  affiliates: Array<{
    affiliateId: string;
    affiliateName: string;
    code: string;
    amount: number;
    conversionCount: number;
    /** 明細のファイルまで保存できているか。 */
    payoutStatus?:'received'|'paid'|'failed';
    statementIssued: boolean;
    statementId?: string;
    /** 発行の処理中か。終わるまで、作成済みとも送り直せるとも言えない。 */
    statementPreparing?: boolean;
    /** false の時は送信の記録が無く、知らせたかどうかを言えない。 */
    statementNotificationRecorded?: boolean;
    statementNotificationStatus?: AffiliateStatementNotificationStatus;
    statementNotificationRetryable?: boolean;
    /** 知らせがまだで、リンクを開けない（または期限が近い）ために送れない時だけ付ける。 */
    statementLinkState?: Exclude<AffiliateStatementLinkState, 'open'>;
    bankProfileRegistered: boolean;
    /** 振り込む物があるか。 */
    transferRequired: boolean;
  }>;
  batch: { id: string; state: string; lineCount: number; payeeCount: number; version: number; totalAmount: number; excludedDeletedCount?:number; excludedDeletedAmount?:number; receivedDeletedCount?:number; receivedDeletedAmount?:number; failedDeletedAmount?:number; csvPayeeCount?:number; csvAmount?:number } | null;
}

/** 明細の知らせの送信記録から、画面に出す状態を決める。記録が無い時は不明とし、送り直しもさせない。紹介者の削除で自動で残した控え（retained）だけは、送っていないと分かる。 */
export function statementNoticeState(
  notice: { status: string; failureCode: string | null; retryable: number | null; createdAt: string | null } | null,
  nowMs: number,
  retained = false,
): AffiliateStatementNoticeState {
  if (!notice) return { status: retained ? 'skipped' : 'unknown', retryable: false, recorded: false, pending: false };
  const state = (status: AffiliateStatementNotificationStatus, retryable = false, pending = false) =>
    ({ status, retryable, recorded: true, pending });
  if (notice.status === 'succeeded') return state('sent');
  const createdMs = notice.createdAt ? Date.parse(notice.createdAt) : NaN;
  const expiredTemporaryFailure = notice.status === 'failed'
    && notice.failureCode === 'LINE_TEMPORARILY_UNAVAILABLE'
    && (!Number.isFinite(createdMs) || nowMs - createdMs >= LINE_STATEMENT_RETRY_KEY_TTL_MS);
  if (notice.status === 'unknown' || notice.status === 'in_progress' || expiredTemporaryFailure) {
    return state('unknown');
  }
  if (notice.status === 'failed' && notice.failureCode === STATEMENT_NOTICE_SKIPPED_CODE) {
    return state('skipped');
  }
  return state('failed', Number(notice.retryable ?? 0) === 1, notice.failureCode === STATEMENT_NOTICE_PENDING_CODE);
}

/** まだ届いていない知らせを、リンクのために送れない時の理由。送れる時と、送る必要が無い時は null。 */
export function blockedStatementLink(
  status: AffiliateStatementNotificationStatus, expiresAt: string | null, nowMs: number,
): Exclude<AffiliateStatementLinkState, 'open'> | null {
  const link = status === 'failed' ? statementLinkState(expiresAt, nowMs) : 'open';
  return link === 'open' ? null : link;
}

export async function getClosedAccountSettlement(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; periodFrom: string; periodTo: string; settlementId?: string; now?: string },
): Promise<AffiliateSettlementResume | null> {
  // 期間文字列の書式は書き込んだ時期で揺れる(JST/UTC)ため、julianday で
  // 同じ時刻範囲かを照合する。
  const settlement = await db.prepare(
    `SELECT s.id, s.state, s.version, s.closed_at, s.total_amount_minor,
            s.period_from, s.period_to,
            (SELECT COUNT(*) FROM affiliate_settlement_lines sl
              WHERE sl.settlement_id = s.id AND sl.status = 'included'
                AND ${conversionLineSql('sl')}) AS line_count
       FROM affiliate_settlements s
      WHERE s.organization_id = ? AND s.line_account_id = ?
        AND julianday(s.period_from) = julianday(?) AND julianday(s.period_to) = julianday(?)
        AND s.state IN ('closed', 'exported', 'paid', 'partial')
        AND (? IS NULL OR s.id = ?)
      ORDER BY s.closed_at DESC, s.id DESC
      LIMIT 1`,
  ).bind(input.tenantId, input.lineAccountId, input.periodFrom, input.periodTo, input.settlementId ?? null, input.settlementId ?? null).first<{
    id: string; state: string; version: number; closed_at: string | null;
    total_amount_minor: number; period_from: string; period_to: string; line_count: number;
  }>();
  if (!settlement) return null;

  const lines = await db.prepare(
    `WITH grouped_lines AS (
       SELECT COALESCE(sl.affiliate_id, sl.affiliate_id_history) AS affiliate_id,
              COALESCE(a.name, '削除済みの紹介者') AS affiliate_name,
              COALESCE(a.code, 'deleted-affiliate:' || COALESCE(sl.affiliate_id, sl.affiliate_id_history)) AS affiliate_code,
              SUM(sl.amount_minor) AS amount,
              CASE WHEN SUM(sl.amount_minor)>0 AND COALESCE((SELECT SUM(r.paid_amount_minor) FROM affiliate_payout_results r JOIN affiliate_payout_batches b ON b.id=r.batch_id WHERE b.settlement_id=sl.settlement_id AND COALESCE(r.affiliate_id,r.affiliate_id_history)=COALESCE(sl.affiliate_id,sl.affiliate_id_history) AND r.result='paid'),0)>=SUM(sl.amount_minor) THEN 'paid'
              WHEN EXISTS(SELECT 1 FROM affiliate_payout_results r JOIN affiliate_payout_batches b ON b.id=r.batch_id WHERE b.settlement_id=sl.settlement_id AND COALESCE(r.affiliate_id,r.affiliate_id_history)=COALESCE(sl.affiliate_id,sl.affiliate_id_history) AND r.result IN ('failed','returned')) AND NOT EXISTS(SELECT 1 FROM affiliate_payout_results r JOIN affiliate_payout_batches b ON b.id=r.batch_id WHERE b.settlement_id=sl.settlement_id AND COALESCE(r.affiliate_id,r.affiliate_id_history)=COALESCE(sl.affiliate_id,sl.affiliate_id_history) AND r.result='paid') THEN 'failed'
              WHEN EXISTS(SELECT 1 FROM affiliate_payout_batch_lines bl JOIN affiliate_payout_batches b ON b.id=bl.batch_id WHERE b.settlement_id=sl.settlement_id AND COALESCE(bl.affiliate_id,bl.affiliate_id_history)=COALESCE(sl.affiliate_id,sl.affiliate_id_history) AND ${payoutOwnerPossiblyReceivedSql('b','COALESCE(bl.affiliate_id,bl.affiliate_id_history)')}) THEN 'received'  ELSE NULL END AS payout_status,
              COUNT(CASE WHEN ${conversionLineSql('sl')} THEN 1 END) AS line_count,
              (SELECT st.id FROM affiliate_statements st
                WHERE st.settlement_id = sl.settlement_id
                  AND COALESCE(st.affiliate_id, st.affiliate_id_history) = COALESCE(sl.affiliate_id, sl.affiliate_id_history)
                  AND st.status = 'generated'
                ORDER BY st.created_at DESC, st.id DESC
                LIMIT 1) AS active_statement_id,
              MAX(bp.version IS NOT NULL) AS bank_profile_registered
         FROM affiliate_settlement_lines sl
         LEFT JOIN affiliates a ON a.id = COALESCE(sl.affiliate_id, sl.affiliate_id_history)
         LEFT JOIN affiliate_bank_profiles bp
           ON bp.affiliate_id = sl.affiliate_id
          AND bp.organization_id = ? AND bp.line_account_id = ?
        WHERE sl.settlement_id = ? AND sl.status = 'included'
        GROUP BY sl.settlement_id, COALESCE(sl.affiliate_id, sl.affiliate_id_history)
        ORDER BY a.name, sl.affiliate_id
     )
     SELECT gl.payout_status, gl.affiliate_id, gl.affiliate_name, gl.affiliate_code, gl.amount, gl.line_count,
            st.pdf_object_key AS statement_object_key, st.id AS statement_id, st.file_checksum AS statement_checksum, st.created_at AS statement_created_at,
            st.expires_at AS statement_expires_at,
            gl.bank_profile_registered,
            o.status AS outbound_status,
            o.failure_code AS outbound_failure_code,
            o.retryable AS outbound_retryable,
            o.created_at AS outbound_created_at
       FROM grouped_lines gl
       LEFT JOIN affiliate_statements st ON st.id = gl.active_statement_id
       LEFT JOIN outbound_send_requests o
         ON o.idempotency_key = (
              SELECT o2.idempotency_key
                FROM outbound_send_requests o2
               WHERE o2.resource_id = 'affiliate-statement:' || gl.active_statement_id
               ORDER BY o2.updated_at DESC, o2.idempotency_key DESC
               LIMIT 1
            )`,
  ).bind(input.tenantId, input.lineAccountId, settlement.id).all<{
    payout_status: 'received'|'paid'|'failed'|null; affiliate_id: string; affiliate_name: string; affiliate_code: string;
    amount: number; line_count: number; bank_profile_registered: number;
    statement_object_key:string|null; statement_id: string | null; statement_checksum: string | null; statement_created_at: string | null; statement_expires_at: string | null;
    outbound_status: string | null; outbound_failure_code: string | null;
    outbound_retryable: number | null; outbound_created_at: string | null;
  }>();

  const batch = await db.prepare(
    `SELECT id, state, line_count, version, total_amount_minor,
            ${batchPayeeCountSql('b')} AS payee_count,
            ${PAYOUT_BATCH_EXCLUDED_COLS}
       FROM affiliate_payout_batches b
      WHERE organization_id = ? AND line_account_id = ? AND settlement_id = ?
      ${payoutBatchPriority} LIMIT 1`,
  ).bind(input.tenantId, input.lineAccountId, settlement.id).first<{
    id: string; state: string; line_count: number; version: number; total_amount_minor: number; payee_count: number;
    excluded_deleted_count?: number; excluded_deleted_amount?: number; received_deleted_count?:number; received_deleted_amount?:number; failed_deleted_amount?:number; csv_payee_count?:number; csv_amount?:number;
  }>();

  const nowMs = Date.parse(input.now ?? new Date().toISOString());

  return {
    settlementId: settlement.id,
    state: settlement.state,
    version: Number(settlement.version),
    closedAt: settlement.closed_at,
    totalAmount: Number(settlement.total_amount_minor),
    conversionCount: Number(settlement.line_count),
    periodFrom: settlement.period_from,
    periodTo: settlement.period_to,
    affiliates: lines.results.map((line) => {
      const notice = statementNoticeState(line.outbound_status == null ? null : {
        status: line.outbound_status, failureCode: line.outbound_failure_code,
        retryable: line.outbound_retryable, createdAt: line.outbound_created_at,
      }, nowMs, line.statement_id?.startsWith('retained-statement:') ?? false);
      const file = line.statement_id === null ? null : line.statement_object_key === '' ? 'stalled' : statementFileState({
        fileChecksum: line.statement_checksum, createdAt: line.statement_created_at ?? '',
        noticePending: notice.pending, nowMs,
      });
      const issued = file !== null && line.statement_checksum !== null;
      const blocked = blockedStatementLink(notice.status, line.statement_expires_at, nowMs);
      return {
        payoutStatus:line.payout_status ?? undefined, affiliateId: line.affiliate_id,
        affiliateName: line.affiliate_name,
        code: line.affiliate_code,
        amount: Number(line.amount),
        conversionCount: Number(line.line_count),
        statementIssued: issued,
        ...(file === 'preparing' ? { statementPreparing: true } : {}),
        ...(issued
          ? {
              statementId: line.statement_id!,
              statementNotificationRecorded: notice.recorded,
              statementNotificationStatus: notice.status,
              statementNotificationRetryable: notice.retryable && file === 'ready' && !blocked,
              ...(blocked ? { statementLinkState: blocked } : {}),
            }
          : {}),
        bankProfileRegistered: line.bank_profile_registered === 1,
        transferRequired: needsTransfer(Number(line.amount)),
      };
    }),
    batch: batch
      ? {
          id: batch.id,
          state: batch.state,
          lineCount: Number(batch.line_count),
          payeeCount: Number(batch.payee_count),
          version: Number(batch.version),
          totalAmount: Number(batch.total_amount_minor),
          ...excludedDeletedFields(batch),
          csvPayeeCount:Number(batch.csv_payee_count ?? batch.payee_count),
          csvAmount:Number(batch.csv_amount ?? batch.total_amount_minor),
          receivedDeletedCount:Number(batch.received_deleted_count ?? 0),
          receivedDeletedAmount:Number(batch.received_deleted_amount ?? 0),
          failedDeletedAmount:Number(batch.failed_deleted_amount ?? 0),
        }
      : null,
  };
}

/** 月をまたいで残る店全体の締め。個別確定は対象外。 */
export async function listUnpaidAccountSettlements(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; offset: number },
) {
  const rows = await db.prepare(`
    SELECT s.id AS settlementId, s.version, s.period_from AS periodFrom,
           s.period_to AS periodTo, s.total_amount_minor AS totalAmount,
           (SELECT COUNT(*) FROM (
             SELECT 1 FROM affiliate_settlement_lines sl
             WHERE sl.settlement_id = s.id AND sl.status = 'included'
               AND NOT ${isDeletedOwnerSql('COALESCE(sl.affiliate_id,sl.affiliate_id_history)')}
             GROUP BY COALESCE(sl.affiliate_id, sl.affiliate_id_history)
             HAVING SUM(sl.amount_minor) >= 1)) AS payeeCount,
           ${excludedDeletedPayeeCountSql('s.id')} AS excluded_deleted_count,
           ${excludedDeletedAmountSql('s.id')} AS excluded_deleted_amount
      FROM affiliate_settlements s
     WHERE s.organization_id = ? AND s.line_account_id = ?
       AND s.state = 'closed'
       AND EXISTS (SELECT 1 FROM affiliate_settlement_lines sl
         WHERE sl.settlement_id = s.id AND sl.status = 'included'
         GROUP BY COALESCE(sl.affiliate_id, sl.affiliate_id_history)
         HAVING SUM(sl.amount_minor) >= 1)
       AND NOT EXISTS (SELECT 1 FROM affiliate_payout_batches b
         WHERE b.settlement_id = s.id AND b.organization_id = s.organization_id
           AND b.line_account_id = s.line_account_id
           AND (b.state IN ('exported', 'imported') OR b.exported_at IS NOT NULL))
     ORDER BY julianday(s.period_to), s.id
     LIMIT 51 OFFSET ?
  `).bind(input.tenantId, input.lineAccountId, input.offset).all<{
    settlementId: string; version: number; periodFrom: string; periodTo: string;
    totalAmount: number; payeeCount: number;
    excluded_deleted_count?: number; excluded_deleted_amount?: number; received_deleted_count?:number; received_deleted_amount?:number; failed_deleted_amount?:number; csv_payee_count?:number; csv_amount?:number;
  }>();
  return {
    items: rows.results.slice(0, 50).map(({ excluded_deleted_count, excluded_deleted_amount, ...item }) => ({
      ...item,
      ...excludedDeletedFields({ excluded_deleted_count, excluded_deleted_amount }),
    })),
    hasMore: rows.results.length > 50,
  };
}
