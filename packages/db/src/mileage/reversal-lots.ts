import { dbTableExists } from '../utils.js';

/** 取消済みの付与の山で使われていた分を、引き直し先の山と量。逆向きの行の metadata.lotCharges に残す。 */
export interface LotCharge { lotId: string; amount: number }

interface LotRow {
  ledger_entry_id: string;
  program_id: string;
  beneficiary_key: string;
  original_amount: number;
  remaining_amount: number;
  status: string;
}

/** 引き直す順。手の調整の減算と同じく期限の近い順で、期限切れの山も含める（台帳と山の合計をそろえるため）。 */
const CHARGE_ORDER_SQL = `CASE WHEN expires_at IS NULL THEN 1 ELSE 0 END, julianday(expires_at), julianday(available_at), ledger_entry_id`;

const parse = (metadata: string | null): Record<string, unknown> => {
  if (!metadata) return {};
  try { const value = JSON.parse(metadata) as unknown; return value && typeof value === 'object' ? value as Record<string, unknown> : {}; }
  catch { return {}; }
};

const chargesOf = (metadata: Record<string, unknown>): LotCharge[] | null => {
  const value = metadata.lotCharges;
  if (!Array.isArray(value)) return null;
  return value.filter((item): item is LotCharge => Boolean(item) && typeof (item as LotCharge).lotId === 'string'
    && Number.isSafeInteger((item as LotCharge).amount) && (item as LotCharge).amount > 0);
};

/** どの逆向きの行に記録するか。SQL は mileage_ledger の1行を選ぶ条件（同じ batch で先に書く行でもよい）。 */
export interface ReversalRow { sql: string; binds: unknown[] }

/**
 * 付与の取消をした時に、その付与の山を閉じる文。
 * 台帳は付与の全額を引くので、山が残りしか減らないと、交換や手の調整で使われていた分だけ山が台帳より多く残る。
 * 使われていた分は同じ人のほかの山から引き直し、どの山からどれだけ引いたかを逆向きの行に残す（返却の時に戻すため）。
 * 逆向きの行に記録がある時は済んだものとして何も動かさない。記録が無いまま山が閉じている物（この仕組みの前に閉じた物）にも触らない。
 * 引き直す山が足りない時は、ある分だけ引く。逆向きの行を書く文と同じ batch に入れられる。
 */
export async function reversedGrantLotStatements(db: D1Database, grantEntryId: string, reversal: ReversalRow): Promise<D1PreparedStatement[]> {
  if (!(await dbTableExists(db, 'mileage_grant_lots'))) return [];
  const lot = await db.prepare(
    `SELECT ledger_entry_id, program_id, beneficiary_key, original_amount, remaining_amount, status
       FROM mileage_grant_lots WHERE ledger_entry_id = ?`,
  ).bind(grantEntryId).first<LotRow>();
  if (!lot || (lot.status !== 'available' && lot.status !== 'exhausted')) return [];

  let left = lot.original_amount - lot.remaining_amount;
  const charges: LotCharge[] = [];
  if (left > 0) {
    const others = await db.prepare(
      `SELECT ledger_entry_id, remaining_amount FROM mileage_grant_lots
        WHERE program_id = ? AND beneficiary_key = ? AND status = 'available'
          AND remaining_amount > 0 AND ledger_entry_id != ?
        ORDER BY ${CHARGE_ORDER_SQL}`,
    ).bind(lot.program_id, lot.beneficiary_key, lot.ledger_entry_id)
      .all<{ ledger_entry_id: string; remaining_amount: number }>();
    for (const other of others.results) {
      if (left <= 0) break;
      const amount = Math.min(left, other.remaining_amount);
      charges.push({ lotId: other.ledger_entry_id, amount });
      left -= amount;
    }
  }

  // 同時に閉じようとした相手と二重に引かないよう、記録を書けた呼び出しだけが山を動かす。
  const attempt = crypto.randomUUID();
  const metadataSql = `CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END`;
  const won = `EXISTS (SELECT 1 FROM mileage_ledger WHERE ${reversal.sql} AND json_extract(metadata, '$.lotSettleAttempt') = ?)`;
  return [
    db.prepare(
      `UPDATE mileage_ledger
          SET metadata = json_set(${metadataSql}, '$.lotSettleAttempt', ?, '$.lotCharges', json(?))
        WHERE ${reversal.sql} AND json_extract(${metadataSql}, '$.lotCharges') IS NULL`,
    ).bind(attempt, JSON.stringify(charges), ...reversal.binds),
    db.prepare(
      `UPDATE mileage_grant_lots SET remaining_amount = 0, status = 'void'
        WHERE ledger_entry_id = ? AND status IN ('available', 'exhausted') AND ${won}`,
    ).bind(lot.ledger_entry_id, ...reversal.binds, attempt),
    ...charges.map((charge) => db.prepare(
      `UPDATE mileage_grant_lots
          SET remaining_amount = remaining_amount - ?,
              status = CASE WHEN remaining_amount - ? = 0 THEN 'exhausted' ELSE status END
        WHERE ledger_entry_id = ? AND status = 'available' AND remaining_amount >= ? AND ${won}`,
    ).bind(charge.amount, charge.amount, charge.lotId, charge.amount, ...reversal.binds, attempt)),
  ];
}

