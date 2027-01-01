import { inboundMessageFingerprint } from '../features/daily-retention/index.js';
import PostalMime from 'postal-mime';
import { logger } from '@line-crm/shared/server';
import type { Env } from '../worker-env.js';
import { accountFeatureOffExclusionSql } from '@line-crm/db';
import { dbFor } from './db-router.js';
import { verifyDkimForDomain } from './dkim-verify.js';
import {
  findRestaurantMediaBySender,
  processStoredRestaurantEmail,
  type RestaurantMediaRow,
} from './restaurant-reservation-email.js';
import {
  GMAIL_FORWARDING_SENDER,
  findForwardedMedia,
  parseGmailForwardingRequest,
  recordGmailForwardingRequest,
} from './restaurant-gmail-forwarding.js';
import { expireHeldReservationEmails } from './restaurant-media-email-import.js';

const LOCAL_PART_PREFIX = 'r-';
const RANDOM_LENGTH = 32;
// 宛先を小文字化するメール基盤でも照合できるよう、発行値は小文字英数字に限定する。
const RANDOM_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const RANDOM_ACCEPT_LIMIT = Math.floor(256 / RANDOM_ALPHABET.length) * RANDOM_ALPHABET.length;
const REISSUE_GRACE_DAYS = 90;
const DEFAULT_RAW_MAIL_RETENTION_DAYS = 90;
const MAX_RAW_MAIL_RETENTION_DAYS = 3_650;
const RETENTION_BATCH_SIZE = 1_000;
const RETENTION_MAX_PER_RUN = 5_000;

type IntakeAddressRow = {
  store_id: string;
  status: 'active' | 'revoked';
  is_active: number;
};

type ListedIntakeAddressRow = {
  id: string;
  store_id: string;
  local_part: string;
  status: 'active';
  created_at: string;
  revoked_at: string | null;
};

export type RestaurantIntakeAddress = {
  id: string;
  storeId: string;
  localPart: string;
  address: string;
  status: 'active';
  createdAt: string;
  revokedAt: string | null;
};

type InboundEmailRow = {
  id: string;
  message_id: string;
  store_id: string | null;
  r2_key: string;
  status: 'storing' | 'stored' | 'received' | 'quarantined' | 'storage_failed' | 'raw_deleted';
  size_bytes: number;
  quarantine_reason: string | null;
};

export class RestaurantIntakeConfigurationError extends Error {
  constructor() {
    super('RESTAURANT_INTAKE_DOMAIN_NOT_CONFIGURED');
    this.name = 'RestaurantIntakeConfigurationError';
  }
}

function recipientParts(recipient: string): { localPart: string; domain: string } | null {
  const normalized = recipient.trim().toLowerCase();
  const separator = normalized.lastIndexOf('@');
  if (separator <= 0 || separator === normalized.length - 1) return null;
  return {
    localPart: normalized.slice(0, separator),
    domain: normalized.slice(separator + 1),
  };
}

function configuredDomain(env: Env['Bindings']): string | null {
  const domain = env.RESTAURANT_INTAKE_DOMAIN?.trim().toLowerCase() || '';
  if (!domain || domain.includes('@') || !/^[a-z0-9.-]+$/.test(domain)) return null;
  return domain;
}

function safeObjectKeySegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_');
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** 宛先のローカル部だけで、飲食店向けcatch-allの対象かを判定する。 */
export function isRestaurantIntakeRecipient(recipient: string): boolean {
  return recipientParts(recipient)?.localPart.startsWith(LOCAL_PART_PREFIX) ?? false;
}

/**
 * 推測困難な取り込み専用ローカル部を作る。
 * modulo biasを避けるため、62の倍数に収まらない乱数値は捨てる。
 */
export function generateRestaurantIntakeLocalPart(): string {
  let token = '';
  while (token.length < RANDOM_LENGTH) {
    const bytes = new Uint8Array(RANDOM_LENGTH - token.length);
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte >= RANDOM_ACCEPT_LIMIT) continue;
      token += RANDOM_ALPHABET[byte % RANDOM_ALPHABET.length];
      if (token.length === RANDOM_LENGTH) break;
    }
  }
  return `${LOCAL_PART_PREFIX}${token}`;
}

