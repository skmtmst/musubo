/**
 * その人に振り込む物があるか。差し引きと返す分で0円になった人は、締めの行と明細だけを残し、振込先も振込の行も要らない。
 * 見込み・1件ずつの確定・締めの再開・振込データ・確定の記録は、必ずこの関数で決める。画面はその結果（transferRequired）を使う。
 */
export const needsTransfer = (amount: number): boolean => amount > 0;

/** 締めの行を人ごとに足し、振り込む物がある人の行だけを残す。payeeCount は振込の数（同じ人の行は1つに数える）。 */
export function transferLines<T extends { affiliate_id: string; amount_minor: number }>(lines: T[]): { lines: T[]; payeeCount: number; totalAmount: number } {
  const totals = new Map<string, number>();
  for (const line of lines) totals.set(line.affiliate_id, (totals.get(line.affiliate_id) ?? 0) + Number(line.amount_minor));
  const payees = [...totals].filter(([, amount]) => needsTransfer(amount));
  const ids = new Set(payees.map(([id]) => id));
  return { lines: lines.filter((line) => ids.has(line.affiliate_id)), payeeCount: ids.size, totalAmount: payees.reduce((sum, [, amount]) => sum + amount, 0) };
}
