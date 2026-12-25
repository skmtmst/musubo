import type { Env } from '../worker-env.js';
import { dbFor } from './db-router.js';

/**
 * 予約サイトの確認メール（通知先に取り込みアドレスを足したときに届くメール）を見分け、
 * 確認の状態（rt_media_verifications）を持つ。
 *
 * - ぐるなび：暗証番号を店が管理画面に入れる（pin）
 * - Retty・食べログ：店がログインした状態でリンクを開く（link）
 * - ホットペッパー：ログイン不要のリンクを musubo が開く（auto_link）
 *
 * 暗証番号とリンクは、決まった形のものだけを取り出す。本文そのものは残さない。
 */

export type MediaVerificationMethod = 'pin' | 'link' | 'auto_link';
export type MediaVerificationStatus = 'waiting' | 'checking' | 'connected' | 'expired' | 'auto_failed';

export type DetectedMediaVerification = {
  method: MediaVerificationMethod;
  pin?: string;
  url?: string;
  /** 媒体が示す有効時間。示されないものは null。 */
  validHours: number | null;
};

type Rule = {
  subject: RegExp;
  method: MediaVerificationMethod;
  validHours: number | null;
  pin?: RegExp;
  url?: RegExp;
};

const RULES: Record<string, Rule> = {
  gurunavi: {
    subject: /［ぐるなび］［仮登録］メールアドレスを認証してください/,
    method: 'pin',
    validHours: null,
    pin: /■暗証番号[：:]\s*(\d{4,8})(?!\d)/,
  },
  retty: {
    subject: /通知先設定の確認/,
    method: 'link',
    validHours: 12,
    url: /https:\/\/owner\.retty\.me\/restaurant\/setting\/confirm-address\/\d{1,20}\?token=[A-Za-z0-9_-]{10,200}/,
  },
  tabelog: {
    subject: /メールアドレス登録のご確認【食べログ予約サービス】/,
    method: 'link',
    validHours: 24,
    url: /https:\/\/owner\.tabelog\.com\/tn\/config\/mail_auth\?token=[A-Za-z0-9]{10,200}/,
  },
  hotpepper: {
    subject: /機能メール〔仮〕登録/,
    method: 'auto_link',
    validHours: 24,
    url: /https:\/\/www\.cms\.hotpepper\.jp\/CLP\/cam030\/doMailRegister\?SP=[A-Za-z0-9]{1,40}&UI=[A-Za-z0-9]{1,200}/,
  },
};

/** 全角数字などをそろえてから見る。 */
function normalize(value: string): string {
  return value.normalize('NFKC').replace(/\r\n?/g, '\n');
}

/** 確認メールなら取り出した中身を、そうでなければ null を返す。 */
export function detectMediaVerification(
  mediaCode: string,
  subject: string,
  body: string,
): DetectedMediaVerification | null {
  const rule = RULES[mediaCode];
  if (!rule) return null;
  // 件名の判定は元の文字（全角の括弧を含む）で行う。
  if (!rule.subject.test(subject)) return null;
  if (rule.pin) {
    const match = normalize(body).match(rule.pin);
    // 番号やリンクが取り出せないものは確認メールとして扱わない（読めなかったものに回す）。
    return match ? { method: rule.method, pin: match[1], validHours: rule.validHours } : null;
  }
  const url = body.match(rule.url!)?.[0];
  return url ? { method: rule.method, url, validHours: rule.validHours } : null;
}

function expiresAt(receivedAt: Date, validHours: number | null): string | null {
  if (validHours === null) return null;
  return new Date(receivedAt.getTime() + validHours * 3_600_000).toISOString();
}

/** 新しい確認メールが届いたら、その店・その媒体の行を置き換える。 */
export async function recordMediaVerification(input: {
  env: Env['Bindings'];
  storeId: string;
  mediaId: string;
  inboundEmailId: string;
  detected: DetectedMediaVerification;
  receivedAt: Date;
}): Promise<{ id: string }> {
  const id = crypto.randomUUID();
  const receivedIso = input.receivedAt.toISOString();
  await dbFor(input.env, input.storeId).prepare(`INSERT INTO rt_media_verifications
      (id, store_id, media_id, method, status, pin, url, inbound_email_id, received_at, expires_at)
    VALUES (?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?)
    ON CONFLICT(store_id, media_id) DO UPDATE SET
      id = excluded.id, method = excluded.method, status = 'waiting', pin = excluded.pin, url = excluded.url,
      inbound_email_id = excluded.inbound_email_id, received_at = excluded.received_at,
      expires_at = excluded.expires_at, started_at = NULL, connected_at = NULL, updated_at = datetime('now')`).bind(
      id, input.storeId, input.mediaId, input.detected.method,
      input.detected.pin ?? null, input.detected.url ?? null, input.inboundEmailId,
      receivedIso, expiresAt(input.receivedAt, input.detected.validHours),
    ).run();
  await dbFor(input.env, input.storeId).prepare(`UPDATE rt_inbound_emails SET is_verification = 1 WHERE id = ?`)
    .bind(input.inboundEmailId).run();
  return { id };
}

/**
 * その媒体から確認メール以外のメールが届いたら、取り込みアドレスにつながったとみなす。
 * 接続済みの店でも、確認ページを開いた後に届いたら、残っている確認リンクを片付ける。
 */
