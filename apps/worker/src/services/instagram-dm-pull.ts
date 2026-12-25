import type { D1Database } from '@cloudflare/workers-types';
import { logger } from '@line-crm/shared/server';
import { decryptInstagramCredential, instagramCanMessage, instagramGraph, type InstagramConfig } from './instagram.js';
import { saveInstagramAppReplies, type InstagramAppReply } from './instagram-app-replies.js';
import {
  INSTAGRAM_SENDER_PROFILE_WAIT_UNTIL_WINDOW_MS,
  normalizeInstagramSenderDisplayName,
  normalizeInstagramSenderUsername,
  saveInstagramSenderHints,
  syncSenderProfilesForConnection,
  syncSenderProfilesForConnections,
  type ConnectionSenderProfileSyncInput,
  type SenderProfileHint,
} from './instagram-sender-profile.js';

/**
 * Meta の会話（Conversations API）から、受け取ったDMと、Instagram のアプリから返した返信を取り込む。
 *
 * 受け口（Webhook）への通知は、アプリの審査が終わるまで届かないことがある。
 * 受信箱を開いたときにここで読み込めば、通知を待たずに DM を出せる。
 * 取り込む行は Webhook と同じ形・同じ番号で保存するので、あとから通知が届いても二重にならない。
 */
export const INSTAGRAM_DM_PULL_INTERVAL_MS = 60 * 1000;
const MAX_THREADS = 20;
const MAX_MESSAGES_PER_THREAD = 20;
const MAX_TEXT = 20000;

export type DmPullConnection = {
  id: string;
  version: number;
  line_account_id: string;
  instagram_id: string;
  user_token_encrypted: string;
  expires_at: string;
  scopes: string;
};

type MetaSender = { id?: unknown; username?: unknown; name?: unknown } | null;
type MetaMessage = { id?: unknown; message?: unknown; created_time?: unknown; from?: MetaSender };
type MetaThread = { messages?: { data?: unknown } | null; participants?: { data?: unknown } | null };

/** 最後に読み込んだ時刻の置き場。接続を解除したときにいっしょに消す。 */
export const instagramDmPulledAtKey = (connectionId: string) => `instagram.dm_pulled_at:${connectionId}`;

/** 取り込んでよい接続か（DMの許可があり、期限が切れていない）。 */
export function canPullInstagramDms(row: DmPullConnection, now = Date.now()): boolean {
  return instagramCanMessage(row.scopes) && Date.parse(row.expires_at) > now;
}

/** 前回から間隔が空いていれば、今回の時刻を記録して true を返す。同時に開いても1回だけ通す。 */
async function claimPull(db: D1Database, row: DmPullConnection, now: number): Promise<boolean> {
  const since = new Date(now - INSTAGRAM_DM_PULL_INTERVAL_MS).toISOString();
  const at = new Date(now).toISOString();
  const result = await db.prepare(`INSERT INTO account_settings(id,line_account_id,key,value) VALUES(?,?,?,?)
    ON CONFLICT(line_account_id,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
    WHERE account_settings.value < ?`)
    .bind(crypto.randomUUID(), row.line_account_id, instagramDmPulledAtKey(row.id), at, since).run();
  return (result.meta.changes ?? 0) > 0;
}

/** Meta の1件を、保存してよい受信DMの形にする。店側の送信や形の崩れたものは null。 */
export function inboundFromMeta(message: MetaMessage, businessId: string): { id: string; sender: string; text: string; receivedAt: string } | null {
  const id = message.id, text = message.message, sender = message.from?.id;
  if (typeof id !== 'string' || !id || id.length > 512) return null;
  if (typeof sender !== 'string' || !/^\d{1,24}$/.test(sender) || sender === businessId) return null;
  if (typeof text !== 'string' || !text || text.length > MAX_TEXT) return null;
  const time = typeof message.created_time === 'string' ? Date.parse(message.created_time) : NaN;
  if (!Number.isFinite(time)) return null;
  return { id, sender, text, receivedAt: new Date(time).toISOString() };
}

