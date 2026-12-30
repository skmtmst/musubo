/** 個人情報を消去済みの紹介者に付ける識別接頭辞。口座情報も消去済みのため、自動振込の対象から除外する。 */
export const DELETED_AFFILIATE_CODE_PREFIX = 'deleted-affiliate:';

export const isDeletedAffiliateCode = (code: string | null | undefined): boolean =>
  Boolean(code?.startsWith(DELETED_AFFILIATE_CODE_PREFIX));

export function deletedAffiliateCondition(alias: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) {
    throw new Error(`Invalid SQL alias: ${alias}`);
  }
  return `substr(${alias}.code, 1, ${DELETED_AFFILIATE_CODE_PREFIX.length}) = '${DELETED_AFFILIATE_CODE_PREFIX}'`;
}

/**
 * その人に振り込む物があるか。差し引きと返す分で0円になった人は、締めの行と明細だけを残し、振込先も振込の行も要らない。
 * 見込み・1件ずつの確定・締めの再開・振込データ・確定の記録は、必ずこの関数で決める。画面はその結果（transferRequired）を使う。
 */
export const needsTransfer = (amount: number): boolean => amount > 0;

/** 締めの行を人ごとに足し、振り込む物がある人の行だけを残す。payeeCount は振込の数（同じ人の行は1つに数える）。amounts は人ごとの振込額。 */
export function transferLines<T extends { affiliate_id: string; amount_minor: number }>(lines: T[]): { lines: T[]; payeeCount: number; totalAmount: number; amounts: Record<string, number> } {
  const totals = new Map<string, number>();
  for (const line of lines) totals.set(line.affiliate_id, (totals.get(line.affiliate_id) ?? 0) + Number(line.amount_minor));
  const payees = [...totals].filter(([, amount]) => needsTransfer(amount));
  const ids = new Set(payees.map(([id]) => id));
  return { lines: lines.filter((line) => ids.has(line.affiliate_id)), payeeCount: ids.size, totalAmount: payees.reduce((sum, [, amount]) => sum + amount, 0), amounts: Object.fromEntries(payees) };
}

const included = (settlement: string) => `FROM affiliate_settlement_lines l WHERE l.settlement_id = ${settlement} AND l.status = 'included'`;
const ofBatch = (batch: string) => `FROM affiliate_payout_batch_lines l WHERE l.batch_id = ${batch}`;
const OWNER = 'COALESCE(l.affiliate_id, l.affiliate_id_history)';
export const isDeletedOwnerSql = (owner: string) =>
  `NOT EXISTS (SELECT 1 FROM affiliates a WHERE a.id = ${owner} AND NOT (${deletedAffiliateCondition('a')}))`;
const liveIncluded = (settlement: string) => `${included(settlement)} AND NOT ${isDeletedOwnerSql(OWNER)}`;
const unbatchedDeletedIncluded = (settlement: string) => `${included(settlement)} AND ${isDeletedOwnerSql(OWNER)} AND NOT EXISTS (SELECT 1 FROM affiliate_payout_batch_lines bl JOIN affiliate_payout_batches pb ON pb.id=bl.batch_id WHERE pb.settlement_id=${settlement} AND COALESCE(bl.affiliate_id,bl.affiliate_id_history)=${OWNER})`;
/** 受け取りの証拠がない旧書き出しも、振込済みかもしれない側に倒す。 */
export const payoutPossiblyReceivedSql = (batch: string) => `(EXISTS(SELECT 1 FROM affiliate_payout_results pr WHERE pr.batch_id=${batch}.id AND pr.result IN ('paid','failed','returned')) OR (${batch}.state IN ('exported','imported') AND (
 EXISTS(SELECT 1 FROM audit_events ev WHERE ev.target_id=${batch}.id AND ev.action='affiliate.payout.received' AND ev.result='success')
 OR NOT EXISTS(SELECT 1 FROM audit_events ev WHERE ev.target_id=${batch}.id AND ev.action='affiliate.payout.prepared' AND ev.result='success'))))`;