export async function issueRestaurantIntakeAddress(
  env: Env['Bindings'],
  storeId: string,
): Promise<{ id: string; storeId: string; localPart: string; address: string; graceDays: number }> {
  const domain = configuredDomain(env);
  if (!domain) throw new RestaurantIntakeConfigurationError();

  const db = dbFor(env, storeId);
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = crypto.randomUUID();
    const localPart = generateRestaurantIntakeLocalPart();
    try {
      await db.batch([
        db.prepare(`INSERT INTO rt_intake_addresses (id, local_part, store_id)
          VALUES (?, ?, ?)`).bind(id, localPart, storeId),
        db.prepare(`UPDATE rt_intake_addresses
          SET revoked_at = datetime('now', '+${REISSUE_GRACE_DAYS} days')
          WHERE store_id = ? AND id <> ? AND status = 'active' AND revoked_at IS NULL`).bind(storeId, id),
      ]);
      return {
        id,
        storeId,
        localPart,
        address: `${localPart}@${domain}`,
        graceDays: REISSUE_GRACE_DAYS,
      };
    } catch (error) {
      if (!/unique constraint/i.test(String(error)) || attempt === 4) throw error;
    }
  }
  throw new Error('INTAKE_ADDRESS_GENERATION_FAILED');
}

/**
 * 店舗で現在受信できる取り込みアドレスだけを返す。
 * 再発行後の旧アドレスも、90日の猶予中は有効なので一覧に残す。
 */
export async function listRestaurantIntakeAddresses(
  env: Env['Bindings'],
  storeId: string,
): Promise<RestaurantIntakeAddress[]> {
  const domain = configuredDomain(env);
  if (!domain) throw new RestaurantIntakeConfigurationError();

  const { results } = await dbFor(env, storeId).prepare(`SELECT
      id, store_id, local_part, status, created_at, revoked_at
    FROM rt_intake_addresses
    WHERE store_id = ?
      AND status = 'active'
      AND (revoked_at IS NULL OR datetime(revoked_at) > datetime('now'))
    ORDER BY CASE WHEN revoked_at IS NULL THEN 0 ELSE 1 END, created_at DESC, id DESC`).bind(
      storeId,
    ).all<ListedIntakeAddressRow>();

  return results.map((row) => ({
    id: row.id,
    storeId: row.store_id,
    localPart: row.local_part,
    address: `${row.local_part}@${domain}`,
    status: row.status,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  }));
}

async function storeRawEmail(
  message: ForwardableEmailMessage,
  env: Env['Bindings'],
  objectKey: string,
  customMetadata?: Record<string, string>,
): Promise<void> {
  // Email Routing は25MiB超を先に拒むが、Worker の128MB内で複製を増やさないよう MIME を文字列や ArrayBuffer にしない。stream を保ち、R2 へ正規の rawSize を渡す。
  const fixedLength = new FixedLengthStream(message.rawSize);
  const pipeAbort = new AbortController();
  const pipePromise = message.raw.pipeTo(fixedLength.writable, { signal: pipeAbort.signal });
  try {
    if (!env.RAW_MAIL) throw new Error('RAW_MAIL binding is not configured');
    await env.RAW_MAIL.put(objectKey, fixedLength.readable, {
      httpMetadata: { contentType: 'message/rfc822' },
      customMetadata,
    });
    await pipePromise;
  } catch (error) {
    // R2 が本文を読む前に拒んだ場合、背圧で止まらないよう一度限りの元 stream を解放する。
    pipeAbort.abort(error);
    await fixedLength.readable.cancel(error).catch(() => undefined);
    await pipePromise.catch(() => undefined);
    throw error;
  }
}

function inboundMessageId(message: ForwardableEmailMessage): string {
  return message.headers.get('message-id')?.trim() || `email-${crypto.randomUUID()}`;
}

