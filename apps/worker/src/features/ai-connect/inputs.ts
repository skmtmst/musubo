import { countAiFields, type AiScreen, type AiValues } from '@line-crm/shared';
import { newSecret, sha256Hex } from './secrets.js';
import type { AiConnection } from './connections.js';

const INPUT_MS = 24 * 3_600_000;
/** 保存の返事を待つ間だけ、ほかの人の保存を止める。 */
const CLAIM_MS = 60_000;
const iso = (time: number): string => new Date(time).toISOString();

export interface AiInputRow {
  id_hash: string;
  account_id: string;
  screen: string;
  items_json: string;
  item_count: number;
  saved_count: number;
  log_id: string;
}

/** AI が用意した中身を24時間だけ預かり、開くための推測できない文字列を返す。 */
export async function keepInput(db: D1Database, connection: AiConnection, screen: AiScreen, items: readonly AiValues[], now: number): Promise<string> {
  const id = newSecret('');
  const logId = crypto.randomUUID();
  const fields = items.reduce((sum, item) => sum + countAiFields(item), 0);
  const stored = await db.batch([
    // 期限の過ぎた中身は、定期の掃除を待たずにここでも消す。
    db.prepare('DELETE FROM ai_inputs WHERE expires_at<=?').bind(iso(now)),
    db.prepare(`INSERT INTO ai_inputs(id_hash,connection_id,account_id,screen,items_json,item_count,log_id,created_at,expires_at) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM line_accounts a JOIN ai_connections c ON c.account_id=a.id WHERE a.id=? AND a.tenant_id=? AND c.id=? AND c.organization_id=a.tenant_id AND c.status='active')`)
      .bind(await sha256Hex(id), connection.id, connection.account_id, screen.key, JSON.stringify(items), items.length, logId, iso(now), iso(now + INPUT_MS), connection.account_id, connection.organization_id, connection.id),
    db.prepare("INSERT INTO ai_connect_logs(id,connection_id,kind,result,screen,field_count,summary,at) SELECT ?,?,'input','ok',?,?,?,? WHERE changes()=1")
      .bind(logId, connection.id, screen.key, fields, `${screen.title}（${fields}か所）`, iso(now)),
  ]);
  if (!stored[1]!.meta.changes) throw new Error('ai_connection_changed');
  return id;
}

/** まだ開ける入力だけを返す。止めた接続の入力は開かない。 */
export async function openInput(db: D1Database, id: string, now: number): Promise<AiInputRow | null> {
  return db.prepare(`SELECT i.* FROM ai_inputs i JOIN ai_connections c ON c.id=i.connection_id AND c.status='active'
    WHERE i.id_hash=? AND i.expires_at>? AND i.saved_count<i.item_count`).bind(await sha256Hex(id), iso(now)).first<AiInputRow>();
}

/** 保存の直前に、その1件を自分の物にする。2人が同時に押しても、通るのは1人だけ。取れない時は、保存ずみか、ほかで保存中かを返す。 */
export async function claimInput(db: D1Database, row: AiInputRow, index: number, now: number): Promise<{ claim: string } | { refused: 'saved' | 'busy' }> {
  const claim = crypto.randomUUID();
  const result = await db.prepare('UPDATE ai_inputs SET claim_id=?,claim_until=? WHERE id_hash=? AND saved_count=? AND expires_at>? AND (claim_id IS NULL OR claim_until<=?)')
    .bind(claim, iso(now + CLAIM_MS), row.id_hash, index, iso(now), iso(now)).run();
  if (result.meta.changes) return { claim };
  const current = await db.prepare('SELECT saved_count FROM ai_inputs WHERE id_hash=? AND expires_at>?').bind(row.id_hash, iso(now)).first<{ saved_count: number }>();
  return { refused: current?.saved_count === index ? 'busy' : 'saved' };
}

/** 保存できたら次へ進め、できなかったら手放す。全部終わった中身はすぐ消す。 */
export async function settleInput(db: D1Database, row: AiInputRow, claim: string, saved: boolean, now: number): Promise<boolean> {
  if (!saved) {
    const freed = await db.prepare('UPDATE ai_inputs SET claim_id=NULL,claim_until=NULL WHERE id_hash=? AND claim_id=?').bind(row.id_hash, claim).run();
    return freed.meta.changes > 0;
  }
  const result = await db.batch([
    db.prepare('UPDATE ai_inputs SET saved_count=saved_count+1,claim_id=NULL,claim_until=NULL WHERE id_hash=? AND claim_id=?').bind(row.id_hash, claim),
    db.prepare('UPDATE ai_connect_logs SET saved_at=? WHERE id=? AND changes()=1').bind(iso(now), row.log_id),
    db.prepare("UPDATE ai_inputs SET items_json='[]' WHERE id_hash=? AND saved_count=item_count").bind(row.id_hash),
  ]);
  return result[0]!.meta.changes > 0;
}

/** 期限の過ぎた中身と、使い終わった合言葉を消す。 */
export async function purgeExpiredAiInputs(db: D1Database, now: Date): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM ai_inputs WHERE expires_at<=?').bind(now.toISOString()),
    db.prepare('DELETE FROM ai_connect_codes WHERE expires_at<=?').bind(iso(now.getTime() - 24 * 3_600_000)),
  ]);
}
