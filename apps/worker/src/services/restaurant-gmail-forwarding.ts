import type { Env } from '../worker-env.js';
import { dbFor } from './db-router.js';

/**
 * 店の Gmail から一休のメールを自動転送するときに届く、Google の確認メール。
 * 転送先（取り込みアドレス）に届くので、確認リンクと申請した Gmail だけを取り出して店の画面に出す。
 */

export const GMAIL_FORWARDING_SENDER = 'forwarding-noreply@google.com';
/** 転送でつなぐ予約サイト。通知先に musubo のアドレスを直接入れられないもの。 */
const FORWARDED_MEDIA_CODE = 'ikyu';
/** Google は期限を示さない。古いリンクを出し続けないための musubo 側の期限。 */
const VALID_DAYS = 7;

const CONFIRM_URL = /https:\/\/mail-settings\.google\.com\/mail\/vf-[A-Za-z0-9%_.~/-]{10,400}/;
const ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

export type GmailForwardingRequest = { url: string; requester: string };

/** 英語・日本語のどちらの文面でも、決まった形の確認リンクと、最初に出る申請元のアドレスで読む。 */
export function parseGmailForwardingRequest(subject: string, body: string, recipient: string): GmailForwardingRequest | null {
  const url = body.match(CONFIRM_URL)?.[0];
  const own = recipient.trim().toLowerCase();
  const requester = `${body}\n${subject}`.match(ADDRESS)
    ?.map((address) => address.toLowerCase())
    .find((address) => address !== own && !address.endsWith('@google.com'));
  return url && requester ? { url, requester } : null;
}

export async function findForwardedMedia(env: Env['Bindings'], storeId: string): Promise<{ id: string } | null> {
  return dbFor(env, storeId).prepare(`SELECT id FROM rt_media
    WHERE code = ? AND tenant_id IS NULL AND is_active = 1 LIMIT 1`).bind(FORWARDED_MEDIA_CODE).first<{ id: string }>();
}

/**
 * 確認の行を置き換える。すでに一休のメールが届いている店は「接続済み」のまま、
 * 新しい申請（別の Gmail への切り替えなど）のリンクだけを持つ。
 */
export async function recordGmailForwardingRequest(input: {
  env: Env['Bindings'];
  storeId: string;
  mediaId: string;
  inboundEmailId: string;
  request: GmailForwardingRequest;
  receivedAt: Date;
}): Promise<void> {
  const db = dbFor(input.env, input.storeId);
  const received = await db.prepare(`SELECT 1 AS found FROM rt_inbound_emails
    WHERE store_id = ? AND media_id = ? AND is_verification = 0
      AND COALESCE(quarantine_reason, '') <> 'unprocessed:media_store_mismatch' LIMIT 1`)
    .bind(input.storeId, input.mediaId).first<{ found: number }>();
  const status = received ? 'connected' : 'waiting';
  const expiresAt = new Date(input.receivedAt.getTime() + VALID_DAYS * 86_400_000).toISOString();
  await db.batch([
    db.prepare(`INSERT INTO rt_media_verifications
        (id, store_id, media_id, method, status, url, requester, inbound_email_id, received_at, expires_at)
      VALUES (?, ?, ?, 'link', ?, ?, ?, ?, ?, ?)
      ON CONFLICT(store_id, media_id) DO UPDATE SET
        id = excluded.id, method = 'link', pin = NULL, url = excluded.url, requester = excluded.requester,
        status = CASE WHEN rt_media_verifications.status = 'connected' THEN 'connected' ELSE excluded.status END,
        inbound_email_id = excluded.inbound_email_id, received_at = excluded.received_at,
        expires_at = excluded.expires_at, started_at = NULL, updated_at = datetime('now')`).bind(
        crypto.randomUUID(), input.storeId, input.mediaId, status, input.request.url, input.request.requester,
        input.inboundEmailId, input.receivedAt.toISOString(), expiresAt,
      ),
    db.prepare(`UPDATE rt_inbound_emails SET is_verification = 1, media_id = ?, status = 'received' WHERE id = ?`)
      .bind(input.mediaId, input.inboundEmailId),
  ]);
}