/** Meta の1件が店の返信なら、番号・本文・時刻を取り出す。お客さまのDMや形の崩れたものは null。 */
export function replyFromMeta(message: MetaMessage, businessId: string): Omit<InstagramAppReply, 'customerId'> | null {
  const id = message.id, text = message.message;
  if (message.from?.id !== businessId || typeof id !== 'string' || !id || typeof text !== 'string') return null;
  const time = typeof message.created_time === 'string' ? Date.parse(message.created_time) : NaN;
  return Number.isFinite(time) ? { messageId: id, text, sentAt: new Date(time).toISOString() } : null;
}

/** 会話の相手（お客さま）の番号。1人に決まらない会話は null。 */
function customerOf(messages: MetaMessage[], participants: MetaSender[], businessId: string): string | null {
  const ids = new Set([...messages.map((message) => message?.from?.id), ...participants.map((participant) => participant?.id)]
    .filter((id): id is string => typeof id === 'string' && /^\d{1,24}$/.test(id) && id !== businessId));
  return ids.size === 1 ? [...ids][0] : null;
}

function collectSenderHint(
  hints: Map<string, SenderProfileHint>,
  from: MetaSender | undefined,
  businessId: string,
): void {
  const senderId = from?.id;
  if (typeof senderId !== 'string' || !/^\d{1,24}$/.test(senderId) || senderId === businessId) return;
  const username = normalizeInstagramSenderUsername(from?.username);
  const name = normalizeInstagramSenderDisplayName(from?.name);
  const previous = hints.get(senderId);
  hints.set(senderId, {
    username: previous?.username ?? username,
    name: previous?.name ?? name,
  });
}

async function pullConversationMessages(
  db: D1Database,
  cfg: InstagramConfig,
  row: DmPullConnection,
  now: number,
): Promise<{ saved: number; token: string; senderHints: Map<string, SenderProfileHint> } | null> {
  if (!canPullInstagramDms(row, now)) return null;
  if (!(await claimPull(db, row, now))) return null;
  const token = await decryptInstagramCredential(row.user_token_encrypted, cfg.encryptionKey);
  const payload = await instagramGraph<{ data?: unknown }>(cfg, `${row.instagram_id}/conversations`, token, {
    platform: 'instagram',
    limit: String(MAX_THREADS),
    fields: `messages.limit(${MAX_MESSAGES_PER_THREAD}){id,message,created_time,from}`,
  });
  const threads = Array.isArray(payload.data) ? (payload.data as MetaThread[]).slice(0, MAX_THREADS) : [];
  const createdAt = new Date(now).toISOString();
  const senderHints = new Map<string, SenderProfileHint>();
  const replies: InstagramAppReply[] = [];
  let saved = 0;
  for (const thread of threads) {
    const participants = Array.isArray(thread?.participants?.data) ? (thread.participants!.data as MetaSender[]) : [];
    for (const participant of participants) {
      if (participant && typeof participant === 'object') collectSenderHint(senderHints, participant, row.instagram_id);
    }
    const messages = Array.isArray(thread?.messages?.data) ? (thread.messages!.data as MetaMessage[]).slice(0, MAX_MESSAGES_PER_THREAD) : [];
    const customerId = customerOf(messages, participants, row.instagram_id);
    for (const message of messages) {
      if (message && typeof message === 'object') collectSenderHint(senderHints, message.from, row.instagram_id);
      const inbound = message && typeof message === 'object' ? inboundFromMeta(message, row.instagram_id) : null;
      if (!inbound) {
        const reply = customerId && message && typeof message === 'object' ? replyFromMeta(message, row.instagram_id) : null;
        if (customerId && reply) replies.push({ ...reply, customerId });
        continue;
      }
      // Meta の応答を待つ間に接続の番号が直った時は、前の番号では入れない。次の読み込みで正しい番号で入る。
      const result = await db.prepare(
        'INSERT OR IGNORE INTO instagram_messages(id,line_account_id,connection_id,instagram_id,sender_id,recipient_id,content,attachments_json,received_at,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM instagram_connections WHERE id=? AND instagram_id=?)',
      ).bind(inbound.id, row.line_account_id, row.id, row.instagram_id, inbound.sender, row.instagram_id, inbound.text, '[]', inbound.receivedAt, createdAt, row.id, row.instagram_id).run();
      saved += result.meta.changes ?? 0;
    }
  }
  await saveInstagramAppReplies(db, row, replies, now);
  await saveInstagramSenderHints(
    db,
    {
      connectionId: row.id,
      connectionVersion: row.version,
      lineAccountId: row.line_account_id,
      instagramId: row.instagram_id,
    },
    senderHints,
    now,
  );
  return { saved, token, senderHints };
}