async function claimInboundEmail(
  env: Env['Bindings'],
  messageId: string,
  storeId: string | null,
  sizeBytes: number,
  quarantineReason: string | null,
): Promise<{ inserted: true; id: string } | { inserted: false; row: InboundEmailRow }> {
  const db = dbFor(env, storeId);
  const id = crypto.randomUUID();
  const fingerprint = await inboundMessageFingerprint(messageId);
  const inserted = await db.prepare(`INSERT INTO rt_inbound_emails
    (id, message_id, store_id, r2_key, status, size_bytes, quarantine_reason)
    SELECT ?, ?, ?, '', 'storing', ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM rt_inbound_emails WHERE message_id = ?)
    ON CONFLICT(message_id) DO NOTHING`).bind(
      id,
      messageId,
      storeId,
      Math.max(0, sizeBytes),
      quarantineReason,
      fingerprint,
    ).run();
  if (inserted.meta.changes) return { inserted: true, id };

  const row = await db.prepare(`SELECT id, message_id, store_id, r2_key, status,
      size_bytes, quarantine_reason
    FROM rt_inbound_emails WHERE message_id IN (?, ?) LIMIT 1`).bind(messageId, fingerprint).first<InboundEmailRow>();
  if (!row) throw new Error('INBOUND_EMAIL_IDEMPOTENCY_ROW_MISSING');
  return { inserted: false, row };
}

async function markRawStorageFailure(
  env: Env['Bindings'],
  storeId: string | null,
  inboundId: string,
  error: unknown,
): Promise<void> {
  try {
    await dbFor(env, storeId).prepare(`UPDATE rt_inbound_emails
      SET status = 'storage_failed', r2_key = '' WHERE id = ?`).bind(inboundId).run();
  } catch (recordError) {
    logger.error("restaurant_email.record_storage_failure_failed");
  }
}

async function discardDuplicateRawStream(message: ForwardableEmailMessage): Promise<void> {
  try {
    await message.raw.cancel('duplicate_message_id');
  } catch {
    // 重複メールは既存R2原文を正本とする。cancel失敗で受信結果は変えない。
  }
}

async function quarantineRestaurantEmail(
  message: ForwardableEmailMessage,
  env: Env['Bindings'],
  reason: string,
  parts: { localPart: string; domain: string } | null,
  storeId: string | null = null,
  options: { keepRaw?: boolean } = {},
): Promise<{ quarantined: true; duplicate: boolean; objectKey: string }> {
  const receivedAt = new Date().toISOString();
  const messageId = inboundMessageId(message);
  const keepRaw = options.keepRaw ?? true;
  const objectKey = keepRaw ? `restaurant-intake-quarantine/${receivedAt.slice(0, 10)}/${crypto.randomUUID()}.eml` : '';
  const claim = await claimInboundEmail(env, messageId, storeId, message.rawSize, reason);
  if (!claim.inserted) {
    await discardDuplicateRawStream(message);
    return { quarantined: true, duplicate: true, objectKey: claim.row.r2_key };
  }

  if (keepRaw) {
    try {
      await storeRawEmail(message, env, objectKey, {
        reason,
        localPart: parts?.localPart ?? '',
        domain: parts?.domain ?? '',
        rawSize: String(message.rawSize),
      });
    } catch (error) {
      await markRawStorageFailure(env, storeId, claim.id, error);
      throw error;
    }
  }
  await dbFor(env, storeId).prepare(`UPDATE rt_inbound_emails
    SET r2_key = ?, status = 'quarantined' WHERE id = ?`).bind(objectKey, claim.id).run();
  logger.warn("restaurant_email_quarantined");
  return { quarantined: true, duplicate: false, objectKey };
}

