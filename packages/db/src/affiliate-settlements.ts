import { SETTLEMENT_CARRIES_SQL, carryLineStatement, conversionLineSql, type CarryLine } from './affiliate-settlement-carry.js';
import { needsTransfer } from './affiliate-transfer.js';
import { hasConversionApprovalRevision } from './conversion-approval-revision.js';
import { sqlIdSet } from './id-queries.js';
import { dbTableExists } from './utils.js';

export type AffiliateLifecycle = 'active' | 'paused' | 'archived';

export interface AffiliateArchiveImpact {
  affiliateId: string;
  affiliateName: string;
  lifecycle: AffiliateLifecycle;
  activeLinks: number;
  unsettledConversions: number;
  unsettledReward: number;
  pendingConversions: number;
  checkedAt: string;
}

export interface AffiliateSettlementBreakdown {
  offerName: string;
  conversions: number;
  unitReward: number | null;
  subtotal: number;
}

export interface AffiliateSettlementPreview {
  affiliateId: string;
  affiliateName: string;
  code: string;
  amount: number;
  conversionCount: number;
  /** 振り込む物があるか。 */
  transferRequired: boolean;
  periodFrom: string | null;
  periodTo: string;
  closeDate: null;
  paymentDate: null;
  bankDestination: null;
  breakdown: AffiliateSettlementBreakdown[];
  /** 確定の対象の版。確定する時に添え、書き込む時の対象と照合する。 */
  targetVersion: string;
}

export type AffiliateRewardFormula = 'rate' | 'fixed';

export interface AffiliateRewardCalculation {
  id: string;
  organizationId: string;
  lineAccountId: string;
  affiliateId: string;
  conversionEventId: string;
  offerId: string | null;
  formula: AffiliateRewardFormula | 'legacy';
  commissionRateSnapshot: number | null;
  baseAmountSnapshot: number | null;
  fixedRewardSnapshot: number | null;
  offerNameSnapshot: string;
  amountMinor: number;
  currency: 'JPY';
  createdAt: string;
}

