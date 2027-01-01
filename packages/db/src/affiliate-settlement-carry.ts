/**
 * 締めた後の取り消しを、次からの締めで差し引き、認め直された分を返す計算。
 *
 * 1つの取り消しごとに「引くべき額 − 引いた額」を出す。プラスなら差し引き、マイナスなら返す。
 * 引くべき額は、確定が有効なら0円、取り消し済みなら元の額。引いた額は締めの行の合計。
 * 見込み・締め・書く瞬間の照合は、どれもこの1つの式を使う。
 */

/** 差し引きと返す分の元になった行。種類と番号の組で持ち、締めの行のどの列に入るかを決める。 */
export interface CarrySource { kind: 'entry'; id: string }

export interface SettlementCarry {
  source: CarrySource;
  affiliateId: string;
  affiliateName: string;
  affiliateCode: string;
  bankProfileRegistered: boolean;
  /** 残り。プラスは差し引く額、マイナスは返す額。0の行は出さない。 */
  left: number;
  /** 前に一度返している。返す行は1つの取り消しに1回しか書けない。 */
  returnedBefore: boolean;
  closeKey: string;
}

/** 返す行の番号の頭。元の台帳の行が消えても、成果の行と見分けられる。 */
const RETURN_LINE_PREFIX = 'return:';

/** 締めの行が、差し引いた分を返す行か。金額だけでは成果の行と見分けられない。 */
export const isReturnLineSql = (alias: string) =>
  `substr(${alias}.id, 1, ${RETURN_LINE_PREFIX.length}) = '${RETURN_LINE_PREFIX}'`;

/** 締めの行が、成果の報酬か。差し引きと返す行を除く。 */
export const conversionLineSql = (alias: string) => `${alias}.amount_minor > 0 AND NOT ${isReturnLineSql(alias)}`;

/**
 * 差し引くのは、締めの明細に入った確定の取り消しだけ。払う約束をしていない分は引かない。
 * だれから引くかは台帳の行が持つので、成果の紹介者が外れていても変わらない。
 */
const carriesSql = (scope: string) => `SELECT u.*,
            'entry:' || u.id || ':' || u.affiliate_id || ':' || u.left_amount || ':' || u.created_at AS close_key
       FROM (SELECT d.id, d.affiliate_id, d.created_at,
            CAST(ROUND(CASE
              WHEN EXISTS (
                SELECT 1 FROM affiliate_reward_entries c
                 WHERE c.conversion_event_id = d.conversion_event_id AND c.entry_type = 'credit'
                   AND c.status <> 'reversed'
              ) THEN 0
              WHEN EXISTS (
                SELECT 1 FROM affiliate_reward_entries c
                  JOIN affiliate_settlement_lines closed ON closed.entry_id = c.id AND closed.status = 'included'
                 WHERE c.conversion_event_id = d.conversion_event_id AND c.entry_type = 'credit'
                   AND c.affiliate_id = d.affiliate_id
              ) THEN d.amount_minor
              ELSE 0 END + COALESCE(SUM(sl.amount_minor), 0)) AS INTEGER) AS left_amount,
            COALESCE(MAX(sl.amount_minor >= 0), 0) AS returned_before
       FROM affiliate_reward_entries d
       LEFT JOIN affiliate_settlement_lines sl
         ON sl.entry_id = d.id AND sl.status = 'included'
      WHERE d.entry_type = 'debit' AND ${scope}
      GROUP BY d.id) u
      WHERE u.left_amount <> 0`;

/** 店の中の、差し引きか返す分が残る取り消し。`?` は組織と店。 */
export const SETTLEMENT_CARRIES_SQL = carriesSql('d.organization_id = ? AND d.line_account_id = ?');

/** 古い取り消しから順に返す。台帳が無い環境（移行前）では空を返して、既存の表示を壊さない。 */
export async function settlementCarries(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string },
): Promise<SettlementCarry[]> {
  const tables = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('affiliate_reward_entries','affiliate_settlement_lines')",
  ).all<{ name: string }>();
  if (tables.results.length < 2) return [];
  const rows = await db.prepare(
    `SELECT v.*, a.name, a.code, EXISTS (
              SELECT 1 FROM affiliate_bank_profiles bp
               WHERE bp.affiliate_id = v.affiliate_id AND bp.organization_id = ? AND bp.line_account_id = ?
            ) AS bank_registered
       FROM (${SETTLEMENT_CARRIES_SQL}) v
       LEFT JOIN affiliates a ON a.id = v.affiliate_id
      ORDER BY v.created_at, v.id`,
  ).bind(input.tenantId, input.lineAccountId, input.tenantId, input.lineAccountId).all<{
    id: string; affiliate_id: string; name: string | null; code: string | null; bank_registered: number;
    left_amount: number; returned_before: number; close_key: string;
  }>();
  return rows.results.map((row) => ({
    source: { kind: 'entry', id: row.id },
    affiliateId: row.affiliate_id,
    affiliateName: row.name ?? '',
    affiliateCode: row.code ?? '',
    bankProfileRegistered: Boolean(row.bank_registered),
    left: Number(row.left_amount),
    returnedBefore: Boolean(row.returned_before),
    closeKey: row.close_key,
  }));
}

/** 締めに書く、差し引き（負）か返す分（正）の行。 */
export interface CarryLine { source: CarrySource; affiliateId: string; amount: number }

export interface CarryPlan {
  /** 紹介者ごとの今回の差し引きと、返す額。 */
  perAffiliate: Map<string, { deduction: number; returned: number }>;
  lines: CarryLine[];
  totalDeduction: number;
  totalReturned: number;
  /** 今回引ききれず次回へ繰り越す分。 */
  carried: { count: number; amount: number };
}