/**
 * 1つの接続について、最近の会話から受信DMを取り込む。保存した件数を返す。
 * 間隔内の2回目や、DMの許可が無い接続では何もしない。
 */
export async function pullInstagramDms(
  db: D1Database,
  cfg: InstagramConfig,
  row: DmPullConnection,
  now = Date.now(),
): Promise<number> {
  const syncDeadlinePerfMs = performance.now() + INSTAGRAM_SENDER_PROFILE_WAIT_UNTIL_WINDOW_MS;
  const pulled = await pullConversationMessages(db, cfg, row, now);
  if (!pulled) return 0;
  if (performance.now() < syncDeadlinePerfMs) {
    await syncSenderProfilesForConnection(db, cfg, {
      connectionId: row.id,
      connectionVersion: row.version,
      lineAccountId: row.line_account_id,
      instagramId: row.instagram_id,
      token: pulled.token,
      hints: pulled.senderHints,
      now,
      deadlinePerfMs: syncDeadlinePerfMs,
      hintsAlreadySaved: true,
    });
  }
  return pulled.saved;
}

/** LINEアカウントのDMの許可がある接続をすべて取り込む。失敗は一覧の表示を止めず、固定の名前だけを記録する。 */
export async function pullInstagramDmsForAccount(db: D1Database, cfg: InstagramConfig | null, lineAccountId: string): Promise<void> {
  if (!cfg) return;
  const syncDeadlinePerfMs = performance.now() + INSTAGRAM_SENDER_PROFILE_WAIT_UNTIL_WINDOW_MS;
  const rows = await db.prepare('SELECT id,version,line_account_id,instagram_id,user_token_encrypted,expires_at,scopes FROM instagram_connections WHERE line_account_id=? ORDER BY sort_order, id')
    .bind(lineAccountId).all<DmPullConnection>();
  const profileInputs: ConnectionSenderProfileSyncInput[] = [];
  for (const row of rows.results ?? []) {
    try {
      const pulled = await pullConversationMessages(db, cfg, row, Date.now());
      if (pulled) {
        profileInputs.push({
          connectionId: row.id,
          connectionVersion: row.version,
          lineAccountId: row.line_account_id,
          instagramId: row.instagram_id,
          token: pulled.token,
          hints: pulled.senderHints,
        });
      }
    } catch (error) {
      // 中身は記録しない。合鍵の失効だけは見分けられるよう、固定の名前を分ける。
      if (error && typeof error === 'object' && 'code' in error && error.code === 'meta_authorization_failed') logger.warn('instagram_dm_pull_failed.meta_authorization_failed');
      else logger.warn('instagram_dm_pull_failed');
    }
  }
  if (profileInputs.length > 0 && performance.now() < syncDeadlinePerfMs) {
    try {
      await syncSenderProfilesForConnections(db, cfg, profileInputs, {
        deadlinePerfMs: syncDeadlinePerfMs,
        hintsAlreadySaved: true,
      });
    } catch {
      logger.warn('instagram_sender_profile_fetch_failed');
    }
  }
}