async function storeRestaurantReservationEmail(
  message: ForwardableEmailMessage,
  env: Env['Bindings'],
  storeId: string,
  media: RestaurantMediaRow,
): Promise<{ storeId: string; quarantined: false; duplicate: boolean; objectKey: string }> {
  const externalEventId = inboundMessageId(message);
  const fingerprint = await sha256Hex(`${storeId}\n${externalEventId}`);
  const objectKey = `restaurant-intake/${safeObjectKeySegment(storeId)}/${fingerprint}.eml`;
  const claim = await claimInboundEmail(env, externalEventId, storeId, message.rawSize, null);
  if (!claim.inserted) {
    await discardDuplicateRawStream(message);
    return {
      storeId,
      quarantined: false,
      duplicate: true,
      objectKey: claim.row.r2_key || objectKey,
    };
  }

  try {
    await storeRawEmail(message, env, objectKey);
  } catch (error) {
    await markRawStorageFailure(env, storeId, claim.id, error);
    throw error;
  }

  await dbFor(env, storeId).prepare(`UPDATE rt_inbound_emails
    SET r2_key = ?, status = 'stored', media_id = ? WHERE id = ?`).bind(objectKey, media.id, claim.id).run();

  const eventId = crypto.randomUUID();
  const inserted = await dbFor(env, storeId).prepare(`INSERT INTO rt_sync_events
    (id, store_id, provider, external_event_id, payload_json, status)
    VALUES (?, ?, 'email', ?, ?, 'received')
    ON CONFLICT(store_id, provider, external_event_id) DO NOTHING`).bind(
      eventId,
      storeId,
      externalEventId,
      JSON.stringify({
        objectKey,
        rawSize: message.rawSize,
        recipient: message.to,
        media: media.code,
        dateHeader: message.headers.get('date') ?? null,
      }),
    ).run();

  await dbFor(env, storeId).prepare(`UPDATE rt_inbound_emails
    SET status = 'received' WHERE id = ?`).bind(claim.id).run();

  if (inserted.meta.changes) {
    await processStoredRestaurantEmail({
      env,
      storeId,
      inboundEmailId: claim.id,
      eventId,
      objectKey,
      media,
      fallbackSubject: message.headers.get('subject') ?? '',
      fallbackDate: message.headers.get('date'),
    });
  }

  return {
    storeId,
    quarantined: false,
    duplicate: !inserted.meta.changes,
    objectKey,
  };
}

/** 表の差出人（From）からメールアドレスだけを取り出す。表示名やかっこ書きは使わない。 */
export function headerFromAddress(value: string | null | undefined): string | null {
  if (!value) return null;
  const angled = value.match(/<\s*([^<>\s]+@[^<>\s]+)\s*>/);
  const address = (angled?.[1] ?? value.match(/[^\s<>"(),;:]+@[^\s<>"(),;:]+/)?.[0] ?? '').trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address) ? address : null;
}

/** 署名を確かめるために読み込む原文の上限。予約サイトの通知は数KBなので、これを超えるメールは確かめずに隔離へ回す。 */
const DKIM_VERIFY_MAX_BYTES = 512 * 1024;

/**
 * 上限以下の原文だけを読み込み、あとの保存でもう一度読めるように、同じ中身を毎回新しく流す形に替える。
 * 上限を超えるメールは読まずに null を返す（原文はそのまま流せる）。
 */
