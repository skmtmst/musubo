import { dbTableExists } from '../utils.js';

/** 取消済みの付与の山で使われていた分を、引き直し先の山と量。逆向きの行の metadata.lotCharges に残す。 */
export interface LotCharge { lotId: string; amount: number }

/** 読んだ値が変わっていて書けなかった時に、読み直して組み直す回数の上限。 */
export const LOT_PLAN_TRIES = 5;

interface LotRow {
  ledger_entry_id: string;
  program_id: string;
  beneficiary_key: string;
  original_amount: number;
  remaining_amount: number;
  status: string;
}

interface LotState {
  id: string;
  programId: string;
  beneficiaryKey: string;
  original: number;
  readRemaining: number;
  readStatus: string;
  remaining: number;
  status: string;
}

interface RowState {
  id: string;
  readToken: string | null;
  metadata: Record<string, unknown>;
  changed: boolean;
}

/** 条件の SQL と、その値。 */
export interface SqlPart { sql: string; binds: unknown[] }

/** 引き直す順。手の調整の減算と同じく期限の近い順で、期限切れの山も含める（台帳と山の合計をそろえるため）。 */
const CHARGE_ORDER_SQL = `CASE WHEN expires_at IS NULL THEN 1 ELSE 0 END, julianday(expires_at), julianday(available_at), ledger_entry_id`;
const METADATA_SQL = (column: string) => `CASE WHEN json_valid(${column}) THEN ${column} ELSE '{}' END`;

const parse = (metadata: string | null): Record<string, unknown> => {
  if (!metadata) return {};
  try { const value = JSON.parse(metadata) as unknown; return value && typeof value === 'object' ? value as Record<string, unknown> : {}; }
  catch { return {}; }
};

const listOf = (value: unknown): LotCharge[] => (Array.isArray(value) ? value : [])
  .filter((item): item is LotCharge => Boolean(item) && typeof (item as LotCharge).lotId === 'string'
    && Number.isSafeInteger((item as LotCharge).amount) && (item as LotCharge).amount > 0);

const amountOf = (value: unknown): number => (Number.isSafeInteger(value) && (value as number) > 0 ? value as number : 0);

/**
 * 山と逆向きの行の書き換えを、読んだ時の値と照らしてまとめて書く計画。
 * 読んだ後に別の処理が山や記録を動かしていたら、guard() が偽になり、計画の文は1件も書かれない。
 * 呼び出し側は自分の行の書き込みにも guard() を足し、書けなかったら読み直して組み直す。
 * 山の書き換えは何件でも1文にまとめる（D1 の文の数と値の数の上限に当たらないように）。
 */
class LotPlan {
  private readonly lots = new Map<string, LotState>();
  private readonly rows = new Map<string, RowState>();

  constructor(private readonly db: D1Database) {}

  remember(row: LotRow): LotState {
    const known = this.lots.get(row.ledger_entry_id);
    if (known) return known;
    const state: LotState = {
      id: row.ledger_entry_id, programId: row.program_id, beneficiaryKey: row.beneficiary_key, original: row.original_amount,
      readRemaining: row.remaining_amount, readStatus: row.status, remaining: row.remaining_amount, status: row.status,
    };
    this.lots.set(state.id, state);
    return state;
  }

  async lot(id: string): Promise<LotState | null> {
    const known = this.lots.get(id);
    if (known) return known;
    const row = await this.db.prepare(
      `SELECT ledger_entry_id, program_id, beneficiary_key, original_amount, remaining_amount, status
         FROM mileage_grant_lots WHERE ledger_entry_id = ?`,
    ).bind(id).first<LotRow>();
    return row ? this.remember(row) : null;
  }

  /** その付与の取消の逆向きの行。 */
  async reversalOf(lotId: string): Promise<RowState | null> {
    const row = await this.db.prepare(
      `SELECT id, metadata FROM mileage_ledger WHERE reverses_entry_id = ? AND amount < 0`,
    ).bind(lotId).first<{ id: string; metadata: string | null }>();
    if (!row) return null;
    const known = this.rows.get(row.id);
    if (known) return known;
    const metadata = parse(row.metadata);
    const state: RowState = {
      id: row.id, metadata, changed: false,
      readToken: typeof metadata.lotReturnToken === 'string' ? metadata.lotReturnToken : null,
    };
    this.rows.set(row.id, state);
    return state;
  }

