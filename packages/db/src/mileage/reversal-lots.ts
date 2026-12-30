import { dbTableExists, jstNow } from '../utils.js';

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
  /** その行が取り消す付与（山）。 */
  lotId: string | null;
  readToken: string | null;
  metadata: Record<string, unknown>;
  changed: boolean;
}

/** 条件の SQL と、その値。 */
export interface SqlPart { sql: string; binds: unknown[] }

/** 引き直す順。手の調整の減算と同じく期限の近い順で、期限内の山だけを対象にする。 */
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

/** 取消の時に引けなかった量のうち、まだ埋まっていない分がある逆向きの行。alias は mileage_ledger の別名。 */
const OPEN_SHORTFALL_SQL = (alias: string) => `${alias}.amount < 0 AND ${alias}.reverses_entry_id IS NOT NULL
  AND COALESCE(json_extract(${METADATA_SQL(`${alias}.metadata`)}, '$.lotShortfall'), 0)
    > COALESCE(json_extract(${METADATA_SQL(`${alias}.metadata`)}, '$.lotShortfallReturned'), 0)`;

const openShortfallOf = (row: RowState): number => amountOf(row.metadata.lotShortfall) - amountOf(row.metadata.lotShortfallReturned);

/** 交換をした人。返却の山がこの人の物だと確かめてから戻す。 */
export interface LotOwner { beneficiaryKey: string; beneficiaryFriendId: string | null }

/**
 * 山と逆向きの行の書き換えを、読んだ時の値と照らしてまとめて書く計画。
 * 読んだ後に別の処理が山や記録を動かしていたら、guard() が偽になり、計画の文は1件も書かれない。
 * 呼び出し側は自分の行の書き込みにも guard() を足し、書けなかったら読み直して組み直す。
 * 山の書き換えは何件でも1文にまとめる（D1 の文の数と値の数の上限に当たらないように）。
 */
class LotPlan {
  private readonly lots = new Map<string, LotState>();
  private readonly rows = new Map<string, RowState>();
  /** 引けなかった分を読んだ人ごとの、読んだ行。書く時に、読んでいない行が増えていないことを確かめる。 */
  private readonly shortfalls = new Map<string, { programId: string; beneficiaryKey: string; rows: RowState[] }>();
  /** 書く時にも真であるべき、ほかの条件（読んでいない使える山が無い・友だちの結び付きが同じ など）。 */
  private readonly requirements: SqlPart[] = [];
  private readonly linkedUsers = new Map<string, string | null>();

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

  lotIds(): string[] {
    return [...this.lots.keys()];
  }

  private rememberRow(row: { id: string; metadata: string | null; lot_id: string | null }): RowState {
    const known = this.rows.get(row.id);
    if (known) return known;
    const metadata = parse(row.metadata);
    const state: RowState = {
      id: row.id, lotId: row.lot_id, metadata, changed: false,
      readToken: typeof metadata.lotReturnToken === 'string' ? metadata.lotReturnToken : null,
    };
    this.rows.set(row.id, state);
    return state;
  }

  /** その付与の取消の逆向きの行。 */
  async reversalOf(lotId: string): Promise<RowState | null> {
    const row = await this.db.prepare(
      `SELECT id, metadata, reverses_entry_id AS lot_id FROM mileage_ledger WHERE reverses_entry_id = ? AND amount < 0`,
    ).bind(lotId).first<{ id: string; metadata: string | null; lot_id: string | null }>();
    return row ? this.rememberRow(row) : null;
  }