/** 除外後に受け取ったCSVを、その人も含まれていた証拠にはしない。実際の振込結果は優先する。 */
export const payoutOwnerPossiblyReceivedSql = (batch: string, owner: string) => `(EXISTS(SELECT 1 FROM affiliate_payout_results pr WHERE pr.batch_id=${batch}.id AND COALESCE(pr.affiliate_id,pr.affiliate_id_history)=${owner}) OR (${payoutPossiblyReceivedSql(batch)} AND NOT EXISTS(SELECT 1 FROM audit_events ev,json_each(ev.after_json) person WHERE ev.target_id=${batch}.id AND ev.action='affiliate.payout.manual_settlement' AND ev.result='success' AND person.value=${owner})))`;
const deletedIncluded = (settlement: string) => `${included(settlement)} AND ${isDeletedOwnerSql(OWNER)} AND NOT EXISTS (SELECT 1 FROM affiliate_payout_batch_lines bl JOIN affiliate_payout_batches pb ON pb.id=bl.batch_id WHERE pb.settlement_id=${settlement} AND COALESCE(bl.affiliate_id,bl.affiliate_id_history)=${OWNER} AND ${payoutOwnerPossiblyReceivedSql('pb',OWNER)})`;
/** 銀行用CSVの除外対象となる削除済みの紹介者（支払額がプラスの人）の件数と合計額。 */
export const excludedDeletedPayeeCountSql = (settlement: string) =>
  `(SELECT COUNT(*) FROM (SELECT 1 ${deletedIncluded(settlement)} GROUP BY ${OWNER} HAVING SUM(l.amount_minor) > 0))`;
export const excludedDeletedAmountSql = (settlement: string) =>
  `COALESCE((SELECT SUM(amount) FROM (SELECT SUM(l.amount_minor) AS amount ${deletedIncluded(settlement)} GROUP BY ${OWNER} HAVING SUM(l.amount_minor) > 0)), 0)`;
/** 銀行用CSVの1行を分ける列。紹介者と、この列が全部同じ行だけを1行に足す。 */
export const TRANSFER_ACCOUNT_COLUMNS = 'bank_code, bank_name, branch_code, branch_name, account_type, account_number_encrypted, account_last4, account_holder_name';
/** 人ごとに足した額。0円の人は、行があっても無くても同じに扱う。 */
const peopleSql = (from: string) => `SELECT ${OWNER} AS person, SUM(l.amount_minor) AS amount ${from} GROUP BY 1 HAVING SUM(l.amount_minor) <> 0`;

/** 締めの合計・締めの行の合計・（振込額＋削除済み紹介者の除外額）の合計が、1円も違わないか。 */
export const settlementAmountsAgree = (
  settlementTotal: number,
  lines: Array<{ amount_minor: number }>,
  accountedTotal: number,
): boolean =>
  settlementTotal === accountedTotal && lines.reduce((sum, line) => sum + Number(line.amount_minor), 0) === accountedTotal;

/** 振込データを書く瞬間に、締め `s` の合計・行の合計・振込対象と除外対象それぞれの人ごとの額が、確かめた時のままか。 */
export const SETTLEMENT_AMOUNTS_UNCHANGED_SQL = `s.total_amount_minor = ?
        AND (SELECT SUM(l.amount_minor) ${included('s.id')}) = ?
        AND NOT EXISTS (${peopleSql(liveIncluded('s.id'))} EXCEPT SELECT key, value FROM json_each(?))
        AND NOT EXISTS (SELECT key, value FROM json_each(?) EXCEPT ${peopleSql(liveIncluded('s.id'))})
        AND NOT EXISTS (${peopleSql(deletedIncluded('s.id'))} EXCEPT SELECT key, value FROM json_each(?))
        AND NOT EXISTS (SELECT key, value FROM json_each(?) EXCEPT ${peopleSql(deletedIncluded('s.id'))})`;