  take(lot: LotState, amount: number): void {
    lot.remaining -= amount;
    if (lot.remaining === 0) lot.status = 'exhausted';
  }

  give(lot: LotState, amount: number): void {
    lot.remaining += amount;
    if (amount > 0) lot.status = 'available';
  }

  close(lot: LotState): void {
    lot.remaining = 0;
    lot.status = 'void';
  }

  touch(row: RowState): void {
    row.changed = true;
  }

  private changedLots(): LotState[] {
    return [...this.lots.values()].filter((lot) => lot.remaining !== lot.readRemaining || lot.status !== lot.readStatus);
  }

  private changedRows(): RowState[] {
    return [...this.rows.values()].filter((row) => row.changed);
  }

  /** 書き換える山と行が、読んだ時のままであること。 */
  guard(): SqlPart {
    const lots = this.changedLots().map((lot) => ({ id: lot.id, r: lot.readRemaining, s: lot.readStatus }));
    const rows = this.changedRows().map((row) => ({ id: row.id, t: row.readToken }));
    return {
      sql: `NOT EXISTS (SELECT 1 FROM json_each(?) AS seen_lot
              LEFT JOIN mileage_grant_lots AS now_lot ON now_lot.ledger_entry_id = json_extract(seen_lot.value, '$.id')
             WHERE now_lot.ledger_entry_id IS NULL
                OR now_lot.remaining_amount IS NOT json_extract(seen_lot.value, '$.r')
                OR now_lot.status IS NOT json_extract(seen_lot.value, '$.s'))
        AND NOT EXISTS (SELECT 1 FROM json_each(?) AS seen_row
              LEFT JOIN mileage_ledger AS now_row ON now_row.id = json_extract(seen_row.value, '$.id')
             WHERE now_row.id IS NULL
                OR json_extract(${METADATA_SQL('now_row.metadata')}, '$.lotReturnToken') IS NOT json_extract(seen_row.value, '$.t'))`,
      binds: [JSON.stringify(lots), JSON.stringify(rows)],
    };
  }

  /** 計画の書き換え。gate が真の時（自分の行が書けた時）だけ動く。 */
  statements(gate: SqlPart): D1PreparedStatement[] {
    const lots = this.changedLots();
    for (const lot of lots) {
      if (lot.remaining < 0 || lot.remaining > lot.original || (lot.status === 'void' && lot.remaining !== 0)) {
        throw new Error('MILEAGE_LOT_PLAN_INVALID');
      }
    }
    const statements: D1PreparedStatement[] = [];
    if (lots.length) {
      const next = JSON.stringify(lots.map((lot) => ({ id: lot.id, r: lot.remaining, s: lot.status })));
      const pick = (field: string) => `(SELECT json_extract(next_lot.value, '$.${field}') FROM json_each(?) AS next_lot
          WHERE json_extract(next_lot.value, '$.id') = mileage_grant_lots.ledger_entry_id)`;
      statements.push(this.db.prepare(
        `UPDATE mileage_grant_lots SET remaining_amount = ${pick('r')}, status = ${pick('s')}
          WHERE ledger_entry_id IN (SELECT json_extract(value, '$.id') FROM json_each(?)) AND ${gate.sql}`,
      ).bind(next, next, next, ...gate.binds));
    }
    const rows = this.changedRows();
    if (rows.length) {
      const next = JSON.stringify(rows.map((row) => ({
        id: row.id, m: JSON.stringify({ ...row.metadata, lotReturnToken: crypto.randomUUID() }),
      })));
      statements.push(this.db.prepare(
        `UPDATE mileage_ledger
            SET metadata = (SELECT json_extract(next_row.value, '$.m') FROM json_each(?) AS next_row
                             WHERE json_extract(next_row.value, '$.id') = mileage_ledger.id)
          WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?)) AND ${gate.sql}`,
      ).bind(next, next, ...gate.binds));
    }
    return statements;
  }
}