  /** その人の、引けなかった分がまだ埋まっていない逆向きの行（古い順）。読んだ行は書く時に照らす。 */
  private async openShortfalls(programId: string, beneficiaryKey: string): Promise<RowState[]> {
    const name = `${programId}\n${beneficiaryKey}`;
    const known = this.shortfalls.get(name);
    if (known) return known.rows;
    const found = await this.db.prepare(
      `SELECT sr.id, sr.metadata, sr.reverses_entry_id AS lot_id FROM mileage_ledger AS sr
         JOIN mileage_grant_lots AS sl ON sl.ledger_entry_id = sr.reverses_entry_id
        WHERE sl.program_id = ? AND sl.beneficiary_key = ? AND ${OPEN_SHORTFALL_SQL('sr')}
        ORDER BY julianday(sr.created_at), sr.id`,
    ).bind(programId, beneficiaryKey).all<{ id: string; metadata: string | null; lot_id: string | null }>();
    const rows = found.results.map((row) => this.rememberRow(row));
    this.shortfalls.set(name, { programId, beneficiaryKey, rows });
    return rows;
  }

  /**
   * 山へ足す量のうち、その人の引けなかった分を先に埋める。埋めた量を返す（その分は山へ足さない）。
   * 台帳は引けなかった分だけ少ないので、埋めずに山へ足すと、山が台帳より多くなり画面の残高より多く使える。
   * どの山が埋めたかを逆向きの行に残す（lotShortfallFills）。取消済みの付与の交換が後で返された時、その山へ戻すため。
   * 取消済みの山の交換を返す時は、その山の引けなかった分を先に埋めて記録へ入れてから引き直し先へ進むので、ここで同じ分を二度埋めない。
   */
  async absorb(programId: string, beneficiaryKey: string, amount: number, absorberLotId: string): Promise<number> {
    if (amount <= 0) return 0;
    let left = amount;
    for (const row of await this.openShortfalls(programId, beneficiaryKey)) {
      if (left <= 0) break;
      const filled = Math.min(openShortfallOf(row), left);
      if (filled <= 0) continue;
      row.metadata = {
        ...row.metadata,
        lotShortfallReturned: amountOf(row.metadata.lotShortfallReturned) + filled,
        lotShortfallFills: [...listOf(row.metadata.lotShortfallFills), { lotId: absorberLotId, amount: filled }],
      };
      this.touch(row);
      left -= filled;
    }
    return amount - left;
  }

  /** 書く時にも真であるべき条件を足す。 */
  require(part: SqlPart): void {
    this.requirements.push(part);
  }

