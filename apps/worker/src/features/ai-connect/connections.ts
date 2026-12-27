import { newSecret, pkceChallenge, sha256Hex } from './secrets.js';
import type { AuthorizeRequest } from './clients.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ACCESS_MS = HOUR;
const CODE_MS = 60_000;
/** 通信が切れて同じ更新をやり直す時だけ、直前の合言葉を受ける。 */
const REFRESH_RETRY_MS = 60_000;
export const EXPIRY_DAYS: readonly number[] = [30, 90, 180, 365];

export interface AiConnection {
  id: string;
  organization_id: string;
  account_id: string;
  name: string;
  created_by: string;
  expires_at: string;
}
export interface AiTokens { access_token: string; refresh_token: string; token_type: 'Bearer'; expires_in: number }

const iso = (time: number): string => new Date(time).toISOString();

/** つないだ人が今もオーナーで、店も契約も生きている接続だけを使わせる。 */
const LIVE = `SELECT c.* FROM ai_connections c
  JOIN tenants t ON t.id=c.organization_id AND t.status='active'
  JOIN line_accounts a ON a.id=c.account_id AND a.tenant_id=c.organization_id AND a.is_active=1 AND a.archived_at IS NULL
  JOIN staff_members s ON s.id=c.created_by AND s.tenant_id=c.organization_id AND s.is_active=1 AND s.role='owner' AND s.access_level='full'
  WHERE c.status='active' AND c.expires_at>?`;

/** 人が許可した時に、接続と、1分だけ使える合言葉を作る。 */
export async function approveConnection(db: D1Database, input: {
  request: AuthorizeRequest; accountId: string; staffId: string; days: number; now: number;
}): Promise<string> {
  const { request, accountId, staffId, days, now } = input;
  const id = crypto.randomUUID();
  const code = newSecret('mac_');
  await db.batch([
    db.prepare('INSERT INTO ai_connections(id,organization_id,account_id,name,expires_at,created_by,created_at) VALUES(?,(SELECT tenant_id FROM line_accounts WHERE id=?),?,?,?,?,?)')
      .bind(id, accountId, accountId, request.target.app, iso(now + days * DAY), staffId, iso(now)),
    db.prepare('INSERT INTO ai_connect_codes(code_hash,connection_id,client_id,redirect_uri,code_challenge,expires_at) VALUES(?,?,?,?,?,?)')
      .bind(await sha256Hex(code), id, request.clientId, request.redirectUri, request.codeChallenge, iso(now + CODE_MS)),
    db.prepare("INSERT INTO ai_connect_logs(id,connection_id,kind,result,summary,at) VALUES(?,?,'manage','ok','接続を作った',?)")
      .bind(crypto.randomUUID(), id, iso(now)),
  ]);
  return code;
}

async function stop(db: D1Database, id: string, summary: string, now: number): Promise<void> {
  await db.batch([
    db.prepare("UPDATE ai_connections SET status='stopped',access_hash=NULL,refresh_hash=NULL,version=version+1 WHERE id=? AND status='active'").bind(id),
    db.prepare("INSERT INTO ai_connect_logs(id,connection_id,kind,result,summary,at) SELECT ?,?,'manage','refused',?,? WHERE changes()=1").bind(crypto.randomUUID(), id, summary, iso(now)),
  ]);
}

/** 新しい合言葉の組を出す。`expected` は、同時に来た更新のうち片方だけを通すための、今の更新用の値。 */
async function issue(db: D1Database, connection: AiConnection, expected: string | null, now: number): Promise<AiTokens | null> {
  const access = newSecret('mca_');
  const refresh = newSecret('mcr_');
  const changed = await db.prepare(`UPDATE ai_connections SET access_hash=?,access_expires_at=?,previous_refresh_hash=COALESCE(refresh_hash,previous_refresh_hash),refresh_hash=?,refreshed_at=?
    WHERE id=? AND status='active' AND refresh_hash IS ?`)
    .bind(await sha256Hex(access), iso(now + ACCESS_MS), await sha256Hex(refresh), iso(now), connection.id, expected).run();
  return changed.meta.changes ? { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: ACCESS_MS / 1000 } : null;
}

const live = (db: D1Database, id: string, now: number): Promise<AiConnection | null> =>
  db.prepare(`${LIVE} AND c.id=?`).bind(iso(now), id).first<AiConnection>();

/** 1回だけ使える合言葉を、使うための合言葉に替える。2回目は横取りの疑いなので、接続ごと止める。 */
export async function exchangeCode(db: D1Database, input: { code: string; clientId: string; redirectUri: string; verifier: string; now: number }): Promise<AiTokens | null> {
  const hash = await sha256Hex(input.code);
  const row = await db.prepare('SELECT * FROM ai_connect_codes WHERE code_hash=?').bind(hash)
    .first<{ connection_id: string; client_id: string; redirect_uri: string; code_challenge: string; used_at: string | null; expires_at: string }>();
  if (!row || row.client_id !== input.clientId || row.redirect_uri !== input.redirectUri || await pkceChallenge(input.verifier) !== row.code_challenge) return null;
  const claimed = await db.prepare('UPDATE ai_connect_codes SET used_at=? WHERE code_hash=? AND used_at IS NULL AND expires_at>?').bind(iso(input.now), hash, iso(input.now)).run();
  if (!claimed.meta.changes) {
    if (row.used_at) await stop(db, row.connection_id, '同じ合言葉がもう一度使われたため止めた', input.now);
    return null;
  }
  const connection = await live(db, row.connection_id, input.now);
  return connection ? issue(db, connection, null, input.now) : null;
}

/** 更新用の合言葉は、使うたびに替える。前の物が後から使われたら、写し取られた疑いなので止める。 */
export async function refreshTokens(db: D1Database, token: string, now: number): Promise<AiTokens | null> {
  const hash = await sha256Hex(token);
  const row = await db.prepare("SELECT id,refresh_hash,refreshed_at FROM ai_connections WHERE status='active' AND (refresh_hash=? OR previous_refresh_hash=?)").bind(hash, hash)
    .first<{ id: string; refresh_hash: string | null; refreshed_at: string | null }>();
  if (!row) return null;
  if (row.refresh_hash !== hash && now - Date.parse(row.refreshed_at ?? '') > REFRESH_RETRY_MS) {
    await stop(db, row.id, '前の合言葉が使われたため止めた', now);
    return null;
  }
  const connection = await live(db, row.id, now);
  return connection ? issue(db, connection, row.refresh_hash, now) : null;
}

export async function connectionForAccessToken(db: D1Database, token: string, now: number): Promise<AiConnection | null> {
  return db.prepare(`${LIVE} AND c.access_hash=? AND c.access_expires_at>?`).bind(iso(now), await sha256Hex(token), iso(now)).first<AiConnection>();
}