/**
 * 今回の報酬と返す分の合計へ、古い取り消しから充てる計画。見込みと締めはこの同じ計画から作る。
 * 合計を超える取り消しは合計の分だけ引き、残りは繰り越す（マイナスの振込はしない）。
 * 成果が1件も無い人でも、返す分があれば締めに入れる。
 */
export function planSettlementCarries(grossByAffiliate: Map<string, number>, carries: SettlementCarry[]): CarryPlan {
  const plan: CarryPlan = {
    perAffiliate: new Map(), lines: [], totalDeduction: 0, totalReturned: 0, carried: { count: 0, amount: 0 },
  };
  const rest = new Map(grossByAffiliate);
  const totals = (affiliateId: string) => {
    const current = plan.perAffiliate.get(affiliateId) ?? { deduction: 0, returned: 0 };
    plan.perAffiliate.set(affiliateId, current);
    return current;
  };
  for (const { source, affiliateId, left } of carries) {
    if (left >= 0) continue;
    plan.lines.push({ source, affiliateId, amount: -left });
    totals(affiliateId).returned -= left;
    plan.totalReturned -= left;
    rest.set(affiliateId, (rest.get(affiliateId) ?? 0) - left);
  }
  for (const { source, affiliateId, left } of carries) {
    if (left <= 0) continue;
    const available = rest.get(affiliateId) ?? 0;
    const use = Math.min(available, left);
    if (use > 0) {
      plan.lines.push({ source, affiliateId, amount: -use });
      totals(affiliateId).deduction += use;
      plan.totalDeduction += use;
      rest.set(affiliateId, available - use);
    }
    if (left > use) {
      plan.carried.count += 1;
      plan.carried.amount += left - use;
    }
  }
  return plan;
}

/**
 * 差し引きか返す分を、締めの行に書く文。書く瞬間の残りを超えない時だけ書く。
 * 別の締めが先に使っていれば0行になり、件数の照合で締めごと巻き戻る。
 */
export function carryLineStatement(
  db: D1Database,
  input: { settlementId: string; now: string; line: CarryLine },
): { lineId: string; statement: D1PreparedStatement } {
  const { settlementId, now, line } = input;
  const lineId = `${line.amount > 0 ? RETURN_LINE_PREFIX : ''}${crypto.randomUUID()}`;
  return {
    lineId,
    statement: db.prepare(
      `INSERT INTO affiliate_settlement_lines
         (id, settlement_id, affiliate_id, entry_id, amount_minor, status, created_at)
       SELECT ?, ?, v.affiliate_id, v.id, ?, 'included', ?
         FROM (${carriesSql('d.id = ?')}) v
        WHERE v.affiliate_id = ? AND ${line.amount > 0 ? 'v.left_amount <= ?' : 'v.left_amount >= ?'}
          AND EXISTS (SELECT 1 FROM affiliate_settlements WHERE id = ?)`,
    ).bind(lineId, settlementId, line.amount, now, line.source.id, line.affiliateId, -line.amount, settlementId),
  };
}

/**
 * 認め直すと2回目の返しが要る成果か。`event` は成果の番号を指す式。
 * 返す行は1つの取り消しに1回しか書けないので、承認を変える文の中でこれを断る。
 */
export const secondReturnNeededSql = (event: string) => `EXISTS (
          SELECT 1 FROM affiliate_reward_entries d
            JOIN affiliate_settlement_lines sl ON sl.entry_id = d.id AND sl.status = 'included'
           WHERE d.conversion_event_id = ${event} AND d.entry_type = 'debit'
           GROUP BY d.id
          HAVING SUM(sl.amount_minor) < 0 AND MAX(sl.amount_minor) >= 0)`;

/** 認め直しを断った時に、手で払ってもらう額。2回目の返しが要らなければ null。 */
export async function secondReturnAmount(db: D1Database, eventId: string): Promise<number | null> {
  const row = await db.prepare(
    `SELECT -SUM(sl.amount_minor) AS amount
       FROM affiliate_reward_entries d
       JOIN affiliate_settlement_lines sl ON sl.entry_id = d.id AND sl.status = 'included'
      WHERE d.conversion_event_id = ? AND d.entry_type = 'debit' AND ${secondReturnNeededSql('d.conversion_event_id')}`,
  ).bind(eventId).first<{ amount: number | null }>();
  return row?.amount == null ? null : Number(row.amount);
}

/** 1つの確定で返した分が、元は何月の締めで差し引かれたか。日本時間の YYYY-MM を古い順に返す。 */
export async function returnedDeductionMonths(
  db: D1Database,
  input: { settlementId: string; affiliateId: string },
): Promise<string[]> {
  const rows = await db.prepare(
    `SELECT DISTINCT strftime('%Y-%m', s.period_to, '+9 hours') AS month
       FROM affiliate_settlement_lines sl
       JOIN affiliate_settlement_lines used ON used.entry_id = sl.entry_id AND used.amount_minor < 0 AND used.status = 'included'
       JOIN affiliate_settlements s ON s.id = used.settlement_id
      WHERE sl.settlement_id = ? AND sl.affiliate_id = ? AND sl.status = 'included' AND ${isReturnLineSql('sl')}
        AND used.created_at < sl.created_at
      ORDER BY month`,
  ).bind(input.settlementId, input.affiliateId).all<{ month: string | null }>();
  return rows.results.flatMap((row) => row.month ? [row.month] : []);
}