/** 付与を取り消す時の書き換え。guard を自分の逆向きの行の書き込みにも足す。 */
export interface ReversalLotWrite {
  guard: SqlPart;
  statements: D1PreparedStatement[];
}

/** どの逆向きの行に記録するか。SQL は mileage_ledger の1行を選ぶ条件（同じ batch で先に書く行でもよい）。 */
export type ReversalRow = SqlPart;

/**
 * 付与の取消をした時に、その付与の山を閉じる書き換え。
 * 台帳は付与の全額を引くので、山が残りしか減らないと、交換や手の調整で使われていた分だけ山が台帳より多く残る。
 * 使われていた分は同じ人のほかの山から期限の近い順（期限切れも含む）に引き直し、引いた山と量を逆向きの行に残す（返却の時に戻すため）。
 * ほかの山が足りずに引けなかった量も逆向きの行に残す（lotShortfall）。その分は台帳だけが少なく、返却が来た時に埋まる。
 * 山がもう閉じていれば（済んだ物・この仕組みの前に閉じた物）null を返し、何も動かさない。
 */
export async function reversedGrantLotWrite(db: D1Database, grantEntryId: string, reversal: ReversalRow): Promise<ReversalLotWrite | null> {
  if (!(await dbTableExists(db, 'mileage_grant_lots'))) return null;
  const plan = new LotPlan(db);
  const lot = await plan.lot(grantEntryId);
  if (!lot || (lot.status !== 'available' && lot.status !== 'exhausted')) return null;

  let left = Math.max(0, lot.original - lot.remaining);
  const charges: LotCharge[] = [];
  if (left > 0) {
    const others = await db.prepare(
      `SELECT ledger_entry_id, program_id, beneficiary_key, original_amount, remaining_amount, status FROM mileage_grant_lots
        WHERE program_id = ? AND beneficiary_key = ? AND status = 'available'
          AND remaining_amount > 0 AND ledger_entry_id != ?
        ORDER BY ${CHARGE_ORDER_SQL}`,
    ).bind(lot.programId, lot.beneficiaryKey, lot.id).all<LotRow>();
    for (const row of others.results) {
      if (left <= 0) break;
      const other = plan.remember(row);
      const amount = Math.min(left, other.remaining);
      plan.take(other, amount);
      charges.push({ lotId: other.id, amount });
      left -= amount;
    }
  }
  plan.close(lot);

  const guard = plan.guard();
  // 記録を書けた呼び出しだけが山を動かす。同時に閉じようとした相手と二重に引かない。
  const attempt = crypto.randomUUID();
  const won: SqlPart = {
    sql: `EXISTS (SELECT 1 FROM mileage_ledger WHERE ${reversal.sql} AND json_extract(${METADATA_SQL('metadata')}, '$.lotSettleAttempt') = ?)`,
    binds: [...reversal.binds, attempt],
  };
  return {
    guard,
    statements: [
      db.prepare(
        `UPDATE mileage_ledger
            SET metadata = json_set(${METADATA_SQL('metadata')}, '$.lotSettleAttempt', ?, '$.lotCharges', json(?), '$.lotShortfall', ?)
          WHERE ${reversal.sql} AND json_extract(${METADATA_SQL('metadata')}, '$.lotCharges') IS NULL AND ${guard.sql}`,
      ).bind(attempt, JSON.stringify(charges), left, ...reversal.binds, ...guard.binds),
      ...plan.statements(won),
    ],
  };
}

/** guard がいま真か。書けなかった理由が、山が動いたせいか、ほかの条件のせいかを見分ける。 */
export async function lotGuardHolds(db: D1Database, guard: SqlPart): Promise<boolean> {
  return await db.prepare(`SELECT 1 AS found WHERE ${guard.sql}`).bind(...guard.binds).first() !== null;
}

