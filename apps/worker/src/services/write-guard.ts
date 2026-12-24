import type { WriteCondition } from '@line-crm/db';

/**
 * 呼び出し元の条件を、書く文の末尾に付ける形にする。条件が無ければ文にも値にも何も足さない。
 * 値に番号（?1 など）を振る文では、使い終わった番号 lastNumber を渡し、続きの番号を振る。
 */
export function guardSuffix(guard: WriteCondition | undefined, lastNumber?: number): WriteCondition {
  if (!guard) return { sql: '', binds: [] };
  let number = lastNumber ?? 0;
  const sql = lastNumber === undefined ? guard.sql : guard.sql.replace(/\?/g, () => `?${++number}`);
  return { sql: ` AND (${sql})`, binds: guard.binds };
}