interface SettlementEntry {
  conversionEventId: string;
  offerId: string | null;
  offerName: string;
  approvedAt: string;
  amount: number;
  formula: AffiliateRewardFormula;
  commissionRate: number | null;
  baseAmount: number | null;
  fixedReward: number | null;
  /** 承認時(または移行)に作られた版。金額・条件・対象はここだけから読む。 */
  calculationId: string;
  /** 承認の判断の版。列が無いDBでは null。 */
  approvalRevision: number | null;
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// =============================================================================
// 承認時の固定報酬の根拠 — 記録時刻の版
// =============================================================================
//
// 判断記録がある成果はその版を使う。判断の保存に失敗した成果は、記録時刻に
// 使っていた版（記録時刻以前に作られた最新の版）で旧額を保つ。版番号は作った
// 順に振り、作った時刻も残るため、記録時刻以前の最新版は「判断が残っていれば
// 選ばれていた版」と一致する。新しい予約時刻・CAS・追加payloadは要らない。
//
// - 'version' … 不変の版で価格が決まる（判断の版か、記録時刻以前の最新版。
//   ただし最新版が記録時刻と同時刻で他に候補があるときは確定不能として null）
// - 'legacy-live' … 版管理前の昔の案件・汎用リンク・率の紹介者・古いスキーマ。
//   旧来どおり今の案件額を使う。版0の公開案件にも到達する（POSTの案件行
//   INSERT成功→初版INSERT失敗で残り、同キー再送が回収する）。機能保証の変更はしない。
// - null … 版管理下の案件なのに記録時刻の版が無い（欠落・改ざん）。
//   承認してはならない。呼び出し側が状態を変えずに拒む。

export interface ApprovalRewardVersionBasis {
  rewardAmount: number;
  rewardMiles: number;
}

export type ApprovalRewardBasis =
  | { kind: 'version'; version: ApprovalRewardVersionBasis }
  // 旧来経路の現在額。承認判断時点で読んだ値をそのまま持ち、承認・凍結・
  // 計算で同じ値を使い回す（precheck→UPDATE→freezeの間の割り込みで
  // 根拠がずれないようにする）。
  | { kind: 'legacy-live'; rewardAmount: number | null; rewardMiles: number | null };

/**
 * 記録時刻以前に作られた最新の版。無ければ null。
 *
 * 最新の候補が記録時刻と同時刻で、他にも候補があるときは前後が決め
 * られないため null を返す（同時刻で確定不能→呼び出し側が承認を拒む。
 * jstNow はms精度のため、処理now採取→判断保存失敗→同じmsで新版保存
 * という有限順序が実在する）。候補が1件だけの
 * 同時刻はその版を使う（他に選びようが無い）。
 */
export async function getOfferVersionAtTime(
  db: D1Database,
  offerId: string,
  at: string,
): Promise<ApprovalRewardVersionBasis | null> {
  const found = await db
    .prepare(
      `SELECT reward_amount, reward_miles, created_at FROM affiliate_offer_versions
        WHERE offer_id = ?
          AND julianday(created_at) <= julianday(?)
        ORDER BY version_number DESC
        LIMIT 2`,
    )
    .bind(offerId, at)
    .all<{ reward_amount: number; reward_miles: number; created_at: string }>();
  const top = found.results[0];
  if (!top) return null;
  if (found.results.length > 1) {
    const sameInstant = await db
      .prepare(`SELECT 1 AS same WHERE julianday(?) = julianday(?)`)
      .bind(top.created_at, at)
      .first<{ same: number }>();
    if (sameInstant) return null;
  }
  return { rewardAmount: top.reward_amount, rewardMiles: top.reward_miles };
}

export async function resolveApprovalRewardBasis(
  db: D1Database,
  eventId: string,
): Promise<ApprovalRewardBasis | null> {
  const hasVersionTables = (await dbTableExists(db, 'affiliate_offer_versions'))
    && (await dbTableExists(db, 'affiliate_attribution_decisions'));
  if (!hasVersionTables) return { kind: 'legacy-live', rewardAmount: null, rewardMiles: null };
  const row = await db
    .prepare(
      `SELECT ce.created_at AS recorded_at,
              a.commission_rate AS commission_rate,
              a.reward_mode AS reward_mode,
              dad.offer_version_id AS decision_version_id,
              al.offer_id AS link_offer_id,
              off.reward_amount AS offer_reward,
              off.reward_miles AS offer_miles
         FROM conversion_events ce
         JOIN affiliates a ON a.id = ce.affiliate_id
         LEFT JOIN affiliate_attribution_decisions dad
           ON dad.conversion_event_id = ce.id
         LEFT JOIN affiliate_links al
           ON al.ref_code = ce.attributed_ref_code
          AND al.affiliate_id = ce.affiliate_id
         LEFT JOIN affiliate_offers off ON off.id = al.offer_id
        WHERE ce.id = ? AND ce.affiliate_id IS NOT NULL`,
    )
    .bind(eventId)
    .first<{
      recorded_at: string;
      commission_rate: number | null;
      reward_mode: 'none' | 'fixed' | 'rate' | null;
      decision_version_id: string | null;
      link_offer_id: string | null;
      offer_reward: number | null;
      offer_miles: number | null;
    }>();
  // 帰属のない行は呼び出し側が先に弾く。ここでは旧来経路に任せる。
  if (!row) return { kind: 'legacy-live', rewardAmount: null, rewardMiles: null };
  const rate = row.commission_rate === null ? 0 : Number(row.commission_rate);
  // 率の紹介者は版で金額を決めない（率の版管理はこの正本の範囲外）。
  if (row.reward_mode === 'none') return { kind: 'legacy-live', rewardAmount: 0, rewardMiles: 0 };
  if (row.reward_mode === 'rate' || (row.reward_mode == null && rate > 0)) {
    return { kind: 'legacy-live', rewardAmount: row.offer_reward, rewardMiles: row.offer_miles };
  }
  // 汎用リンク（案件なし）は旧来どおり。
  if (!row.link_offer_id) {
    return { kind: 'legacy-live', rewardAmount: row.offer_reward, rewardMiles: row.offer_miles };
  }
  if (row.decision_version_id) {
    const decided = await db
      .prepare(`SELECT reward_amount, reward_miles FROM affiliate_offer_versions WHERE id = ?`)
      .bind(row.decision_version_id)
      .first<{ reward_amount: number; reward_miles: number }>();
    if (decided) {
      return {
        kind: 'version',
        version: { rewardAmount: decided.reward_amount, rewardMiles: decided.reward_miles },
      };
    }
    // 判断の指す版が無い（通常ありえない）→記録時刻で探し直す。
  }
  const asof = await getOfferVersionAtTime(db, row.link_offer_id, row.recorded_at);
  if (asof) return { kind: 'version', version: asof };
  const versionCount = await db
    .prepare(`SELECT COUNT(*) AS n FROM affiliate_offer_versions WHERE offer_id = ?`)
    .bind(row.link_offer_id)
    .first<{ n: number }>();
  // 版が1つも無い案件は旧来どおり。POSTの案件行INSERT成功→初版INSERT失敗
  // でも到達する（同キー再送が回収する）が、版なしの一般仕様の選択は
  // 仕様が決まるまで広げない。
  if ((versionCount?.n ?? 0) === 0) {
    return { kind: 'legacy-live', rewardAmount: row.offer_reward, rewardMiles: row.offer_miles };
  }
  return null;
}

/**
 * 承認された成果の報酬計算根拠を版として固定する共通関数。
 *
 * 承認フロー(affiliate-offers の setConversionApproval)と締めフロー(個別・全体)
 * が同じ式・同じ入力で金額を読むための正本。承認時に作られた版があれば
 * 締め・表示はそれを優先し、承認後・締め前の設定編集で金額/条件/対象が
 * 変わらないようにする。
 *
 * 版を作れない曖昧な状態(所属の不整合・組織の未解決・既に確定済み)は
 * null を返し、偽の版を作らない。版が無い行は締め・支払い・レポートの
 * どこからも金額として出ない(fail-closed。現在値では計算しない)。
 */
export async function ensureConversionRewardSnapshot(
  db: D1Database,
  eventId: string,
  now = new Date().toISOString(),
  /**
   * 承認判断時に確定した根拠。渡されたときは再解決せず同じ値を使う
   * （precheck→UPDATE→freezeの間の割り込みで根拠がずれないようにする。
   * 省略時はその場で確かめ直す。
   */
  basisOverride?: ApprovalRewardBasis | null,
): Promise<AffiliateRewardCalculation | null> {
  // 付けた時点の版があれば、その版の決まりを優先する。
  // 版の表が無い古いスキーマ（最小構成の単体試験など）では、
  // 従来どおり今の案件の値を使う。
  const hasVersionTables = (await dbTableExists(db, 'affiliate_offer_versions'))
    && (await dbTableExists(db, 'affiliate_attribution_decisions'));
  // 判断の版があればその額。無い行の扱いは下の JS で根拠ごとに分ける
  //（記録時刻の版で旧額を保つ）。
  const versionRewardSelect = hasVersionTables
    ? 'ov.reward_amount AS version_reward'
    : 'NULL AS version_reward';
  const versionJoins = hasVersionTables
    ? `LEFT JOIN affiliate_attribution_decisions dad
         ON dad.conversion_event_id = ce.id
       LEFT JOIN affiliate_offer_versions ov ON ov.id = dad.offer_version_id`
    : '';
  const row = await db.prepare(
    `SELECT ce.id AS conversion_event_id,
            ce.value_snapshot AS value_snapshot,
            ce.approval_formula AS frozen_formula,
            ce.approval_commission_rate AS frozen_rate,
            ce.approval_base_amount AS frozen_base,
            ce.approval_fixed_reward AS frozen_fixed,
            ce.approval_amount_minor AS frozen_amount,
            a.id AS affiliate_id,
            a.name AS affiliate_name,
            a.code AS affiliate_code,
            a.commission_rate AS commission_rate,
            a.reward_mode AS reward_mode,
            a.tenant_id AS tenant_id,
            a.line_account_id AS affiliate_account_id,
            f.line_account_id AS friend_account_id,
            cp.value AS point_value,
            cp.line_account_id AS point_account_id,
            al.line_account_id AS link_account_id,
            off.line_account_id AS offer_account_id,
            off.id AS offer_id,
            COALESCE(off.name, ce.point_name_snapshot, cp.name, '') AS offer_name,
            ${versionRewardSelect},
            off.reward_amount AS offer_reward
       FROM conversion_events ce
       JOIN affiliates a ON a.id = ce.affiliate_id
       JOIN friends f ON f.id = ce.friend_id
       LEFT JOIN conversion_points cp ON cp.id = ce.conversion_point_id
       LEFT JOIN affiliate_links al
         ON al.ref_code = ce.attributed_ref_code
        AND al.affiliate_id = a.id
       LEFT JOIN affiliate_offers off ON off.id = al.offer_id
       ${versionJoins}
      WHERE ce.id = ?
        AND ce.affiliate_id IS NOT NULL
        AND COALESCE(ce.approval_status, 'pending') = 'approved'`,
  ).bind(eventId).first<{
    conversion_event_id: string;
    value_snapshot: number | null;
    frozen_formula: string | null;
    frozen_rate: number | null;
    frozen_base: number | null;
    frozen_fixed: number | null;
    frozen_amount: number | null;
    affiliate_id: string;
    affiliate_name: string;
    affiliate_code: string;
    commission_rate: number | null;
    reward_mode: 'none' | 'fixed' | 'rate' | null;
    tenant_id: string | null;
    affiliate_account_id: string | null;
    friend_account_id: string | null;
    point_value: number | null;
    point_account_id: string | null;
    link_account_id: string | null;
    offer_account_id: string | null;
    offer_id: string | null;
    offer_name: string;
    version_reward: number | null;
    offer_reward: number | null;
  }>();
  if (!row || !row.affiliate_account_id) return null;
  // 版に入る入力(友だち・成果地点・リンク・案件)は、すべて紹介者と同じ
  // LINE公式アカウントのものでなければならない。1つでも別アカウントの行が
  // 混ざったら版を作らない(fail-closed)。版が無い行は締め・支払い・レポートの
  // どこからも金額として出ないため、別アカウントの金額が確定へ回らない。
  const accountId = row.affiliate_account_id;
  if (row.friend_account_id !== accountId) return null;
  if (row.point_account_id !== null && row.point_account_id !== accountId) return null;
  if (row.link_account_id !== null && row.link_account_id !== accountId) return null;
  if (row.offer_account_id !== null && row.offer_account_id !== accountId) return null;
  // 所有tenantが決まらない行は版を作らない(fail-closed)。移行でaccountから
  // 決定できる行は埋めてあるため、ここに残るNULLは本当に曖昧な行。
  const organizationId = row.tenant_id;
  if (!organizationId) return null;

  const existing = await db.prepare(
    `SELECT id, organization_id, line_account_id, affiliate_id, conversion_event_id,
            offer_id, formula, commission_rate_snapshot, base_amount_snapshot,
            fixed_reward_snapshot, offer_name_snapshot, amount_minor, currency, created_at
       FROM affiliate_reward_calculations
      WHERE conversion_event_id = ?`,
  ).bind(eventId).first<{
    id: string; organization_id: string; line_account_id: string; affiliate_id: string;
    conversion_event_id: string; offer_id: string | null; formula: AffiliateRewardFormula | 'legacy';
    commission_rate_snapshot: number | null; base_amount_snapshot: number | null;
    fixed_reward_snapshot: number | null; offer_name_snapshot: string;
    amount_minor: number; currency: 'JPY'; created_at: string;
  }>();
  if (existing) {
    return {
      id: existing.id, organizationId: existing.organization_id, lineAccountId: existing.line_account_id,
      affiliateId: existing.affiliate_id, conversionEventId: existing.conversion_event_id,
      offerId: existing.offer_id, formula: existing.formula,
      commissionRateSnapshot: existing.commission_rate_snapshot,
      baseAmountSnapshot: existing.base_amount_snapshot,
      fixedRewardSnapshot: existing.fixed_reward_snapshot,
      offerNameSnapshot: existing.offer_name_snapshot, amountMinor: Number(existing.amount_minor),
      currency: existing.currency, createdAt: existing.created_at,
    };
  }
  // 既に確定済みの成果は作り直さない(確定時の版が正本)。
  const settled = await db.prepare(
    `SELECT 1 FROM affiliate_reward_entries WHERE conversion_event_id = ? AND entry_type = 'credit'`,
  ).bind(eventId).first<{ 1: number }>();
  if (settled) return null;

  // 承認時に凍結した入力があれば、現在の設定ではなく
  // 凍結値を優先する(承認後の設定変更で過去の承認額が動かない)。
  const frozenFormula = row.frozen_formula === 'rate' || row.frozen_formula === 'fixed'
    ? row.frozen_formula
    : null;
  const liveRate = row.commission_rate === null ? 0 : Number(row.commission_rate);
  const liveFormula: AffiliateRewardFormula = row.reward_mode === 'rate' || (row.reward_mode == null && liveRate > 0) ? 'rate' : 'fixed';
  const formula: AffiliateRewardFormula = frozenFormula ?? liveFormula;
  const rate = formula === 'rate'
    ? (row.frozen_rate === null || row.frozen_rate === undefined ? liveRate : Number(row.frozen_rate))
    : 0;
  const baseAmount = formula === 'rate'
    ? (row.frozen_base === null || row.frozen_base === undefined
      ? Number(row.value_snapshot ?? row.point_value ?? 0)
      : Number(row.frozen_base))
    : null;
  // 固定報酬の出どころ。判断の版があればその額。判断が無い行は根拠を
  // 確かめ直す：記録時刻の版があれば旧額、版管理下で版が無ければ版を
  // 作らない（null で終え、締め・支払い・レポートから外す）。
  let pricedFixedReward = 0;
  if (formula === 'fixed' && row.reward_mode !== 'none') {
    if (row.version_reward !== null && row.version_reward !== undefined) {
      pricedFixedReward = Math.round(Number(row.version_reward));
    } else if (!hasVersionTables) {
      pricedFixedReward = Math.round(Number(row.offer_reward ?? 0));
    } else {
      const basis = basisOverride !== undefined
        ? basisOverride
        : await resolveApprovalRewardBasis(db, eventId);
      if (basis === null) return null;
      pricedFixedReward = basis.kind === 'version'
        ? Math.round(Number(basis.version.rewardAmount))
        : Math.round(Number(basis.rewardAmount ?? row.offer_reward ?? 0));
    }
  }
  const fixedReward = formula === 'fixed'
    ? (row.frozen_fixed === null || row.frozen_fixed === undefined
      ? pricedFixedReward
      : Math.round(Number(row.frozen_fixed)))
    : null;
  const amount = formula === 'rate'
    ? Math.round(baseAmount! * rate / 100)
    : fixedReward!;
  // 0円も版として保存する。保存しないと後から案件額を上げたときに
  // 過去分のプレビューが上がってしまう。締め対象からは別途(amount>0で)外す。
  const id = crypto.randomUUID();
  try {
    await db.prepare(
      `INSERT INTO affiliate_reward_calculations
         (id, organization_id, line_account_id, affiliate_id, conversion_event_id,
          offer_id, formula, commission_rate_snapshot, base_amount_snapshot,
          fixed_reward_snapshot, offer_name_snapshot, amount_minor, currency, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'JPY', ?)`,
    ).bind(
      id, organizationId, row.affiliate_account_id, row.affiliate_id, eventId,
      row.offer_id, formula, formula === 'rate' ? rate : null, baseAmount, fixedReward,
      row.offer_name, amount, now,
    ).run();
  } catch (error) {
    // 並行する承認が先に版を作った場合は、その版へ回収する(冪等)。
    if (!/UNIQUE|constraint|busy|locked/i.test(error instanceof Error ? error.message : String(error))) throw error;
    const winner = await db.prepare(
      `SELECT id, organization_id, line_account_id, affiliate_id, conversion_event_id,
              offer_id, formula, commission_rate_snapshot, base_amount_snapshot,
              fixed_reward_snapshot, offer_name_snapshot, amount_minor, currency, created_at
         FROM affiliate_reward_calculations
        WHERE conversion_event_id = ?`,
    ).bind(eventId).first<{
      id: string; organization_id: string; line_account_id: string; affiliate_id: string;
      conversion_event_id: string; offer_id: string | null; formula: AffiliateRewardFormula | 'legacy';
      commission_rate_snapshot: number | null; base_amount_snapshot: number | null;
      fixed_reward_snapshot: number | null; offer_name_snapshot: string;
      amount_minor: number; currency: 'JPY'; created_at: string;
    }>();
    if (!winner) return null;
    return {
      id: winner.id, organizationId: winner.organization_id, lineAccountId: winner.line_account_id,
      affiliateId: winner.affiliate_id, conversionEventId: winner.conversion_event_id,
      offerId: winner.offer_id, formula: winner.formula,
      commissionRateSnapshot: winner.commission_rate_snapshot,
      baseAmountSnapshot: winner.base_amount_snapshot,
      fixedRewardSnapshot: winner.fixed_reward_snapshot,
      offerNameSnapshot: winner.offer_name_snapshot, amountMinor: Number(winner.amount_minor),
      currency: winner.currency, createdAt: winner.created_at,
    };
  }
  return {
    id, organizationId, lineAccountId: row.affiliate_account_id, affiliateId: row.affiliate_id,
    conversionEventId: eventId, offerId: row.offer_id, formula,
    commissionRateSnapshot: formula === 'rate' ? rate : null, baseAmountSnapshot: baseAmount,
    fixedRewardSnapshot: fixedReward, offerNameSnapshot: row.offer_name, amountMinor: amount,
    currency: 'JPY', createdAt: now,
  };
}

/** 1つの成果の、承認の判断と、確定(credit)・取り消し(debit)の台帳。 */
export interface RewardLedgerState {
  approval: 'pending' | 'approved' | 'rejected';
  creditStatus: string | null;
  debitAmount: number | null;
}

/**
 * 判断と台帳の食い違い。却下なのに確定が有効か、承認なのに取り消し済みのまま。
 * 差し引きの額が変わるので、1件でも残る店は締めない。
 * 成果に紹介者が付いているかは見ない。台帳の行が、払った相手を自分で持っている。
 */
const UNSYNCED_REWARD = `credit.entry_type = 'credit' AND (
          (ce.approval_status = 'rejected' AND credit.status <> 'reversed')
          OR (ce.approval_status = 'approved' AND credit.status = 'reversed' AND EXISTS (
            SELECT 1 FROM affiliate_reward_entries d
             WHERE d.conversion_event_id = ce.id AND d.entry_type = 'debit')))`;

/** 1件の成果の、判断と台帳の食い違い。店を問わない。`?` は成果。 */
export const UNSYNCED_REWARD_OF_EVENT_SQL = `SELECT 1 AS found FROM affiliate_reward_entries credit
        JOIN conversion_events ce ON ce.id = credit.conversion_event_id
       WHERE credit.conversion_event_id = ? AND ${UNSYNCED_REWARD} LIMIT 1`;

/** 店の中の、判断と台帳が食い違う成果。`?` は組織と店。 */
export const UNSYNCED_REWARDS_SQL = `FROM affiliate_reward_entries credit
        JOIN conversion_events ce ON ce.id = credit.conversion_event_id
       WHERE credit.organization_id = ? AND credit.line_account_id = ? AND ${UNSYNCED_REWARD}`;

/**
 * 台帳を、今の判断に合わせる文。判断を変える文と同じまとまりで送る。
 *
 * 締めた額は「その時点で約束した額」なので、確定は消さない。却下では同額の debit を起こして
 * 確定を reversed にし、再承認では確定を settled へ戻す。締めの明細はどちらでも残る。
 * debit は成果ごとに1件。却下→再承認→却下では、前の行を生かして足さない。
 *
 * どの文も、書く瞬間の判断が status と同じ時だけ書く。確定が無い成果では何も書かない。
 */
export function rewardLedgerStatements(
  db: D1Database,
  eventId: string,
  status: 'approved' | 'rejected',
  now: string,
): D1PreparedStatement[] {
  const decided = `EXISTS (SELECT 1 FROM conversion_events ce
             WHERE ce.id = credit.conversion_event_id AND ce.affiliate_id IS NOT NULL AND ce.approval_status = '${status}')`;
  const debitExists = `EXISTS (SELECT 1 FROM affiliate_reward_entries d
             WHERE d.conversion_event_id = credit.conversion_event_id AND d.entry_type = 'debit')`;
  if (status === 'approved') {
    return [db.prepare(
      `UPDATE affiliate_reward_entries AS credit SET status = 'settled'
        WHERE credit.conversion_event_id = ? AND credit.entry_type = 'credit' AND credit.status = 'reversed'
          AND ${decided}`,
    ).bind(eventId)];
  }
  return [
    db.prepare(
      `INSERT INTO affiliate_reward_entries
         (id, organization_id, line_account_id, affiliate_id, conversion_event_id,
          offer_id, reward_calculation_id, entry_type, amount_minor, currency, status,
          approved_at, payable_at, idempotency_key, created_at)
       SELECT ?, credit.organization_id, credit.line_account_id, credit.affiliate_id, credit.conversion_event_id,
              credit.offer_id, credit.reward_calculation_id, 'debit', credit.amount_minor, credit.currency,
              'reversed', credit.approved_at, NULL, 'reversal:' || credit.id, ?
         FROM affiliate_reward_entries credit
        WHERE credit.conversion_event_id = ? AND credit.entry_type = 'credit' AND credit.status <> 'reversed'
          AND NOT ${debitExists} AND ${decided}`,
    ).bind(crypto.randomUUID(), now, eventId),
    db.prepare(
      `UPDATE affiliate_reward_entries AS credit SET status = 'reversed'
        WHERE credit.conversion_event_id = ? AND credit.entry_type = 'credit' AND credit.status <> 'reversed'
          AND ${debitExists} AND ${decided}`,
    ).bind(eventId),
  ];
}

/**
 * 書いた後の判断と台帳の組を読む。判断が status のままなのに台帳が合っていなければ例外にする。
 * ほかの人が判断を変えていた時は、その判断を返す。
 */
export async function readDecidedReward(
  db: D1Database,
  eventId: string,
  status: 'approved' | 'rejected',
): Promise<RewardLedgerState> {
  const row = await db.prepare(
    `SELECT COALESCE(ce.approval_status, 'pending') AS approval,
            credit.status AS credit_status, debit.amount_minor AS debit_amount
       FROM conversion_events ce
       LEFT JOIN affiliate_reward_entries credit
         ON credit.conversion_event_id = ce.id AND credit.entry_type = 'credit'
       LEFT JOIN affiliate_reward_entries debit
         ON debit.conversion_event_id = ce.id AND debit.entry_type = 'debit'
      WHERE ce.id = ?`,
  ).bind(eventId).first<{ approval: RewardLedgerState['approval']; credit_status: string | null; debit_amount: number | null }>();
  if (!row) throw new Error('conversion event disappeared');
  const synced = row.credit_status === null || row.approval !== status
    || (status === 'rejected') === (row.credit_status === 'reversed');
  if (!synced) throw new Error('affiliate reward ledger does not match the decision');
  return {
    approval: row.approval, creditStatus: row.credit_status,
    debitAmount: row.debit_amount === null ? null : Number(row.debit_amount),
  };
}

/** 判断は変えず、残っている台帳の反映だけを済ませる。 */
export async function syncRewardLedger(
  db: D1Database,
  eventId: string,
  status: 'approved' | 'rejected',
  now = new Date().toISOString(),
): Promise<RewardLedgerState> {
  await db.batch(rewardLedgerStatements(db, eventId, status, now));
  return readDecidedReward(db, eventId, status);
}

interface SettlementPreviewInternal extends AffiliateSettlementPreview {
  entries: SettlementEntry[];
}

/** 締めで1件確定する対象。読取時に決まり、書込み時にもう一度照合される。 */
export interface SettlementWriteTarget {
  conversionEventId: string;
  affiliateId: string;
  calculationId: string;
  amount: number;
  approvedAt: string;
  /** 渡した時だけ、書込みの瞬間の承認の版も照合する。 */
  approvalRevision?: number | null;
}

/**
 * まだ確定していない承認済みの成果。読む時・書く時・残りを見る時で同じ条件を使う。
 * account は店全体の締め。紹介者を絞らず、asOf（期間の終わり）より後の承認を入れない。
 */
export function unsettledConversionsSql(scope: 'affiliate' | 'account' = 'affiliate'): string {
  const account = scope === 'account';
  return `FROM conversion_events ce
       JOIN affiliates a ON ${account ? '' : 'a.id = ? AND '}a.line_account_id = ? AND a.tenant_id = ?
       JOIN friends f ON f.id = ce.friend_id AND f.line_account_id = a.line_account_id
       JOIN affiliate_reward_calculations calc
         ON calc.conversion_event_id = ce.id
        AND calc.formula IN ('rate', 'fixed')
        AND calc.organization_id = a.tenant_id
        AND calc.line_account_id = a.line_account_id
        AND calc.affiliate_id = a.id
      WHERE (ce.affiliate_id = a.id OR (ce.affiliate_id IS NULL AND ce.affiliate_code = a.code))
        AND COALESCE(ce.approval_status, 'pending') = 'approved'
        AND ce.approved_at IS NOT NULL
        AND (
          COALESCE(a.hold_days, 0) = 0
          OR julianday(ce.approved_at) <= julianday(?, '-' || a.hold_days || ' days')
        )
        ${account ? 'AND julianday(ce.approved_at) <= julianday(?)' : ''}
        AND NOT EXISTS (
          SELECT 1
            FROM affiliate_reward_entries re
           WHERE re.conversion_event_id = ce.id AND re.entry_type = 'credit'
        )`;
}

/** affiliateId を渡さない時は店全体（scope が account の式）の値。 */
export function unsettledConversionBinds(input: { affiliateId?: string; lineAccountId: string; tenantId: string; now: string }): string[] {
  return input.affiliateId === undefined
    ? [input.lineAccountId, input.tenantId, input.now, input.now]
    : [input.affiliateId, input.lineAccountId, input.tenantId, input.now];
}

/**
 * 個別締めと全体締めが共有する「書込み時fence」。
 *
 * 対象を読んでから確定を書くまでの間に、別の接続が承認を取り消したり、
 * 対象を別アカウントへ移したり、先に確定したりできる。読取時の検査だけでは
 * その隙を塞げないため、確定の書込みそのものを条件付きにする:
 *
 * - 明細(credit)のINSERTは `INSERT ... SELECT` で、対象を読む時と同じ式に、
 *   読んだ値との一致を足して照合する。書込みの瞬間に
 *   承認状態・承認時刻・紹介者のtenant/account・友だちのaccount・版の
 *   所属と金額・未確定であることを、すべて満たす行だけを書く。
 * - 締め明細行は、その credit が実際に書けたときだけ書く。
 * - 最後の3文で「書けた件数が想定と違うなら、この確定をまるごと取り消す」。
 *   D1のbatchは1トランザクションなので、部分確定は残らない。
 *
 * 呼出側はbatchの後にheaderの存在を読み、消えていれば `changed` を返す。
 * 途中で失敗した確定は「何も起きなかった」状態になり、操作者は最新の
 * プレビューを取り直してやり直せる。
 */
export function settlementWriteStatements(
  db: D1Database,
  input: {
    tenantId: string;
    lineAccountId: string;
    settlementId: string;
    targets: SettlementWriteTarget[];
    now: string;
    /**
     * 差し引きと返す行。別の締めが先に使っていて1行でも書けなければ、報酬の行もろとも巻き戻す。
     * 個別締めは渡さない（報酬の行だけを見る）。
     */
    carryLines?: CarryLine[];
    /** 保留日数を数える時点。読んだ時と同じ値を渡し、書込みの瞬間にも同じ条件を満たす行だけを書く。 */
    asOf: string;
    /**
     * この紹介者の未確定の成果を全部確定する(個別締め)。書いた後にまだ残っていれば、
     * 見ていない成果が増えたとみて締めごと巻き戻す。
     */
    wholeOf?: { affiliateId: string };
  },
): D1PreparedStatement[] {
  const entryKeyPrefix = `settlement:${input.settlementId}:`;
  const statements: D1PreparedStatement[] = [];
  for (const target of input.targets) {
    const entryId = crypto.randomUUID();
    statements.push(
      db.prepare(
        `INSERT INTO affiliate_reward_entries
           (id, organization_id, line_account_id, affiliate_id, conversion_event_id,
            offer_id, reward_calculation_id, entry_type, amount_minor, currency, status,
            approved_at, payable_at, idempotency_key, created_at)
         SELECT ?, a.tenant_id, a.line_account_id, a.id, ce.id,
                calc.offer_id, calc.id, 'credit', calc.amount_minor, 'JPY', 'settled',
                ce.approved_at, ?, ?, ?
           ${unsettledConversionsSql()}
            AND EXISTS (SELECT 1 FROM affiliate_settlements WHERE id = ?)
            AND calc.id = ?
            AND calc.amount_minor = ?
            AND ce.id = ?
            AND ce.approved_at IS ?
            ${target.approvalRevision == null ? '' : 'AND ce.approval_revision = ?'}`,
      ).bind(
        entryId,
        input.now,
        `${entryKeyPrefix}${target.conversionEventId}`,
        input.now,
        ...unsettledConversionBinds({ ...input, affiliateId: target.affiliateId, now: input.asOf }),
        input.settlementId,
        target.calculationId,
        target.amount,
        target.conversionEventId,
        target.approvedAt,
        ...(target.approvalRevision == null ? [] : [target.approvalRevision]),
      ),
      db.prepare(
        `INSERT INTO affiliate_settlement_lines
           (id, settlement_id, affiliate_id, entry_id, amount_minor, status, created_at)
         SELECT ?, ?, re.affiliate_id, re.id, re.amount_minor, 'included', ?
           FROM affiliate_reward_entries re
          WHERE re.id = ?`,
      ).bind(crypto.randomUUID(), input.settlementId, input.now, entryId),
    );
  }

  // 差し引きと返す行は、報酬の行の直後・巻き戻し文より先に積む。
  // 順序が逆だと、巻き戻しがまだ無い行を数えて締めごと消してしまう。
  const carryLineIds: string[] = [];
  for (const line of input.carryLines ?? []) {
    const { lineId, statement } = carryLineStatement(db, { settlementId: input.settlementId, now: input.now, line });
    carryLineIds.push(lineId);
    statements.push(statement);
  }

  // 巻き戻しの3文。fenceを通らなかった対象が1件でもあれば、この確定で
  // 書いた明細行 → credit → header の順に消す(子から先に消してFKを壊さない)。
  // 述語はいずれも「自分が消す表」を数えないため、途中経過に左右されない。
  // 差し引きと返す行も数える。別締めに先取りされて欠けたら、
  // 報酬行が全部書けていても締めごと消す(部分適用は残らない)。
  const writtenEntries =
    `(SELECT COUNT(*) FROM affiliate_reward_entries re
       WHERE substr(re.idempotency_key, 1, ?) = ?)`;
  const writtenCarries = carryLineIds.length > 0
    ? ` OR (SELECT COUNT(*) FROM affiliate_settlement_lines sl2
             WHERE sl2.settlement_id = ?
               AND sl2.id IN (${sqlIdSet(carryLineIds).sql})) <> ?`
    : '';
  const unseenLeft = input.wholeOf
    ? ` OR EXISTS (SELECT 1 ${unsettledConversionsSql()} AND ROUND(calc.amount_minor) > 0)`
    : '';
  const noLinesLeft =
    `NOT EXISTS (SELECT 1 FROM affiliate_settlement_lines sl WHERE sl.settlement_id = ?)`;
  statements.push(
    db.prepare(
      `DELETE FROM affiliate_settlement_lines
        WHERE settlement_id = ? AND (${writtenEntries} <> ?${writtenCarries}${unseenLeft})`,
    ).bind(
      input.settlementId, entryKeyPrefix.length, entryKeyPrefix, input.targets.length,
      ...(carryLineIds.length > 0 ? [input.settlementId, ...sqlIdSet(carryLineIds).binds, carryLineIds.length] : []),
      ...(input.wholeOf
        ? unsettledConversionBinds({ ...input, affiliateId: input.wholeOf.affiliateId, now: input.asOf })
        : []),
    ),
    db.prepare(
      `DELETE FROM affiliate_reward_entries
        WHERE substr(idempotency_key, 1, ?) = ? AND ${noLinesLeft}`,
    ).bind(entryKeyPrefix.length, entryKeyPrefix, input.settlementId),
    db.prepare(
      `DELETE FROM affiliate_settlements WHERE id = ? AND ${noLinesLeft}`,
    ).bind(input.settlementId, input.settlementId),
  );
  return statements;
}

/** 巻き戻しの3文が走った(=fenceで確定が取り消された)かどうかを読む。 */
export async function settlementSurvived(
  db: D1Database,
  settlementId: string,
): Promise<boolean> {
  const row = await db.prepare(
    `SELECT 1 AS ok FROM affiliate_settlements WHERE id = ?`,
  ).bind(settlementId).first<{ ok: number }>();
  return row !== null;
}

async function settlementEntries(
  db: D1Database,
  affiliateId: string,
  lineAccountId: string,
  tenantId: string,
  now: string,
): Promise<{ affiliateName: string; code: string; entries: SettlementEntry[] } | null> {
  // 呼出側の tenant を盲信せず、紹介者行の所属で厳密に検証する(fail-closed)。
  // 移行で所有tenantを決定済みのため、NULLは曖昧な行として遮断する。
  const affiliate = await db.prepare(
    `SELECT id, name, code
       FROM affiliates
      WHERE id = ? AND line_account_id = ? AND tenant_id = ?`,
  ).bind(affiliateId, lineAccountId, tenantId).first<{ id: string; name: string; code: string }>();
  if (!affiliate) return null;

  const hasRevision = await hasConversionApprovalRevision(db);
  // 締めは承認時の版だけを使う。版が無い承認済み行は対象外にして安全に
  // 止める(現在値での再計算はしない)。版は承認時と移行で作られる。
  const result = await db.prepare(
    `SELECT ce.id AS conversion_event_id,
            calc.offer_id AS offer_id,
            COALESCE(calc.offer_name_snapshot, '成果地点を取得できませんでした') AS offer_name,
            ce.approved_at,
            calc.formula AS calc_formula,
            calc.commission_rate_snapshot AS calc_rate,
            calc.base_amount_snapshot AS calc_base,
            calc.fixed_reward_snapshot AS calc_fixed,
            calc.amount_minor AS calc_amount,
            calc.id AS calculation_id,
            ${hasRevision ? 'ce.approval_revision' : 'NULL'} AS approval_revision
       ${unsettledConversionsSql()}
      ORDER BY ce.approved_at ASC, ce.id ASC`,
  ).bind(...unsettledConversionBinds({ affiliateId, lineAccountId, tenantId, now })).all<{
    conversion_event_id: string;
    offer_id: string | null;
    offer_name: string;
    approved_at: string;
    calc_formula: AffiliateRewardFormula;
    calc_rate: number | null;
    calc_base: number | null;
    calc_fixed: number | null;
    calc_amount: number;
    calculation_id: string;
    approval_revision: number | null;
  }>();

  return {
    affiliateName: affiliate.name,
    code: affiliate.code,
    entries: result.results
      .map((row) => ({
        conversionEventId: row.conversion_event_id,
        offerId: row.offer_id,
        offerName: row.offer_name,
        approvedAt: row.approved_at,
        amount: Math.round(Number(row.calc_amount)),
        formula: row.calc_formula,
        commissionRate: row.calc_rate === null ? null : Number(row.calc_rate),
        baseAmount: row.calc_base === null ? null : Number(row.calc_base),
        fixedReward: row.calc_fixed === null ? null : Math.round(Number(row.calc_fixed)),
        calculationId: row.calculation_id,
        approvalRevision: row.approval_revision === null ? null : Number(row.approval_revision),
      }))
      .filter((entry) => entry.amount > 0),
  };
}

export function affiliatePendingConversionsSubquery(alias = 'a'): string {
  return `(SELECT COUNT(*) FROM conversion_events ce
    JOIN friends f ON f.id = ce.friend_id AND f.line_account_id = ${alias}.line_account_id
   WHERE (ce.affiliate_id = ${alias}.id OR (ce.affiliate_id IS NULL AND ce.affiliate_code = ${alias}.code))
     AND COALESCE(NULLIF(TRIM(ce.approval_status), ''), 'pending') = 'pending')`;
}

export type UpdateAffiliateLifecycleResult =
  | boolean
  | { ok: false; reason: 'archived' }
  | { ok: false; reason: 'pending_conversions'; pendingConversions: number };

export async function getAffiliateArchiveImpact(
  db: D1Database,
  input: { tenantId: string; affiliateId: string; lineAccountId: string; now?: string },
): Promise<AffiliateArchiveImpact | null> {
  const now = input.now ?? new Date().toISOString();
  const row = await db.prepare(
    `SELECT a.id,
            a.name,
            COALESCE(a.lifecycle_status, CASE WHEN a.is_active = 1 THEN 'active' ELSE 'paused' END) AS lifecycle,
            (SELECT COUNT(*) FROM affiliate_links al
              WHERE al.affiliate_id = a.id AND al.line_account_id = a.line_account_id AND al.is_active = 1) AS active_links,
            ${affiliatePendingConversionsSubquery('a')} AS pending_conversions
       FROM affiliates a
      WHERE a.id = ? AND a.tenant_id = ? AND a.line_account_id = ?`,
  ).bind(input.affiliateId, input.tenantId, input.lineAccountId).first<{
    id: string;
    name: string;
    lifecycle: AffiliateLifecycle;
    active_links: number;
    pending_conversions: number;
  }>();
  if (!row) return null;

  const payment = await settlementEntries(db, input.affiliateId, input.lineAccountId, input.tenantId, now);
  const entries = payment?.entries ?? [];
  return {
    affiliateId: row.id,
    affiliateName: row.name,
    lifecycle: row.lifecycle,
    activeLinks: Number(row.active_links),
    unsettledConversions: entries.length,
    unsettledReward: entries.reduce((sum, entry) => sum + entry.amount, 0),
    pendingConversions: Number(row.pending_conversions),
    checkedAt: now,
  };
}

export async function updateAffiliateLifecycle(
  db: D1Database,
  input: {
    tenantId: string;
    affiliateId: string;
    lineAccountId: string;
    lifecycle: Exclude<AffiliateLifecycle, 'active'>;
    requireNoPendingConversions?: boolean;
    now?: string;
  },
): Promise<UpdateAffiliateLifecycleResult> {
  const checkPending = input.lifecycle === 'paused' && input.requireNoPendingConversions === true ? 1 : 0;
  const result = await db.prepare(
    `UPDATE affiliates
        SET is_active = 0,
            lifecycle_status = ?,
            archived_at = CASE WHEN ? = 'archived' THEN ? ELSE archived_at END
      WHERE id = ? AND tenant_id = ? AND line_account_id = ?
        AND (? != 'paused' OR COALESCE(lifecycle_status, 'active') != 'archived')
        AND (? = 0 OR ${affiliatePendingConversionsSubquery('affiliates')} = 0)`,
  ).bind(
    input.lifecycle,
    input.lifecycle,
    input.now ?? new Date().toISOString(),
    input.affiliateId,
    input.tenantId,
    input.lineAccountId,
    input.lifecycle,
    checkPending,
  ).run();
  if ((result.meta.changes ?? 0) > 0) return true;

  const existing = await db.prepare(
    `SELECT COALESCE(a.lifecycle_status, CASE WHEN a.is_active = 1 THEN 'active' ELSE 'paused' END) AS lifecycle,
            ${affiliatePendingConversionsSubquery('a')} AS pending_conversions
       FROM affiliates a
      WHERE a.id = ? AND a.tenant_id = ? AND a.line_account_id = ?`,
  ).bind(input.affiliateId, input.tenantId, input.lineAccountId).first<{
    lifecycle: AffiliateLifecycle;
    pending_conversions: number;
  }>();
  if (!existing) return false;
  if (input.lifecycle === 'paused' && existing.lifecycle === 'archived') {
    return { ok: false, reason: 'archived' };
  }
  if (checkPending === 1) {
    return {
      ok: false,
      reason: 'pending_conversions',
      pendingConversions: Math.max(1, Number(existing.pending_conversions)),
    };
  }
  return false;
}

/** 確定の対象の版。どの成果を・いくらで・どの承認の判断で確定するかが1つでも違えば変わる。 */
async function settlementTargetVersion(
  input: { lineAccountId: string; affiliateId: string }, entries: SettlementEntry[],
): Promise<string> {
  return sha256Hex(JSON.stringify([
    input.lineAccountId, input.affiliateId, 'JPY',
    ...entries
      .map((entry) => [entry.conversionEventId, entry.calculationId, entry.amount, entry.approvedAt, entry.approvalRevision] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
  ]));
}

export async function previewAffiliateSettlement(
  db: D1Database,
  input: { tenantId: string; affiliateId: string; lineAccountId: string; now?: string },
): Promise<SettlementPreviewInternal | null> {
  const now = input.now ?? new Date().toISOString();
  const result = await settlementEntries(db, input.affiliateId, input.lineAccountId, input.tenantId, now);
  if (!result) return null;

  const byOffer = new Map<string, { conversions: number; subtotal: number; amounts: Set<number> }>();
  for (const entry of result.entries) {
    const current = byOffer.get(entry.offerName) ?? { conversions: 0, subtotal: 0, amounts: new Set<number>() };
    current.conversions += 1;
    current.subtotal += entry.amount;
    current.amounts.add(entry.amount);
    byOffer.set(entry.offerName, current);
  }
  const dates = result.entries.map((entry) => entry.approvedAt).sort();
  const amount = result.entries.reduce((sum, entry) => sum + entry.amount, 0);
  return {
    affiliateId: input.affiliateId,
    affiliateName: result.affiliateName,
    code: result.code,
    amount,
    conversionCount: result.entries.length,
    transferRequired: needsTransfer(amount),
    periodFrom: dates[0] ?? null,
    periodTo: now,
    closeDate: null,
    paymentDate: null,
    bankDestination: null,
    breakdown: Array.from(byOffer, ([offerName, value]) => ({
      offerName,
      conversions: value.conversions,
      unitReward: value.amounts.size === 1 ? Array.from(value.amounts)[0] : null,
      subtotal: value.subtotal,
    })),
    targetVersion: await settlementTargetVersion(input, result.entries),
    entries: result.entries,
  };
}

export type ConfirmAffiliateSettlementResult =
  | { kind: 'created' | 'duplicate'; settlementId: string; amount: number; conversionCount: number; closedAt: string; targetVersion: string }
  | { kind: 'not_found' | 'empty' | 'changed' | 'idempotency_conflict' | 'carry_pending' | 'rewards_unsynced' };

const individualSettlementBlockSql = `SELECT CASE
  WHEN EXISTS (SELECT 1 FROM affiliates WHERE id = ? AND tenant_id = ? AND line_account_id = ?
    AND substr(code,1,18)='deleted-affiliate:') THEN 'rewards_unsynced'
  WHEN EXISTS (SELECT 1 FROM (${SETTLEMENT_CARRIES_SQL}) carry WHERE carry.affiliate_id = ?) THEN 'carry_pending'
  WHEN EXISTS (SELECT 1 ${UNSYNCED_REWARDS_SQL} AND credit.affiliate_id = ?) THEN 'rewards_unsynced'
  ELSE NULL END AS reason`;

function individualSettlementBlockBinds(input: { affiliateId: string; tenantId: string; lineAccountId: string }): string[] {
  return [input.affiliateId, input.tenantId, input.lineAccountId,
    input.tenantId, input.lineAccountId, input.affiliateId,
    input.tenantId, input.lineAccountId, input.affiliateId];
}

async function individualSettlementBlock(db: D1Database, input: { affiliateId: string; tenantId: string; lineAccountId: string }) {
  const row = await db.prepare(individualSettlementBlockSql).bind(...individualSettlementBlockBinds(input))
    .first<{ reason: 'carry_pending' | 'rewards_unsynced' | null }>();
  return row?.reason ?? null;
}

export async function confirmAffiliateSettlement(
  db: D1Database,
  input: {
    tenantId: string;
    lineAccountId: string;
    affiliateId: string;
    actorId: string;
    idempotencyKey: string;
    expectedAmount: number;
    /** 画面で見ていた対象の版。書き込む時の対象と違えば何も確定しない。 */
    expectedTargetVersion: string;
    now?: string;
  },
): Promise<ConfirmAffiliateSettlementResult> {
  const now = input.now ?? new Date().toISOString();
  const preview = await previewAffiliateSettlement(db, {
    tenantId: input.tenantId,
    affiliateId: input.affiliateId,
    lineAccountId: input.lineAccountId,
    now,
  });
  // 対象より後に読む。対象を読む前に済んだ確定は、必ずここで見つかる。
  const existing = await findSettledByKey(db, input);
  if (existing) return existing;

  const blocked = await individualSettlementBlock(db, input);
  if (blocked) return { kind: blocked };
  if (!preview) return { kind: 'not_found' };
  if (preview.entries.length === 0) return { kind: 'empty' };
  if (preview.targetVersion !== input.expectedTargetVersion || preview.amount !== input.expectedAmount) return { kind: 'changed' };

  const settlementId = crypto.randomUUID();
  const statements: D1PreparedStatement[] = [
    db.prepare(
      `INSERT INTO affiliate_settlements
         (id, organization_id, line_account_id, affiliate_id, period_from, period_to,
          timezone, currency, total_amount_minor, state, closed_by, version,
          idempotency_key, closed_at, created_at, request_fingerprint)
       SELECT ?, ?, ?, ?, ?, ?, 'Asia/Tokyo', 'JPY', ?, 'partial', ?, 1, ?, ?, ?, ?
        WHERE (${individualSettlementBlockSql}) IS NULL`,
    ).bind(
      settlementId,
      input.tenantId,
      input.lineAccountId,
      input.affiliateId,
      preview.periodFrom ?? now,
      preview.periodTo,
      preview.amount,
      input.actorId,
      input.idempotencyKey,
      now,
      now,
      preview.targetVersion,
      ...individualSettlementBlockBinds(input),
    ),
  ];

  // 版は承認時と移行で作り済みのため、ここでは紐付けるだけ(作らない)。
  // 書込みは fence 付き(承認状態・承認時刻・所属・版・未確定を書込みの
  // 瞬間に照合)。1件でも通らなければこの確定はまるごと巻き戻る。
  statements.push(...settlementWriteStatements(db, {
    tenantId: input.tenantId,
    lineAccountId: input.lineAccountId,
    settlementId,
    now,
    targets: preview.entries.map((entry) => ({
      conversionEventId: entry.conversionEventId,
      affiliateId: input.affiliateId,
      calculationId: entry.calculationId,
      amount: entry.amount,
      approvedAt: entry.approvedAt,
      approvalRevision: entry.approvalRevision,
    })),
    asOf: now,
    wholeOf: { affiliateId: input.affiliateId },
  }));

  try {
    await db.batch(statements);
  } catch (error) {
    // 並行する確定が先に書いた場合は、書けた方の記録を読んで返す。
    if (!/UNIQUE|constraint|busy|locked/i.test(error instanceof Error ? error.message : String(error))) throw error;
    const winner = await findSettledByKey(db, input);
    if (winner) return winner;
    // 同じキーで勝者が無いのに書けなかった(別キーで対象が確定済み等)。
    // 読み直して対象の有無で安全に止める。
    const retry = await previewAffiliateSettlement(db, {
      tenantId: input.tenantId,
      affiliateId: input.affiliateId,
      lineAccountId: input.lineAccountId,
      now,
    });
    if (!retry || retry.entries.length === 0) return { kind: 'empty' };
    return { kind: 'changed' };
  }
  // fenceが1件でも落ちていれば、この確定は同じトランザクションで巻き戻り
  // headerごと消えている。金額を保証できないので確定にはしない。
  if (!await settlementSurvived(db, settlementId)) return { kind: await individualSettlementBlock(db, input) ?? 'changed' };
  return {
    kind: 'created',
    settlementId,
    amount: preview.amount,
    conversionCount: preview.entries.length,
    closedAt: now,
    targetVersion: preview.targetVersion,
  };
}

/**
 * 同じ再実行キーで済んだ確定を探す。1つのキーで確定できるのは1回だけなので、
 * 送ってきた対象の版が違っても、書けた記録の額・件数・版を「済んでいた」として返す。
 * 別の紹介者(または期間の締め)のキーだった時だけ、取り違えとして断る。
 */
async function findSettledByKey(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; affiliateId: string; idempotencyKey: string },
): Promise<ConfirmAffiliateSettlementResult | null> {
  const row = await db.prepare(
    `SELECT id, affiliate_id, total_amount_minor, closed_at, request_fingerprint,
            (SELECT COUNT(*) FROM affiliate_settlement_lines sl WHERE sl.settlement_id = affiliate_settlements.id AND ${conversionLineSql('sl')}) AS line_count
       FROM affiliate_settlements
      WHERE organization_id = ? AND line_account_id = ? AND idempotency_key = ?`,
  ).bind(input.tenantId, input.lineAccountId, input.idempotencyKey).first<{
    id: string;
    affiliate_id: string | null;
    total_amount_minor: number;
    closed_at: string;
    request_fingerprint: string;
    line_count: number;
  }>();
  if (!row) return null;
  if (row.affiliate_id !== input.affiliateId) return { kind: 'idempotency_conflict' };
  return {
    kind: 'duplicate',
    settlementId: row.id,
    amount: Number(row.total_amount_minor),
    conversionCount: Number(row.line_count),
    closedAt: row.closed_at,
    targetVersion: row.request_fingerprint,
  };
}