/** 逆向きの行がもう書かれている時に、その付与の山を閉じる。済んでいれば何もしない。 */
export async function settleReversedGrantLot(db: D1Database, grantEntryId: string): Promise<void> {
  for (let attempt = 0; attempt < LOT_PLAN_TRIES; attempt += 1) {
    const reversal = await db.prepare(
      `SELECT id FROM mileage_ledger WHERE reverses_entry_id = ? AND amount < 0`,
    ).bind(grantEntryId).first<{ id: string }>();
    if (!reversal) return;
    const write = await reversedGrantLotWrite(db, grantEntryId, { sql: 'id = ?', binds: [reversal.id] });
    if (!write) return;
    const results = await db.batch(write.statements);
    if (Number(results[0]?.meta?.changes ?? 0) === 1) return;
  }
  throw new Error('MILEAGE_LOTS_BUSY');
}

/**
 * 交換を返す時に、内訳の山へ量を戻す計画を組む。
 * 生きている山へはそのまま戻す。取り消して閉じた山へ割り当てていた分は、閉じた時の引き直し先へ戻し、
 * 引き直し先も取り消されていれば、さらにその先へたどる（同じ山を2度通らない）。
 * 引き直しの量をすべて戻し終えた後の分は、取消の時に引けなかった量（lotShortfall）を埋める分として記録する。
 * 引き直しの記録が無い閉じた山（この仕組みの前に閉じた物）へは今までどおり戻さない。
 */
async function returnToLot(plan: LotPlan, lotId: string, amount: number, beneficiaryKey: string, seen: ReadonlySet<string>): Promise<number> {
  const lot = await plan.lot(lotId);
  if (!lot || lot.beneficiaryKey !== beneficiaryKey || amount <= 0) return 0;
  if (lot.status === 'available' || lot.status === 'exhausted') {
    const placed = Math.min(amount, lot.original - lot.remaining);
    plan.give(lot, placed);
    return placed;
  }
  if (lot.status !== 'void' || seen.has(lot.id)) return 0;
  const row = await plan.reversalOf(lot.id);
  if (!row || !Array.isArray(row.metadata.lotCharges)) return 0;
  const path = new Set(seen).add(lot.id);
  const charges = listOf(row.metadata.lotCharges);
  const returns = listOf(row.metadata.lotChargeReturns);
  const returnedTo = (id: string) => returns.filter((item) => item.lotId === id).reduce((sum, item) => sum + item.amount, 0);
  const chargedTo = new Map<string, number>();
  for (const charge of charges) chargedTo.set(charge.lotId, (chargedTo.get(charge.lotId) ?? 0) + charge.amount);

  let left = amount;
  for (const [chargeLotId, charged] of chargedTo) {
    if (left <= 0) break;
    const room = charged - returnedTo(chargeLotId);
    if (room <= 0) continue;
    const placed = await returnToLot(plan, chargeLotId, Math.min(room, left), beneficiaryKey, path);
    if (placed <= 0) continue;
    returns.push({ lotId: chargeLotId, amount: placed });
    left -= placed;
  }
  const shortfallLeft = amountOf(row.metadata.lotShortfall) - amountOf(row.metadata.lotShortfallReturned);
  const filled = Math.min(left, Math.max(0, shortfallLeft));
  if (left === amount && filled === 0) return 0;
  row.metadata = {
    ...row.metadata,
    lotChargeReturns: returns,
    ...(filled > 0 ? { lotShortfallReturned: amountOf(row.metadata.lotShortfallReturned) + filled } : {}),
  };
  plan.touch(row);
  return amount - left + filled;
}

/** 返却で山へ戻す書き換え。guard を返却の台帳の行の書き込みにも足す。 */
export async function refundLotWrite(
  db: D1Database,
  allocations: Array<{ grant_lot_id: string; amount: number }>,
  beneficiaryKey: string,
  gate: SqlPart,
): Promise<ReversalLotWrite> {
  const plan = new LotPlan(db);
  if (allocations.length && await dbTableExists(db, 'mileage_grant_lots')) {
    for (const allocation of allocations) {
      await returnToLot(plan, allocation.grant_lot_id, allocation.amount, beneficiaryKey, new Set());
    }
  }
  return { guard: plan.guard(), statements: plan.statements(gate) };
}