  /**
   * その山がこの交換をした人の物か。同じ本人の印ならそのまま。友だちの印で交換し、その後に本人へ統合された時は、
   * その友だちがいまもその本人に結び付いている時だけ同じ人とみなし、書く時にも結び付きが同じことを確かめる。
   * 別の本人へ結び直された・結び付きが分からない時は同じ人とみなさない（別人の山へ戻さない）。
   */
  async ownedBy(lotKey: string, owner: LotOwner): Promise<boolean> {
    if (lotKey === owner.beneficiaryKey) return true;
    const friendId = owner.beneficiaryFriendId;
    if (!friendId || owner.beneficiaryKey !== `friend:${friendId}` || !lotKey.startsWith('user:')) return false;
    if (!this.linkedUsers.has(friendId)) {
      const row = await this.db.prepare(`SELECT user_id FROM friends WHERE id = ?`).bind(friendId).first<{ user_id: string | null }>();
      const userId = row?.user_id ?? null;
      this.linkedUsers.set(friendId, userId);
      if (userId) this.require({ sql: `EXISTS (SELECT 1 FROM friends WHERE id = ? AND user_id = ?)`, binds: [friendId, userId] });
    }
    const userId = this.linkedUsers.get(friendId);
    return userId !== null && userId !== undefined && lotKey === `user:${userId}`;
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

  /**
   * 自分の行を書かない計画（統合の後の埋め直し）で、書けた印を書き換える行の1つに付ける。
   * 最初の文で印だけを guard 付きで書き、残りの文は印がある時だけ動かす（書き換えの途中で guard が偽になっても止まらない）。
   */
  marker(attempt: string): { first: D1PreparedStatement; won: SqlPart } | null {
    const row = this.changedRows()[0];
    if (!row) return null;
    row.metadata = { ...row.metadata, lotSettleAttempt: attempt };
    const guard = this.guard();
    return {
      first: this.db.prepare(
        `UPDATE mileage_ledger SET metadata = json_set(${METADATA_SQL('metadata')}, '$.lotSettleAttempt', ?)
          WHERE id = ? AND ${guard.sql}`,
      ).bind(attempt, row.id, ...guard.binds),
      won: { sql: `EXISTS (SELECT 1 FROM mileage_ledger WHERE id = ? AND json_extract(${METADATA_SQL('metadata')}, '$.lotSettleAttempt') = ?)`, binds: [row.id, attempt] },
    };
  }

  private changedLots(): LotState[] {
    return [...this.lots.values()].filter((lot) => lot.remaining !== lot.readRemaining || lot.status !== lot.readStatus);
  }

  private changedRows(): RowState[] {
    return [...this.rows.values()].filter((row) => row.changed);
  }

  /**
   * 書き換える山と行が読んだ時のままで、読んだ人の引けなかった分の行が増えておらず、ほかの条件も真であること。
   * 山は持ち主の印も照らす（読んだ後に本人統合で移った山を、移る前の持ち主の物として書かない）。
   */
  guard(): SqlPart {
    const lots = this.changedLots().map((lot) => ({ id: lot.id, r: lot.readRemaining, s: lot.readStatus, k: lot.beneficiaryKey }));
    const rows = this.changedRows().map((row) => ({ id: row.id, t: row.readToken }));
    const parts: SqlPart[] = [{
      sql: `NOT EXISTS (SELECT 1 FROM json_each(?) AS seen_lot
              LEFT JOIN mileage_grant_lots AS now_lot ON now_lot.ledger_entry_id = json_extract(seen_lot.value, '$.id')
             WHERE now_lot.ledger_entry_id IS NULL
                OR now_lot.remaining_amount IS NOT json_extract(seen_lot.value, '$.r')
                OR now_lot.status IS NOT json_extract(seen_lot.value, '$.s')
                OR now_lot.beneficiary_key IS NOT json_extract(seen_lot.value, '$.k'))
        AND NOT EXISTS (SELECT 1 FROM json_each(?) AS seen_row
              LEFT JOIN mileage_ledger AS now_row ON now_row.id = json_extract(seen_row.value, '$.id')
             WHERE now_row.id IS NULL
                OR json_extract(${METADATA_SQL('now_row.metadata')}, '$.lotReturnToken') IS NOT json_extract(seen_row.value, '$.t'))`,
      binds: [JSON.stringify(lots), JSON.stringify(rows)],
    }];
    for (const watched of this.shortfalls.values()) {
      parts.push({
        sql: `NOT EXISTS (SELECT 1 FROM mileage_ledger AS new_sr
                JOIN mileage_grant_lots AS new_sl ON new_sl.ledger_entry_id = new_sr.reverses_entry_id
               WHERE new_sl.program_id = ? AND new_sl.beneficiary_key = ? AND ${OPEN_SHORTFALL_SQL('new_sr')}
                 AND new_sr.id NOT IN (SELECT value FROM json_each(?)))`,
        binds: [watched.programId, watched.beneficiaryKey, JSON.stringify(watched.rows.map((row) => row.id))],
      });
    }
    parts.push(...this.requirements);
    return { sql: parts.map((part) => part.sql).join('\n        AND '), binds: parts.flatMap((part) => part.binds) };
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
 * 使われていた分は同じ人のほかの山から期限の近い順（期限内の山だけ）に引き直し、引いた山と量を逆向きの行に残す（返却の時に戻すため）。
 * ほかの山が足りずに引けなかった量も逆向きの行に残す（lotShortfall）。その分は台帳だけが少なく、あとから来た付与・返却で先に埋める。
 * 引けなかった分を残す時は、書く時にもほかに使える山が無いことを確かめる。
 * 山がもう閉じていれば（済んだ物・この仕組みの前に閉じた物）null を返し、何も動かさない。
 */
export async function reversedGrantLotWrite(
  db: D1Database,
  grantEntryId: string,
  reversal: ReversalRow,
): Promise<(ReversalLotWrite & { ownerUserId: string | null }) | null> {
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
          AND remaining_amount > 0 AND ledger_entry_id != ? AND (expires_at IS NULL OR julianday(expires_at) > julianday(?))
        ORDER BY ${CHARGE_ORDER_SQL}`,
    ).bind(lot.programId, lot.beneficiaryKey, lot.id, jstNow()).all<LotRow>();
    for (const row of others.results) {
      if (left <= 0) break;
      const other = plan.remember(row);
      const amount = Math.min(left, other.remaining);
      plan.take(other, amount);
      charges.push({ lotId: other.id, amount });
      left -= amount;
    }
  }
  if (left > 0) {
    // 引けなかった分を残すのは、書く時にもほかに使える山が無い時だけ。読んだ後に付与や返却で山が増えていたら、読み直して引き直す。
    plan.require({
      sql: `NOT EXISTS (SELECT 1 FROM mileage_grant_lots AS unread_lot
              WHERE unread_lot.program_id = ? AND unread_lot.beneficiary_key = ? AND unread_lot.status = 'available'
                AND unread_lot.remaining_amount > 0 AND (unread_lot.expires_at IS NULL OR julianday(unread_lot.expires_at) > julianday(?))
                AND unread_lot.ledger_entry_id NOT IN (SELECT value FROM json_each(?)))`,
      binds: [lot.programId, lot.beneficiaryKey, jstNow(), JSON.stringify(plan.lotIds())],
    });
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
    // 逆向きの行の持ち主は、閉じる山の持ち主にそろえる（山の持ち主は guard で書く時にも照らす）。
    ownerUserId: lot.beneficiaryKey.startsWith('user:') ? lot.beneficiaryKey.slice('user:'.length) : null,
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

/** 条件がいま真か。書けた呼び出しだけに付く印（won）を確かめる時に使う。山の計画の guard は、書いた batch の中で guardProbe で確かめる。 */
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
 * 生きている山へ戻す量は、その人の引けなかった分を先に埋め、残りを山へ足す。取り消して閉じた山へ割り当てていた分は、閉じた時の引き直し先へ戻し、
 * 引き直し先も取り消されていれば、さらにその先へたどる（同じ山を2度通らない）。
 * 戻す量は、取消の時に引けなかった量（lotShortfall）のまだ埋まっていない分を先に埋め、次に引き直し先へ戻し、
 * あとから付与や返却の山が代わりに埋めていた分は、その山へ戻す。
 * 引き直しの記録が無い閉じた山（この仕組みの前に閉じた物）へは今までどおり戻さない。
 */
async function returnToLot(plan: LotPlan, lotId: string, amount: number, owner: LotOwner, seen: ReadonlySet<string>): Promise<number> {
  const lot = await plan.lot(lotId);
  if (!lot || amount <= 0 || !(await plan.ownedBy(lot.beneficiaryKey, owner))) return 0;
  if (lot.status === 'available' || lot.status === 'exhausted') {
    const absorbed = await plan.absorb(lot.programId, lot.beneficiaryKey, amount, lot.id);
    const placed = Math.min(amount - absorbed, lot.original - lot.remaining);
    plan.give(lot, placed);
    return absorbed + placed;
  }
  if (lot.status !== 'void' || seen.has(lot.id)) return 0;
  const row = await plan.reversalOf(lot.id);
  if (!row || !Array.isArray(row.metadata.lotCharges)) return 0;
  const path = new Set(seen).add(lot.id);
  const sumBy = (items: LotCharge[]) => {
    const total = new Map<string, number>();
    for (const item of items) total.set(item.lotId, (total.get(item.lotId) ?? 0) + item.amount);
    return total;
  };
  /** 割り当てた量（given）のうち、まだ戻していない分を、その山へ戻す。戻した量を back に足す。 */
  const giveBack = async (given: LotCharge[], back: LotCharge[], left: number): Promise<number> => {
    const returned = sumBy(back);
    let rest = left;
    for (const [targetId, total] of sumBy(given)) {
      if (rest <= 0) break;
      const room = total - (returned.get(targetId) ?? 0);
      if (room <= 0) continue;
      const placed = await returnToLot(plan, targetId, Math.min(room, rest), owner, path);
      if (placed <= 0) continue;
      back.push({ lotId: targetId, amount: placed });
      rest -= placed;
    }
    return left - rest;
  };

  let left = amount;
  // 1. 引けなかった分のうち、まだ埋まっていない分を先に埋める（台帳だけが少なかった分）。
  //    先に山へ足すと、埋まっていない分が残ったまま山が増え、画面の残高より多く使える。
  //    埋めた量はすぐ記録へ入れる。この先で生きている山へ戻す時に、同じ分をもう一度埋めない。
  const filled = Math.min(left, Math.max(0, openShortfallOf(row)));
  if (filled > 0) {
    row.metadata = { ...row.metadata, lotShortfallReturned: amountOf(row.metadata.lotShortfallReturned) + filled };
    plan.touch(row);
  }
  left -= filled;
  // 2. 取消の時の引き直し先の山へ戻す。
  const returns = listOf(row.metadata.lotChargeReturns);
  left -= await giveBack(listOf(row.metadata.lotCharges), returns, left);
  // 3. 引けなかった分を、あとから付与や返却の山が代わりに埋めていた時は、その山へ戻す。
  const fillReturns = listOf(row.metadata.lotShortfallFillReturns);
  left -= await giveBack(listOf(row.metadata.lotShortfallFills), fillReturns, left);
  if (left === amount) return 0;
  row.metadata = {
    ...row.metadata,
    lotChargeReturns: returns,
    ...(fillReturns.length ? { lotShortfallFillReturns: fillReturns } : {}),
  };
  plan.touch(row);
  return amount - left;
}

/** 返却で山へ戻す書き換え。guard を返却の台帳の行の書き込みにも足す。unverified は持ち主を確かめられず戻さなかった量（要確認）。 */
export async function refundLotWrite(
  db: D1Database,
  allocations: Array<{ grant_lot_id: string; amount: number }>,
  owner: LotOwner,
  gate: SqlPart,
): Promise<ReversalLotWrite & { unverified: number }> {
  const plan = new LotPlan(db);
  let unverified = 0;
  if (allocations.length && await dbTableExists(db, 'mileage_grant_lots')) {
    for (const allocation of allocations) {
      const lot = await plan.lot(allocation.grant_lot_id);
      if (lot && !(await plan.ownedBy(lot.beneficiaryKey, owner))) {
        unverified += allocation.amount;
        continue;
      }
      await returnToLot(plan, allocation.grant_lot_id, allocation.amount, owner, new Set());
    }
  }
  return { guard: plan.guard(), statements: plan.statements(gate), unverified };
}

/** 新しい付与の山を作る書き換えが、山を作ったかを確かめる。 */
export function grantLotCreated(entryType: string, status: string | null | undefined, amount: number): boolean {
  return amount > 0 && (status ?? 'available') === 'available' && (entryType === 'grant' || entryType === 'adjustment');
}

/**
 * 新しい付与の山を作る時の書き換え。付与の入口はすべてここを通す。
 *
 * - 自動の付与・取消の条件以外の台帳の書き込み（postMileageEntry。決めごと・タグ・紹介・成果・自動の動き・友だち追加の経路）
 * - 手の調整で足す（postMileageAdjustment。二者承認の承認もここを通る）
 * - 確定待ちの付与の確定（confirmPendingMileageEntry）
 *
 * 台帳へ書くと trigger が付与の全額で山を作るが、その人に引けなかった分が残っていれば、台帳はその分だけ少ない。
 * 作った山からその分を先に引き、逆向きの行に埋めた量を残す。guard は付与の台帳の書き込みにも足し、
 * 読んだ後に引けなかった分の行が増えたり動いたりしていたら、付与も書かずに読み直す。
 *
 * 山の持ち主は、台帳へ書く時に trigger が決めるのと同じく、友だちのいまの結び付きから決める。
 * 読んだ後に本人統合で結び付きが変わると、読んでいない人の山ができるので、書く時にも結び付きが読んだ時と同じことを guard に入れる。
 * 呼び出し側は、この関数をやり直しの中で毎回呼ぶ（持ち主の読み取りもやり直す）。
 *
 * statements は台帳の書き込みの後に置く。won はこの呼び出しが台帳を書けた（勝った）時だけ真になる条件で、
 * 山の書き換えも引けなかった分の印も won が真の時だけ動く。行の状態だけで決めると、同じ山を共有する
 * 同時の確定で負けた側が、勝った側の山の状態を見て印だけを書いてしまう。
 */
export async function grantLotWrite(
  db: D1Database,
  input: {
    lotId: string; programId: string; amount: number;
    beneficiaryUserId: string | null | undefined; beneficiaryFriendId: string | null | undefined;
    won: SqlPart;
  },
): Promise<ReversalLotWrite> {
  if (!(await dbTableExists(db, 'mileage_grant_lots'))) return { guard: { sql: '1 = 1', binds: [] }, statements: [] };
  const plan = new LotPlan(db);
  let userId = input.beneficiaryUserId ?? null;
  const friendId = input.beneficiaryFriendId ?? null;
  if (!userId && friendId) {
    const row = await db.prepare(`SELECT user_id FROM friends WHERE id = ?`).bind(friendId).first<{ user_id: string | null }>();
    userId = row?.user_id ?? null;
    plan.require({ sql: `(SELECT user_id FROM friends WHERE id = ?) IS ?`, binds: [friendId, userId] });
  }
  const beneficiaryKey = userId ? `user:${userId}` : `friend:${friendId ?? ''}`;
  const absorbed = await plan.absorb(input.programId, beneficiaryKey, input.amount, input.lotId);
  const where = `ledger_entry_id = ? AND program_id = ? AND beneficiary_key = ?`;
  const lotBinds = [input.lotId, input.programId, beneficiaryKey];
  const statements: D1PreparedStatement[] = [];
  if (absorbed > 0) {
    statements.push(db.prepare(
      `UPDATE mileage_grant_lots
          SET remaining_amount = remaining_amount - ?,
              status = CASE WHEN remaining_amount - ? = 0 THEN 'exhausted' ELSE status END
        WHERE ${where} AND remaining_amount = original_amount AND original_amount >= ? AND ${input.won.sql}`,
    ).bind(absorbed, absorbed, ...lotBinds, absorbed, ...input.won.binds));
  }
  statements.push(...plan.statements({
    sql: `${input.won.sql} AND EXISTS (SELECT 1 FROM mileage_grant_lots WHERE ${where} AND original_amount - remaining_amount = ?)`,
    binds: [...input.won.binds, ...lotBinds, absorbed],
  }));
  return { guard: plan.guard(), statements };
}

/**
 * 本人統合で山が別の人の印へ移った後に、その人の引けなかった分を、使える山から埋める。
 * 統合までは別々の人だったので、片方に引けなかった分が残り、もう片方に使える山があると、
 * まとまった後に山が台帳より多くなり、画面の残高より多く使える。取消の引き直しと同じ順（期限の近い順）に山から引き、
 * どの山が埋めたかを逆向きの行に残す（取消済みの付与の交換が後で返された時、その山へ戻すため）。
 */
export async function settleOpenShortfalls(db: D1Database, beneficiaryKey: string): Promise<void> {
  if (!(await dbTableExists(db, 'mileage_grant_lots'))) return;
  for (let attempt = 0; attempt < LOT_PLAN_TRIES; attempt += 1) {
    const programs = await db.prepare(
      `SELECT DISTINCT sl.program_id FROM mileage_grant_lots AS sl
         CROSS JOIN mileage_ledger AS sr ON sl.ledger_entry_id = sr.reverses_entry_id
        WHERE sl.program_id IN (SELECT id FROM mileage_programs) AND sl.beneficiary_key = ? AND ${OPEN_SHORTFALL_SQL('sr')}`,
    ).bind(beneficiaryKey).all<{ program_id: string }>();
    if (!programs.results.length) return;
    const plan = new LotPlan(db);
    for (const { program_id: programId } of programs.results) {
      const lots = await db.prepare(
        `SELECT ledger_entry_id, program_id, beneficiary_key, original_amount, remaining_amount, status FROM mileage_grant_lots
          WHERE program_id = ? AND beneficiary_key = ? AND status = 'available' AND remaining_amount > 0 AND (expires_at IS NULL OR julianday(expires_at) > julianday(?))
          ORDER BY ${CHARGE_ORDER_SQL}`,
      ).bind(programId, beneficiaryKey, jstNow()).all<LotRow>();
      for (const row of lots.results) {
        const lot = plan.remember(row);
        const filled = await plan.absorb(programId, beneficiaryKey, lot.remaining, lot.id);
        if (filled <= 0) break;
        plan.take(lot, filled);
      }
    }
    const marked = plan.marker(crypto.randomUUID());
    if (!marked) return;
    await db.batch([marked.first, ...plan.statements(marked.won)]);
    if (await lotGuardHolds(db, marked.won)) return;
  }
  throw new Error('MILEAGE_LOTS_BUSY');
}

/**
 * guard を、書く文と同じ batch の先頭で読む文。batch はまとめて一度に書かれるので、後の文が書いた時と同じ状態で guard を確かめられる。
 * 書けなかった後に別に読み直すと、その間に山が元へ戻った時に「ほかの条件で止まった」と見誤り、やり直さずに誤った理由で終える。
 */
export function guardProbe(db: D1Database, guard: SqlPart): D1PreparedStatement {
  return db.prepare(`SELECT CASE WHEN ${guard.sql} THEN 1 ELSE 0 END AS held`).bind(...guard.binds);
}

/** guardProbe の結果から、書いた時に guard が真だったか。 */
export function guardHeld(result: unknown): boolean {
  const rows = (result as { results?: Array<{ held?: unknown }> } | null | undefined)?.results;
  return Number(rows?.[0]?.held ?? 0) === 1;
}

/**
 * 計画を組んで1つの batch で書き、書けたか確かめる。読んだ後に山や記録が動いて書けなかった時は、読み直して組み直す。
 * 書いた時に guard が真のまま書けなかった時は、ほかの条件（成果の判断・友だちの結び付きなど）で止まったので、ここで終える。
 * その理由は呼び出し側が読み直して返す。上限まで組み直しても書けなければ、何も書かずに失敗を返す。
 */
export async function writeWithLotPlan(
  db: D1Database,
  build: () => Promise<{ guard: SqlPart; statements: D1PreparedStatement[] }>,
  written: () => Promise<boolean>,
): Promise<void> {
  for (let attempt = 0; attempt < LOT_PLAN_TRIES; attempt += 1) {
    const plan = await build();
    const results = await db.batch([guardProbe(db, plan.guard), ...plan.statements]);
    if (await written() || guardHeld(results[0])) return;
  }
  throw new Error('MILEAGE_LOTS_BUSY');
}