export const settlementAmountsUnchangedBinds = (
  transfers: { totalAmount: number; amounts: Record<string, number> },
  excluded: { totalAmount: number; amounts: Record<string, number> } = { totalAmount: 0, amounts: {} },
) => {
  const settlementTotal = transfers.totalAmount + excluded.totalAmount;
  const liveJson = JSON.stringify(transfers.amounts);
  const excludedJson = JSON.stringify(excluded.amounts);
  return [settlementTotal, settlementTotal, liveJson, liveJson, excludedJson, excludedJson];
};

/** CSVに出る1行（人と口座の組）ごとに見て、口座が2つ以上ある人も、マイナスの行も無いか。1人1行なので、0円の行は振込なしの人だけ。 */
const transferRowsPayableSql = (batch: string) => `NOT EXISTS (
            SELECT 1 FROM (SELECT ${OWNER} AS person, SUM(l.amount_minor) AS amount ${ofBatch(batch)} GROUP BY ${OWNER}, ${TRANSFER_ACCOUNT_COLUMNS})
             GROUP BY person HAVING COUNT(*) > 1 OR MIN(amount) < 0)`;

const settlementHeaderTotalSql = (b: string) => `(SELECT s.total_amount_minor FROM affiliate_settlements s
             WHERE s.id = ${b}.settlement_id AND s.organization_id = ${b}.organization_id AND s.line_account_id = ${b}.line_account_id)`;

/**
 * 受け取り済みの削除済み紹介者は振込データの控えに残す。（振込データの合計＋行にいない削除済み紹介者の額）が元の締めの合計・行の合計と1円も違わず、
 * CSVに出る行が1人1行でマイナスも無いか。作った直後・書き出す前・書き出し済みにする文が、必ずこの式で決める。`b` は振込データの表の名前。
 */
export const batchAmountsAgreeSql = (b: string) => `( ${settlementHeaderTotalSql(b)} = (SELECT SUM(l.amount_minor) ${included(`${b}.settlement_id`)})
          AND ${b}.total_amount_minor + COALESCE((SELECT SUM(amount) FROM (SELECT SUM(l.amount_minor) AS amount ${unbatchedDeletedIncluded(`${b}.settlement_id`)} GROUP BY ${OWNER} HAVING SUM(l.amount_minor)>0)),0) = ${settlementHeaderTotalSql(b)}
          AND ${b}.total_amount_minor = COALESCE((SELECT SUM(l.amount_minor) ${ofBatch(`${b}.id`)}), 0)
          AND NOT EXISTS (${peopleSql(`${included(`${b}.settlement_id`)} AND EXISTS(SELECT 1 FROM affiliate_payout_batch_lines bl WHERE bl.batch_id=${b}.id AND COALESCE(bl.affiliate_id,bl.affiliate_id_history)=${OWNER})`)} EXCEPT ${peopleSql(ofBatch(`${b}.id`))})
          AND NOT EXISTS (${peopleSql(ofBatch(`${b}.id`))} EXCEPT ${peopleSql(`${included(`${b}.settlement_id`)} AND EXISTS(SELECT 1 FROM affiliate_payout_batch_lines bl WHERE bl.batch_id=${b}.id AND COALESCE(bl.affiliate_id,bl.affiliate_id_history)=${OWNER})`)})
          AND ${transferRowsPayableSql(`${b}.id`)})`;

/** 振込データに記録された人の数。line_count が行の数で入っている場合も、人ごとに数え直す。 */
export const batchPayeeCountSql = (b: string) =>
  `(SELECT COUNT(*) FROM (SELECT 1 ${ofBatch(`${b}.id`)} GROUP BY ${OWNER} HAVING SUM(l.amount_minor) > 0))`;

/** 作り直す銀行用CSVの内訳。保管する振込データの合計とは分けて返す。 */
export const batchCsvPayeeCountSql = (batch: string) => `(SELECT COUNT(*) FROM (SELECT 1 ${ofBatch(batch)} AND NOT ${isDeletedOwnerSql(OWNER)} GROUP BY ${OWNER} HAVING SUM(l.amount_minor)>0))`;
export const batchCsvAmountSql = (batch: string) => `(SELECT COALESCE(SUM(l.amount_minor),0) ${ofBatch(batch)} AND NOT ${isDeletedOwnerSql(OWNER)})`;