/** 逆向きの行がもう書かれている時に、その付与の山を閉じる。済んでいれば何もしない。 */
export async function settleReversedGrantLot(db: D1Database, grantEntryId: string): Promise<void> {
  const reversal = await db.prepare(
    `SELECT id FROM mileage_ledger WHERE reverses_entry_id = ? AND amount < 0`,
  ).bind(grantEntryId).first<{ id: string }>();
  if (!reversal) return;
  const statements = await reversedGrantLotStatements(db, grantEntryId, { sql: 'id = ?', binds: [reversal.id] });
  if (statements.length) await db.batch(statements);
}

/**
 * 交換を返す時、閉じた山へ割り当てていた分を、その山を閉じた時に引き直し先の山へ戻す文。
 * 返却の台帳の行と同じ batch に入れる（台帳が書けなければ山も戻らない）。
 * 引き直しの記録が無い閉じた山（この仕組みの前に閉じた物）は今までどおり戻さない。
 */
export async function refundToChargedLotsStatements(
  db: D1Database,
  allocations: Array<{ grant_lot_id: string; amount: number }>,
  beneficiaryKey: string,
): Promise<D1PreparedStatement[]> {
  if (!allocations.length || !(await dbTableExists(db, 'mileage_grant_lots'))) return [];
  const statements: D1PreparedStatement[] = [];
  for (const allocation of allocations) {
    const lot = await db.prepare(
      `SELECT status FROM mileage_grant_lots WHERE ledger_entry_id = ? AND beneficiary_key = ?`,
    ).bind(allocation.grant_lot_id, beneficiaryKey).first<{ status: string }>();
    if (lot?.status !== 'void') continue;
    const reversal = await db.prepare(
      `SELECT id, metadata FROM mileage_ledger WHERE reverses_entry_id = ? AND amount < 0`,
    ).bind(allocation.grant_lot_id).first<{ id: string; metadata: string | null }>();
    if (!reversal) continue;
    const metadata = parse(reversal.metadata);
    const charges = chargesOf(metadata);
    if (!charges?.length) continue;
    const returned = Array.isArray(metadata.lotChargeReturns) ? metadata.lotChargeReturns as LotCharge[] : [];
    const returnedByLot = new Map<string, number>();
    for (const item of returned) returnedByLot.set(item.lotId, (returnedByLot.get(item.lotId) ?? 0) + item.amount);
    let left = allocation.amount;
    const back: LotCharge[] = [];
    for (const charge of charges) {
      if (left <= 0) break;
      const room = charge.amount - (returnedByLot.get(charge.lotId) ?? 0);
      if (room <= 0) continue;
      const amount = Math.min(room, left);
      back.push({ lotId: charge.lotId, amount });
      left -= amount;
    }
    if (!back.length) continue;
    const before = typeof metadata.lotReturnToken === 'string' ? metadata.lotReturnToken : null;
    const token = crypto.randomUUID();
    const won = `EXISTS (SELECT 1 FROM mileage_ledger WHERE id = ? AND json_extract(metadata, '$.lotReturnToken') = ?)`;
    statements.push(db.prepare(
      `UPDATE mileage_ledger
          SET metadata = json_set(metadata, '$.lotReturnToken', ?, '$.lotChargeReturns', json(?))
        WHERE id = ? AND json_extract(metadata, '$.lotReturnToken') IS ?`,
    ).bind(token, JSON.stringify([...returned, ...back]), reversal.id, before));
    for (const item of back) {
      // 引き直し先の山が後で閉じていたら戻さない（閉じた付与を交換で復活させない）。
      statements.push(db.prepare(
        `UPDATE mileage_grant_lots
            SET remaining_amount = remaining_amount + ?, status = 'available'
          WHERE ledger_entry_id = ? AND beneficiary_key = ? AND status IN ('available', 'exhausted') AND ${won}`,
      ).bind(item.amount, item.lotId, beneficiaryKey, reversal.id, token));
    }
  }
  return statements;
}