export async function markMediaConnected(env: Env['Bindings'], storeId: string, mediaId: string): Promise<void> {
  await dbFor(env, storeId).prepare(`UPDATE rt_media_verifications
    SET status = 'connected', pin = NULL, url = NULL, connected_at = datetime('now'), updated_at = datetime('now')
    WHERE store_id = ? AND media_id = ?
      AND (status <> 'connected' OR (url IS NOT NULL AND started_at IS NOT NULL))`).bind(storeId, mediaId).run();
}

const AUTO_OPEN_TIMEOUT_MS = 10_000;
const MAX_READ_BYTES = 256 * 1024;

/**
 * ホットペッパーの確認リンクを開き、完了の画面かを確かめる。
 * 完了の文言があり、期限切れ・エラーの文言が無いときだけ接続済みにする。それ以外は手で開いてもらう。
 */
export async function openAutoVerificationLink(
  env: Env['Bindings'],
  storeId: string,
  mediaId: string,
  url: string,
  fetcher: typeof fetch = fetch,
): Promise<'connected' | 'auto_failed'> {
  let ok = false;
  try {
    const response = await fetcher(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(AUTO_OPEN_TIMEOUT_MS),
    });
    const text = (await response.text()).slice(0, MAX_READ_BYTES);
    ok = response.ok && /完了/.test(text) && !/有効期限|期限が切れ|エラー|失敗/.test(text);
  } catch {
    ok = false;
  }
  const status = ok ? 'connected' : 'auto_failed';
  await dbFor(env, storeId).prepare(ok
    ? `UPDATE rt_media_verifications SET status = 'connected', pin = NULL, url = NULL,
        connected_at = datetime('now'), updated_at = datetime('now')
      WHERE store_id = ? AND media_id = ? AND url = ?`
    : `UPDATE rt_media_verifications SET status = 'auto_failed', updated_at = datetime('now')
      WHERE store_id = ? AND media_id = ? AND url = ?`).bind(storeId, mediaId, url).run();
  return status;
}

export type MediaVerificationView = {
  id: string;
  method: MediaVerificationMethod;
  status: MediaVerificationStatus;
  pin: string | null;
  url: string | null;
  receivedAt: string;
  expiresAt: string | null;
  startedAt: string | null;
  connectedAt: string | null;
  /** Gmail の自動転送を申請したアドレス。 */
  requester: string | null;
};

/** DBの datetime('now') は世界標準時だが印が無い。印を付けて返し、画面で日本時間と取り違えないようにする。 */
function utcIso(value: string | null): string | null {
  return value && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(' ', 'T')}Z` : value;
}

/**
 * 店の確認の状態を読む。読む前に期限を過ぎたものを片付ける。
 * まだ押していない行は「期限切れ」にし、押した行は確認中のまま暗証番号・リンクだけ消す。
 */
export async function listMediaVerifications(
  env: Env['Bindings'],
  storeId: string,
): Promise<Map<string, MediaVerificationView>> {
  const db = dbFor(env, storeId);
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(`UPDATE rt_media_verifications SET status = 'expired', pin = NULL, url = NULL, updated_at = datetime('now')
      WHERE store_id = ? AND status IN ('waiting', 'auto_failed') AND expires_at IS NOT NULL
        AND julianday(expires_at) <= julianday(?)`).bind(storeId, now),
    db.prepare(`UPDATE rt_media_verifications SET pin = NULL, url = NULL, updated_at = datetime('now')
      WHERE store_id = ? AND status IN ('checking', 'connected') AND expires_at IS NOT NULL
        AND julianday(expires_at) <= julianday(?) AND (pin IS NOT NULL OR url IS NOT NULL)`).bind(storeId, now),
  ]);
  const { results } = await db.prepare(`SELECT id, media_id, method, status, pin, url, received_at, expires_at,
      started_at, connected_at, requester
    FROM rt_media_verifications WHERE store_id = ?`).bind(storeId).all<{
      id: string; media_id: string; method: MediaVerificationMethod; status: MediaVerificationStatus;
      pin: string | null; url: string | null; received_at: string; expires_at: string | null;
      started_at: string | null; connected_at: string | null; requester: string | null;
    }>();
  return new Map(results.map((row) => [row.media_id, {
    id: row.id, method: row.method, status: row.status, pin: row.pin, url: row.url,
    receivedAt: row.received_at, expiresAt: row.expires_at, startedAt: utcIso(row.started_at), connectedAt: utcIso(row.connected_at),
    requester: row.requester,
  }]));
}

/** 店が［コピー］［確認ページを開く］を押したら「確認中」にする。接続済みの店は、開いた日時だけを残す。 */
export async function startMediaVerification(
  env: Env['Bindings'],
  storeId: string,
  verificationId: string,
): Promise<boolean> {
  const result = await dbFor(env, storeId).prepare(`UPDATE rt_media_verifications
    SET status = CASE WHEN status = 'connected' THEN 'connected' ELSE 'checking' END, started_at = COALESCE(started_at, datetime('now')), updated_at = datetime('now')
    WHERE id = ? AND store_id = ? AND (status IN ('waiting', 'checking', 'auto_failed') OR (status = 'connected' AND url IS NOT NULL))
      AND (expires_at IS NULL OR julianday(expires_at) > julianday(?))`).bind(verificationId, storeId, new Date().toISOString()).run();
  return Boolean(result.meta.changes);
}