async function bufferSmallRawMessage(message: ForwardableEmailMessage): Promise<{ message: ForwardableEmailMessage; text: string } | null> {
  if (message.rawSize > DKIM_VERIFY_MAX_BYTES) return null;
  const reader = message.raw.getReader();
  const bytes = new Uint8Array(message.rawSize);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.byteLength > bytes.byteLength) {
      await reader.cancel('raw_size_mismatch');
      throw new Error('RAW_SIZE_MISMATCH');
    }
    bytes.set(value, length);
    length += value.byteLength;
  }
  const filled = bytes.subarray(0, length);
  const buffered = new Proxy(message, {
    get(target, key) {
      if (key === 'raw') return new Response(filled).body;
      if (key === 'rawSize') return length;
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { message: buffered, text: new TextDecoder('latin1').decode(filled) };
}

/** 配送用の差出人が合っていても、署名を必ず確かめる予約サイト。 */
const SIGNATURE_REQUIRED_MEDIA = new Set(['ikyu']);

/**
 * 表の差出人（From）で媒体を見分ける。From は送る人が自由に書けるので、
 * その差出人のドメインで DKIM 署名が合格したときだけ使う。
 */
async function findRestaurantMediaByHeaderFrom(
  env: Env['Bindings'],
  message: ForwardableEmailMessage,
  storeId: string,
): Promise<{ media: Awaited<ReturnType<typeof findRestaurantMediaBySender>>; message: ForwardableEmailMessage; reason?: string }> {
  const address = headerFromAddress(message.headers.get('from'));
  if (!address || address === message.from.trim().toLowerCase()) return { media: null, message };
  const media = await findRestaurantMediaBySender(env, address, storeId);
  if (!media) return { media: null, message };
  const buffered = await bufferSmallRawMessage(message);
  if (!buffered) return { media: null, message };
  const dkim = await verifyDkimForDomain(buffered.text, address.slice(address.lastIndexOf('@') + 1));
  return {
    media: dkim.pass ? media : null,
    message: buffered.message,
    ...(!dkim.pass && SIGNATURE_REQUIRED_MEDIA.has(media.code) ? { reason: 'media_signature_failed' } : {}),
  };
}

/** 差出人のドメインの署名を確かめ、読み直せる形のメールを返す。 */
async function verifySignedBy(message: ForwardableEmailMessage, domain: string): Promise<{ pass: boolean; message: ForwardableEmailMessage; text: string }> {
  const buffered = await bufferSmallRawMessage(message);
  if (!buffered) return { pass: false, message, text: '' };
  return { pass: (await verifyDkimForDomain(buffered.text, domain)).pass, ...buffered };
}

/**
 * Gmail の自動転送の確認メール。予約サイトのメールとは別に扱い、確認リンクと申請元だけを残す。
 * リンクが入った原文は保存しない。読めない・署名が合わないものは理由だけを残し、接続済みには数えない。
 */
async function receiveGmailForwardingRequest(
  message: ForwardableEmailMessage,
  env: Env['Bindings'],
  parts: { localPart: string; domain: string },
  storeId: string,
): Promise<Awaited<ReturnType<typeof receiveRestaurantIntakeEmail>>> {
  const media = await findForwardedMedia(env, storeId);
  const signed = media ? await verifySignedBy(message, 'google.com') : null;
  const mail = signed?.pass ? await PostalMime.parse(Uint8Array.from(signed.text, (character) => character.charCodeAt(0))) : null;
  const request = mail ? parseGmailForwardingRequest(mail.subject ?? '', mail.text ?? '', message.to) : null;
  if (!media || !request) {
    return quarantineRestaurantEmail(signed?.message ?? message, env, media ? 'gmail_forwarding_unreadable' : 'media_unknown', parts, storeId, { keepRaw: false });
  }
  const claim = await claimInboundEmail(env, inboundMessageId(message), storeId, message.rawSize, null);
  // 前の回が確認の記録の手前で止まった行（storing のまま）は、再送されたときに記録をやり直す。
  const inboundEmailId = claim.inserted ? claim.id : claim.row.status === 'storing' && claim.row.store_id === storeId ? claim.row.id : null;
  if (inboundEmailId) {
    await recordGmailForwardingRequest({ env, storeId, mediaId: media.id, inboundEmailId, request, receivedAt: new Date() });
  }
  return { storeId, quarantined: false, duplicate: !inboundEmailId, objectKey: '' };
}

/** catch-allで届いた飲食店向けメールを店舗へ結び付け、原文をストリーム保存する。 */
export async function receiveRestaurantIntakeEmail(
  message: ForwardableEmailMessage,
  env: Env['Bindings'],
): Promise<
  | { storeId: string; quarantined: false; duplicate: boolean; objectKey: string }
  | { quarantined: true; duplicate: boolean; objectKey: string }
> {
  const parts = recipientParts(message.to);
  const domain = configuredDomain(env);
  if (!parts || !domain) {
    return quarantineRestaurantEmail(message, env, 'domain_not_configured', parts);
  }
  if (parts.domain !== domain) {
    return quarantineRestaurantEmail(message, env, 'domain_mismatch', parts);
  }

  const row = await dbFor(env).prepare(`SELECT store_id, status,
      CASE WHEN status = 'active' AND (revoked_at IS NULL OR revoked_at > datetime('now'))
        THEN 1 ELSE 0 END AS is_active
    FROM rt_intake_addresses WHERE local_part = ? LIMIT 1`).bind(parts.localPart).first<IntakeAddressRow>();

  if (!row || !row.is_active) {
    return quarantineRestaurantEmail(
      message,
      env,
      row?.status === 'revoked' ? 'address_revoked' : 'address_unknown_or_expired',
      parts,
      row?.store_id ?? null,
    );
  }
  if (headerFromAddress(message.headers.get('from')) === GMAIL_FORWARDING_SENDER) {
    return receiveGmailForwardingRequest(message, env, parts, row.store_id);
  }
  let media = await findRestaurantMediaBySender(env, message.from, row.store_id);
  if (media && SIGNATURE_REQUIRED_MEDIA.has(media.code)) {
    const signed = await verifySignedBy(message, message.from.slice(message.from.lastIndexOf('@') + 1).trim().toLowerCase());
    message = signed.message;
    if (!signed.pass) return quarantineRestaurantEmail(message, env, 'media_signature_failed', parts, row.store_id);
  }
  let unknownReason = 'media_unknown';
  if (!media) {
    // 予約サイトの多くは配送会社（SendGrid・Amazon SES など）経由で送るため、配送用の差出人
    // （エンベロープ）はサイトのアドレスにならない。見つからないときは、署名を確かめたうえで
    // 表の差出人（From）でも見分ける。原文を読んだので、以降は読み直せる形のメールを使う。
    const byHeader = await findRestaurantMediaByHeaderFrom(env, message, row.store_id);
    media = byHeader.media;
    message = byHeader.message;
    unknownReason = byHeader.reason ?? unknownReason;
  }
  if (!media) {
    return quarantineRestaurantEmail(message, env, unknownReason, parts, row.store_id);
  }
  return storeRestaurantReservationEmail(message, env, row.store_id, media);
}

function rawMailRetentionDays(env: Env['Bindings']): number {
  const raw = env.RAW_MAIL_RETENTION_DAYS?.trim();
  if (!raw) return DEFAULT_RAW_MAIL_RETENTION_DAYS;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_RAW_MAIL_RETENTION_DAYS) {
    return DEFAULT_RAW_MAIL_RETENTION_DAYS;
  }
  return parsed;
}

/** 6時間cronから呼び、期限超過の保留メールと原文をR2から破棄する。 */
export async function deleteExpiredRestaurantRawEmails(
  env: Env['Bindings'],
  options: { now?: Date; maxPerRun?: number } = {},
): Promise<{ checked: number; deleted: number; failed: number; retentionDays: number }> {
  const retentionDays = rawMailRetentionDays(env);
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000).toISOString();
  const maxPerRun = Math.max(1, Math.min(options.maxPerRun ?? RETENTION_MAX_PER_RUN, RETENTION_MAX_PER_RUN));
  const db = dbFor(env);

  const heldExpired = await expireHeldReservationEmails(env, { now, maxPerRun });
  let checked = heldExpired.checked;
  let deleted = heldExpired.deleted;
  let failed = heldExpired.failed;
  if (failed > 0) {
    return { checked, deleted, failed, retentionDays };
  }

  // 店が分からない予約メールは、運営が件数を確かめて承認するまで原文を残す。
  const keepUnattributed = env.DAILY_UNATTRIBUTED_RETENTION_APPROVED === 'true' ? '' : 'AND e.store_id IS NOT NULL';
  while (checked < maxPerRun) {
    const limit = Math.min(RETENTION_BATCH_SIZE, maxPerRun - checked);
    // 30日期限の管理台帳がある原文は、専用の削除処理と監査が完了するまで他の経路で消さない。
    const { results } = await db.prepare(`SELECT e.id, e.r2_key
      FROM rt_inbound_emails e LEFT JOIN rt_stores st ON st.id = e.store_id
      WHERE e.r2_key <> '' AND datetime(e.received_at) < datetime(?)
        ${keepUnattributed}
        AND NOT ${accountFeatureOffExclusionSql('st.line_account_id', 'restaurant_test')}
        AND NOT EXISTS (
          SELECT 1 FROM rt_held_reservation_emails h
          WHERE h.inbound_email_id = e.id
            AND h.state <> 'expired'
        )
      ORDER BY e.received_at, e.id
      LIMIT ?`).bind(cutoff, limit).all<{ id: string; r2_key: string }>();
    if (results.length === 0) break;
    checked += results.length;

    try {
      if (!env.RAW_MAIL) throw new Error('RAW_MAIL binding is not configured');
      await env.RAW_MAIL.delete(results.map((row) => row.r2_key));
      for (let offset = 0; offset < results.length; offset += 100) {
        await db.batch(results.slice(offset, offset + 100).map((row) => db.prepare(`UPDATE rt_inbound_emails
          SET r2_key = '', status = 'raw_deleted'
          WHERE id = ? AND r2_key = ?`).bind(row.id, row.r2_key)));
      }
      deleted += results.length;
    } catch (error) {
      failed += results.length;
      logger.error("restaurant_email.delete_expired_raw_mail_failed");
      break;
    }
  }

  return { checked, deleted, failed, retentionDays };
}
