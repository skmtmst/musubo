import { parseOffsetPaging, buildOffsetListResponse } from '../lib/list-paging.js';
import { logger, tracedFetch as fetch } from '@line-crm/shared/server';
import { inputError, inputJsonBoundary, inputShapeErrors } from '../lib/input-errors.js';
/**
 * 飲食店向け「Googleビジネス」第3段：投稿（最新情報・イベント・特典）。
 * 設計正本：Googleビジネス正本.pen GB-4（MAozg）/ GB-5（fxNNJ・hZb3O）/ GB-6（sZEnK）
 *           / GB-7（Z2XI3）/ GB-8（x3GFSa）/ GB-14（jqSak）
 *
 * 考え方
 * - 投稿は rt_google_posts に1行＝1投稿として持つ。「案（draft）→ 確認 → 送信」は第2段と同じ流れだが、
 *   送信は更新ではなく作成（Local Posts APIには冪等キーが無い）。競合検出ではなく重複検出になる。
 * - 送信直前に必ずGoogle側の最新を取り直し、pending_confirmの行に限りcontent_fingerprintで照合してから
 *   作成する（同じ内容を二重に送らない）。
 * - 公開は「今すぐ」と「日時を指定」。日時を指定した投稿は確認のあと「予約」になり、時刻を過ぎた最初の
 *   定期処理（publishDueGooglePosts）が Google へ出す（Local Posts API に予約の口は無い）。
 *   繰り返し開催・公開後の編集・動画は受け付けない。
 * - 画像は社内の登録メディアから選ぶ（Local Postsのmediaはpublic URLのsourceUrlしか対応しないため）。
 * - 書き込みは GOOGLE_BUSINESS_WRITE_ENABLED=true の環境だけ。送信・削除は owner / admin だけ。
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { getMediaById } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { requireRole } from '../middleware/role-guard.js';
import { auditLog } from '../lib/audit-log.js';
import { dbFor } from '../services/db-router.js';
import { createFeatureJobGate } from '../services/feature-enforcement.js';
import { GoogleBusinessError, type RequestOptions } from '../services/google-business.js';
import { todayIn } from '../services/google-business-profile.js';
import {
  createLocalPost,
  deleteLocalPost,
  fingerprintOfGooglePost,
  listLocalPosts,
  postFingerprintOf,
  validatePostDraft,
  type GooglePost,
  type LocalPostKind,
  type PostCta,
  type PostCtaType,
  type PostDraft,
  type PostOffer,
  type PostSchedule,
} from '../services/google-business-posts.js';
import {
  InstagramError,
  decryptInstagramCredential,
  instagramCanPublish,
  instagramConfig,
  instagramImageUrl,
  instagramPublish,
  instagramUrlDetail,
} from '../services/instagram.js';
import {
  accessTokenFor,
  accessTokenForConnection,
  connectionForEnv,
  fail,
  googleAccessGuard,
  googleErrorResponse,
  nowIso,
  requireConnectedStore,
  setConnectionStatus,
  setConnectionStatusForEnv,
  storeFor,
  writeEnabled,
  type StoreContext,
} from './restaurant-google.js';

export const restaurantGooglePosts = new Hono<Env>();
restaurantGooglePosts.use('/api/restaurant-test/google/*', googleAccessGuard);

const LIST_LIMIT_MAX = 100;

/**
 * 検証では指定されたLINEアカウントの投稿作成だけを許可し、他のGoogle書き込みは停止する。
 * 許可先はカンマ区切りで複数書ける。
 */
function postWriteEnabled(env: Env['Bindings'], store: StoreContext): boolean {
  if (writeEnabled(env)) return true;
  if (env.DEPLOY_ENV !== 'staging' || !store.lineAccountId) return false;
  const testAccountIds = (env.GOOGLE_BUSINESS_POST_TEST_LINE_ACCOUNT_ID ?? '')
    .split(',').map((id) => id.trim()).filter(Boolean);
  return testAccountIds.includes(store.lineAccountId);
}

type PostStatus = 'draft' | 'scheduled' | 'pending_confirm' | 'accepted' | 'published' | 'rejected' | 'failed' | 'cancelled' | 'deleted';
type PostFilter = 'all' | 'draft' | 'published' | 'attention' | 'scheduled';

interface PostRow {
  id: string;
  confirmation_revision: number;
  store_id: string;
  /** どのGoogle接続で作った・取り込んだ投稿か。解除で接続が消えた行は NULL になる（772）。 */
  connection_id: string | null;
  kind: LocalPostKind | 'alert';
  origin: 'admin' | 'google';
  summary: string;
  title: string | null;
  event_start_date: string | null;
  event_start_time: string | null;
  event_end_date: string | null;
  event_end_time: string | null;
  cta_type: PostCtaType | 'none' | null;
  cta_url: string | null;
  coupon_code: string | null;
  redeem_online_url: string | null;
  terms_conditions: string | null;
  media_json: string;
  publish_mode: 'now' | 'scheduled';
  publish_at: string | null;
  status: PostStatus;
  google_post_name: string | null;
  google_state: string | null;
  search_url: string | null;
  google_create_time: string | null;
  google_update_time: string | null;
  content_fingerprint: string | null;
  // Instagram 同時投稿（611）。instagram_status の 'pending' は裏で送信中、'skipped' はまだ使わないが
  // additive-only 規約で CHECK を後から広げられないため列の側には最初から入れてある。
  instagram_enabled: number;
  instagram_caption: string | null;
  instagram_status: 'none' | 'pending' | 'published' | 'failed' | 'skipped';
  instagram_media_id: string | null;
  instagram_permalink: string | null;
  instagram_error: string | null;
  instagram_published_at: string | null;
  request_id: string | null;
  staff_id: string | null;
  staff_name: string | null;
  error: string | null;
  created_at: string;
  sent_at: string | null;
  published_at: string | null;
  checked_at: string | null;
  deleted_at: string | null;
  updated_at: string;
}

interface MediaRef {
  mediaId: string;
  filename: string;
  sourceUrl: string;
}

interface MediaOriginals {
  googleMediaId: string | null;
  instagramMediaId: string | null;
}

/**
 * 2枚目からの画像（Instagram にだけ出す）。mediaId は切り取った後の画像、originalMediaId は切り取る前の画像。
 * Google の投稿は1枚目だけなので、media（Google 用）には入れず、media_json の中に別に持つ。
 */
interface InstagramExtraMedia {
  mediaId: string;
  originalMediaId: string | null;
}

/** 1つの投稿に入れられる画像は10枚まで（Instagram の決まり）。2枚目からはここまで。 */
const INSTAGRAM_EXTRA_MEDIA_MAX = 9;

function parseInstagramExtras(value: unknown): InstagramExtraMedia[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const entry = item as Record<string, unknown> | null;
    if (!entry || typeof entry.mediaId !== 'string' || !entry.mediaId) return [];
    return [{ mediaId: entry.mediaId, originalMediaId: typeof entry.originalMediaId === 'string' && entry.originalMediaId ? entry.originalMediaId : null }];
  });
}

function parseMediaStorage(json: string): { media: MediaRef[]; originals: MediaOriginals; instagramExtras: InstagramExtraMedia[] } {
  const empty: MediaOriginals = { googleMediaId: null, instagramMediaId: null };
  try {
    const parsed = JSON.parse(json) as unknown;
    if (Array.isArray(parsed)) return { media: parsed as MediaRef[], originals: empty, instagramExtras: [] };
    if (!parsed || typeof parsed !== 'object') return { media: [], originals: empty, instagramExtras: [] };
    const stored = parsed as { media?: unknown; originals?: Record<string, unknown>; instagramExtras?: unknown };
    return {
      instagramExtras: parseInstagramExtras(stored.instagramExtras),
      media: Array.isArray(stored.media) ? stored.media as MediaRef[] : [],
      originals: {
        googleMediaId: typeof stored.originals?.googleMediaId === 'string' ? stored.originals.googleMediaId : null,
        instagramMediaId: typeof stored.originals?.instagramMediaId === 'string' ? stored.originals.instagramMediaId : null,
      },
    };
  } catch { return { media: [], originals: empty, instagramExtras: [] }; }
}

function parseMedia(json: string): MediaRef[] {
  return parseMediaStorage(json).media;
}

/** Google側から届いた画像URL（sourceUrl）を media_json 用に変換する。Google発の画像には社内の登録メディアIDが無い。 */
function mediaRefsFromUrls(urls: string[]): MediaRef[] {
  return urls.map((url) => ({ mediaId: '', filename: '', sourceUrl: url }));
}

/** DB行 → 投稿案（Googleへ送る形）。 */
function draftFromRow(row: PostRow): PostDraft {
  const schedule: PostSchedule | null =
    row.event_start_date && row.event_start_time && row.event_end_date && row.event_end_time
      ? { startDate: row.event_start_date, startTime: row.event_start_time, endDate: row.event_end_date, endTime: row.event_end_time }
      : null;
  const cta: PostCta | null = row.cta_type && row.cta_type !== 'none' ? { type: row.cta_type, url: row.cta_url } : null;
  const offer: PostOffer | null =
    row.kind === 'offer' ? { couponCode: row.coupon_code, redeemOnlineUrl: row.redeem_online_url, termsConditions: row.terms_conditions } : null;
  return {
    kind: row.kind === 'alert' ? 'standard' : row.kind,
    summary: row.summary,
    title: row.title,
    schedule,
    cta,
    offer,
    media: parseMedia(row.media_json).map((m) => ({ sourceUrl: m.sourceUrl })),
  };
}

/** 送信中（pending）のまま、裏の処理が終わらなかったとみなすまでの時間。これを過ぎたら失敗として見せ、再送できるようにする。 */
export const INSTAGRAM_PENDING_STALE_MS = 2 * 60 * 1000;
/** 予約できるのは今から1分より先、90日先まで。 */
const SCHEDULE_MIN_LEAD_MS = 60 * 1000;
const SCHEDULE_MAX_AHEAD_MS = 90 * 24 * 60 * 60 * 1000;
/** 定期処理が止まっていて時刻から丸1日を過ぎた予約は、黙って出さずに失敗にする。 */
export const SCHEDULE_MISSED_MS = 24 * 60 * 60 * 1000;

/** 送信中のまま置き去りになった行か。裏の処理は応答後およそ30秒までしか動けないので、2分たてば終わっていない。 */
function instagramPendingStale(row: PostRow, now = Date.now()): boolean {
  if (row.instagram_status !== 'pending') return false;
  const since = Date.parse(row.updated_at);
  return !Number.isFinite(since) || now - since >= INSTAGRAM_PENDING_STALE_MS;
}

/**
 * 画面では同時投稿をなし・送信中・済み・失敗の4つで示すため、DB の状態をまとめる。送信前は none とし、未接続の店でも同じ形を返す。
 * 送信中（pending）は、Google の公開を返したあと裏で Instagram へ出している間。2分たっても終わらなければ失敗として見せる。
 * 設計図 ★V8-B U1X7T2・HEEN9、instagram-crosspost-background.pen と照合する。
 */
function publicInstagram(row: PostRow) {
  const { originals, instagramExtras } = parseMediaStorage(row.media_json);
  const stale = instagramPendingStale(row);
  const status =
    row.instagram_status === 'published'
      ? 'published'
      : row.instagram_status === 'failed' || row.instagram_status === 'skipped' || stale
        ? 'failed'
        : row.instagram_status === 'pending'
          ? 'sending'
          : 'none';
  return {
    enabled: row.instagram_enabled === 1,
    caption: row.instagram_caption,
    mediaId: row.instagram_media_id,
    originalMediaId: originals.instagramMediaId,
    extraMedia: instagramExtras,
    status,
    permalink: row.instagram_permalink,
    error: stale ? 'instagram_timeout' : row.instagram_error,
  };
}

function publicPost(row: PostRow) {
  const storedMedia = parseMediaStorage(row.media_json);
  return {
    id: row.id,
    confirmationRevision: row.confirmation_revision,
    kind: row.kind,
    origin: row.origin,
    summary: row.summary,
    title: row.title,
    schedule:
      row.event_start_date && row.event_start_time && row.event_end_date && row.event_end_time
        ? { startDate: row.event_start_date, startTime: row.event_start_time, endDate: row.event_end_date, endTime: row.event_end_time }
        : null,
    cta: row.cta_type && row.cta_type !== 'none' ? { type: row.cta_type, url: row.cta_url } : null,
    offer: row.kind === 'offer' ? { couponCode: row.coupon_code, redeemOnlineUrl: row.redeem_online_url, termsConditions: row.terms_conditions } : null,
    media: storedMedia.media.map((item) => ({ ...item, originalMediaId: storedMedia.originals.googleMediaId })),
    instagram: publicInstagram(row),
    publishMode: row.publish_mode,
    publishAt: row.publish_at,
    status: row.status,
    googleState: row.google_state,
    searchUrl: row.search_url,
    staffName: row.staff_name,
    error: row.error,
    createdAt: row.created_at,
    sentAt: row.sent_at,
    // Google 側で作られた投稿の published_at は取り込んだ時刻なので、Google の作成日時を公開日として返す。
    publishedAt: row.origin === 'google' && row.google_create_time ? row.google_create_time : row.published_at,
    updatedAt: row.updated_at,
  };
}

async function postFor(c: Context<Env>, storeId: string, id: string): Promise<PostRow | null> {
  return dbFor(c.env, storeId).prepare('SELECT * FROM rt_google_posts WHERE id = ? AND store_id = ? LIMIT 1').bind(id, storeId).first<PostRow>();
}

async function storeTimeZone(c: Context<Env>, storeId: string): Promise<string> {
  const row = await dbFor(c.env, storeId).prepare('SELECT timezone FROM rt_stores WHERE id = ? LIMIT 1').bind(storeId).first<{ timezone: string | null }>();
  return row?.timezone || 'Asia/Tokyo';
}

/** GB-8：登録メディア（社内）から選んだ画像を投稿用に解決する。参照するだけで元ファイルは変更しない。 */
async function resolveMedia(c: Context<Env>, store: StoreContext, mediaId: string | null): Promise<{ ok: true; media: MediaRef[] } | { ok: false; error: string }> {
  if (!mediaId) return { ok: true, media: [] };
  const media = await getMediaById(dbFor(c.env), mediaId, store.lineAccountId);
  if (!media || media.kind !== 'image' || media.archived_at) return { ok: false, error: '登録メディアに画像が見つかりません' };
  const workerUrl = c.env.WORKER_URL || new URL(c.req.url).origin;
  const sourceUrl = media.public_url ?? `${workerUrl}/images/${media.r2_key}`;
  return { ok: true, media: [{ mediaId: media.id, filename: media.filename, sourceUrl }] };
}

interface DraftInput {
  kind: LocalPostKind;
  summary: string;
  title: string | null;
  schedule: PostSchedule | null;
  cta: PostCta | null;
  offer: PostOffer | null;
  mediaId: string | null;
  mediaOriginalId: string | null;
  /** 公開方法。日時を指定したときだけ publishAt（UTC の ISO 文字列）を持つ。 */
  publishMode: 'now' | 'scheduled';
  publishAt: string | null;
  /** Instagram へも同時に出すか。`caption` が null なら Google の本文をそのまま使う。 */
  instagram: { enabled: boolean; caption: string | null; mediaId: string | null; originalMediaId: string | null; extraMedia: InstagramExtraMedia[] };
}

function parseDraftInput(body: Record<string, unknown>): DraftInput | null {
  const kind = body.kind;
  if (kind !== 'standard' && kind !== 'event' && kind !== 'offer') return null;
  const summary = typeof body.summary === 'string' ? body.summary : '';
  const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : null;
  const rawSchedule = body.schedule as Record<string, unknown> | undefined;
  const schedule: PostSchedule | null =
    rawSchedule && typeof rawSchedule.startDate === 'string' && typeof rawSchedule.startTime === 'string' && typeof rawSchedule.endDate === 'string' && typeof rawSchedule.endTime === 'string'
      ? { startDate: rawSchedule.startDate, startTime: rawSchedule.startTime, endDate: rawSchedule.endDate, endTime: rawSchedule.endTime }
      : null;
  const rawCta = body.cta as Record<string, unknown> | undefined;
  const ctaTypes: PostCtaType[] = ['book', 'order', 'shop', 'learn_more', 'sign_up', 'call'];
  const cta: PostCta | null =
    rawCta && typeof rawCta.type === 'string' && (ctaTypes as string[]).includes(rawCta.type)
      ? { type: rawCta.type as PostCtaType, url: typeof rawCta.url === 'string' && rawCta.url ? rawCta.url : null }
      : null;
  const rawOffer = body.offer as Record<string, unknown> | undefined;
  const offer: PostOffer | null =
    kind === 'offer'
      ? {
          couponCode: typeof rawOffer?.couponCode === 'string' && rawOffer.couponCode ? rawOffer.couponCode : null,
          redeemOnlineUrl: typeof rawOffer?.redeemOnlineUrl === 'string' && rawOffer.redeemOnlineUrl ? rawOffer.redeemOnlineUrl : null,
          termsConditions: typeof rawOffer?.termsConditions === 'string' && rawOffer.termsConditions ? rawOffer.termsConditions : null,
        }
      : null;
  const mediaId = typeof body.mediaId === 'string' && body.mediaId ? body.mediaId : null;
  const mediaOriginalId = typeof body.mediaOriginalId === 'string' && body.mediaOriginalId ? body.mediaOriginalId : null;
  const rawInstagram = body.instagram as Record<string, unknown> | null | undefined;
  const instagram = {
    enabled: rawInstagram?.enabled === true,
    caption: typeof rawInstagram?.caption === 'string' && rawInstagram.caption.trim() ? rawInstagram.caption.trim() : null,
    mediaId: typeof rawInstagram?.mediaId === 'string' && rawInstagram.mediaId ? rawInstagram.mediaId : null,
    originalMediaId: typeof rawInstagram?.originalMediaId === 'string' && rawInstagram.originalMediaId ? rawInstagram.originalMediaId : null,
    extraMedia: parseInstagramExtras(rawInstagram?.extraMedia),
  };
  const publishMode: 'now' | 'scheduled' = body.publishMode === 'scheduled' ? 'scheduled' : 'now';
  const publishAtMs = typeof body.publishAt === 'string' ? Date.parse(body.publishAt) : Number.NaN;
  const publishAt = publishMode === 'scheduled' && Number.isFinite(publishAtMs) ? new Date(publishAtMs).toISOString() : null;
  return { kind, summary, title, schedule, cta, offer, mediaId, mediaOriginalId, instagram, publishMode, publishAt };
}

/** 日時を指定した下書きの決まり。過ぎた日時かどうかは、予約する（確認の）ときに見る。 */
function publishAtDraftError(input: DraftInput): string | null {
  return input.publishMode === 'scheduled' && !input.publishAt ? '公開する日時を入力してください' : null;
}

function serializeMedia(media: MediaRef[], input: DraftInput): string {
  return JSON.stringify({ media, originals: {
    googleMediaId: input.mediaOriginalId,
    instagramMediaId: input.instagram.enabled ? input.instagram.originalMediaId : null,
  }, instagramExtras: input.instagram.enabled ? input.instagram.extraMedia : [] });
}

async function insertDraft(c: Context<Env>, store: StoreContext, input: DraftInput, media: MediaRef[]): Promise<PostRow> {
  const id = crypto.randomUUID();
  const staff = c.get('staff');
  await dbFor(c.env, store.id)
    .prepare(
      `INSERT INTO rt_google_posts
         (id, store_id, kind, summary, title, event_start_date, event_start_time, event_end_date, event_end_time,
          cta_type, cta_url, coupon_code, redeem_online_url, terms_conditions, media_json,
          instagram_enabled, instagram_caption, instagram_media_id, publish_mode, publish_at, status, staff_id, staff_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
    )
    .bind(
      id,
      store.id,
      input.kind,
      input.summary,
      input.title,
      input.schedule?.startDate ?? null,
      input.schedule?.startTime ?? null,
      input.schedule?.endDate ?? null,
      input.schedule?.endTime ?? null,
      input.cta?.type ?? null,
      input.cta?.url ?? null,
      input.offer?.couponCode ?? null,
      input.offer?.redeemOnlineUrl ?? null,
      input.offer?.termsConditions ?? null,
      serializeMedia(media, input),
      input.instagram.enabled ? 1 : 0,
      input.instagram.caption,
      input.instagram.enabled ? (input.instagram.mediaId ?? input.mediaId) : null,
      input.publishMode,
      input.publishAt,
      staff?.id ?? null,
      staff?.name ?? null,
    )
    .run();
  return (await postFor(c, store.id, id))!;
}

async function updateDraft(c: Context<Env>, store: StoreContext, id: string, input: DraftInput, media: MediaRef[]): Promise<void> {
  await dbFor(c.env, store.id)
    .prepare(
      `UPDATE rt_google_posts SET
         confirmation_revision = confirmation_revision + 1, kind = ?, summary = ?, title = ?, event_start_date = ?, event_start_time = ?, event_end_date = ?, event_end_time = ?,
         cta_type = ?, cta_url = ?, coupon_code = ?, redeem_online_url = ?, terms_conditions = ?, media_json = ?,
         instagram_enabled = ?, instagram_caption = ?, instagram_media_id = ?, publish_mode = ?, publish_at = ?, updated_at = ?
       WHERE id = ? AND store_id = ?`,
    )
    .bind(
      input.kind,
      input.summary,
      input.title,
      input.schedule?.startDate ?? null,
      input.schedule?.startTime ?? null,
      input.schedule?.endDate ?? null,
      input.schedule?.endTime ?? null,
      input.cta?.type ?? null,
      input.cta?.url ?? null,
      input.offer?.couponCode ?? null,
      input.offer?.redeemOnlineUrl ?? null,
      input.offer?.termsConditions ?? null,
      serializeMedia(media, input),
      input.instagram.enabled ? 1 : 0,
      input.instagram.caption,
      input.instagram.enabled ? (input.instagram.mediaId ?? input.mediaId) : null,
      input.publishMode,
      input.publishAt,
      nowIso(),
      id,
      store.id,
    )
    .run();
}

type PostStatusPatch = Partial<{ status: PostStatus; connectionId: string | null; error: string | null; requestId: string | null; sentAt: string | null; publishedAt: string | null; checkedAt: string | null; deletedAt: string | null; contentFingerprint: string | null; googlePostName: string | null; googleState: string | null; searchUrl: string | null; googleCreateTime: string | null; googleUpdateTime: string | null; origin: 'admin' | 'google'; mediaJson: string; instagramStatus: PostRow['instagram_status']; instagramPermalink: string | null; instagramError: string | null; instagramPublishedAt: string | null }>;

async function setStatusForEnv(env: Env['Bindings'], storeId: string, id: string, patch: PostStatusPatch): Promise<void> {
  const sets: string[] = ['updated_at = ?'];
  const values: unknown[] = [nowIso()];
  const columns: Record<string, unknown> = {
    status: patch.status,
    // どの接続で送った投稿かを確定させる。画面の見た目は変わらないので visible には入れない
    // （ここで版を上げると、画面を開いたままの利用者の送信が版違いで弾かれる）。
    connection_id: patch.connectionId,
    error: patch.error,
    request_id: patch.requestId,
    sent_at: patch.sentAt,
    published_at: patch.publishedAt,
    checked_at: patch.checkedAt,
    deleted_at: patch.deletedAt,
    content_fingerprint: patch.contentFingerprint,
    google_post_name: patch.googlePostName,
    google_state: patch.googleState,
    search_url: patch.searchUrl,
    google_create_time: patch.googleCreateTime,
    google_update_time: patch.googleUpdateTime,
    origin: patch.origin,
    media_json: patch.mediaJson,
    instagram_status: patch.instagramStatus,
    instagram_permalink: patch.instagramPermalink,
    instagram_error: patch.instagramError,
    instagram_published_at: patch.instagramPublishedAt,
  };
  const visible = new Set(['status', 'error', 'sent_at', 'published_at', 'deleted_at', 'google_post_name', 'google_state', 'search_url', 'origin', 'media_json', 'instagram_status', 'instagram_permalink', 'instagram_error', 'instagram_published_at']);
  const comparisons: string[] = [], comparisonValues: unknown[] = [];
  for (const [column, value] of Object.entries(columns)) {
    if (value === undefined) continue;
    if (visible.has(column)) { comparisons.push(`${column} IS NOT ?`); comparisonValues.push(value); }
    sets.push(`${column} = ?`);
    values.push(value);
  }
  values.push(id, storeId);
  await dbFor(env, storeId)
    .prepare(`UPDATE rt_google_posts SET confirmation_revision = confirmation_revision + CASE WHEN ${comparisons.length ? comparisons.join(' OR ') : '0'} THEN 1 ELSE 0 END, ${sets.join(', ')} WHERE id = ? AND store_id = ?`)
    .bind(...comparisonValues, ...values)
    .run();
}

async function setStatus(c: Context<Env>, storeId: string, id: string, patch: PostStatusPatch): Promise<void> {
  await setStatusForEnv(c.env, storeId, id, patch);
}

// ---------- GB-4：Instagram 同時投稿 ----------

/** 接続1件ぶん。instagram_connections は line_accounts を参照する本体DBの表。 */
interface InstagramConnectionRow {
  instagram_id: string;
  page_token_encrypted: string;
  scopes: string | null;
  expires_at: string;
  data_access_expires_at: string | null;
}

/**
 * Instagram だけの失敗で Google の公開まで取り消さないよう、例外を投げず instagram_status / instagram_error に分類済みの結果を保存する。
 * 再送は画面から行い、Meta の応答本文やトークンは error 列へ入れない。設計図 ★V8-B U1X7T2・HEEN9 と照合する。
 */
async function crossPostToInstagram(c: Context<Env>, store: StoreContext, row: PostRow): Promise<void> {
  // 応答を返したあとに裏で動くことがあるので、リクエストから読む値は最初に控える。
  await crossPostToInstagramForEnv(c.env, c.env.WORKER_URL || new URL(c.req.url).origin, store, row);
}

/** 画面からの公開と、予約の定期処理の両方から使う。 */
async function crossPostToInstagramForEnv(env: Env['Bindings'], origin: string, store: StoreContext, row: PostRow): Promise<void> {
  try {
    const cfg = instagramConfig(env);
    if (!cfg) throw new InstagramError('instagram_unconfigured', 503);
    const connection = await dbFor(env)
      .prepare(
        // 772で接続が複数持てるようになったので、並び順を決めて同時投稿の宛先を固定する
        // （並びを書かないと複数接続のとき宛先が実行ごとに変わりうる）。
        // 宛先を画面から選ぶ口は、UIの承認を取ってから別に足す。
        `SELECT instagram_id, page_token_encrypted, scopes, expires_at, data_access_expires_at
           FROM instagram_connections WHERE line_account_id = ? ORDER BY sort_order, id LIMIT 1`,
      )
      .bind(store.lineAccountId)
      .first<InstagramConnectionRow>();
    if (!connection) throw new InstagramError('instagram_not_connected', 409);
    if (
      Date.parse(connection.expires_at) <= Date.now() ||
      (connection.data_access_expires_at != null && Date.parse(connection.data_access_expires_at) <= Date.now())
    )
      throw new InstagramError('meta_token_expired', 409);
    // 投稿の許可を持たない古い接続は、同じ接続ボタンで取り直させる。
    if (!instagramCanPublish(connection.scopes ?? '')) throw new InstagramError('instagram_publish_not_granted', 403);

    // 下書き時に選んだ画像をそのまま使う。後から参照できるよう instagram_media_id に控えてある。
    const mediaId = row.instagram_media_id ?? parseMedia(row.media_json)[0]?.mediaId ?? null;
    const media = mediaId ? await getMediaById(dbFor(env), mediaId, store.lineAccountId) : null;
    if (!media || media.kind !== 'image' || media.archived_at)
      throw new InstagramError('instagram_image_unavailable', 422);

    const sourceUrl = media.public_url ?? `${origin}/images/${media.r2_key}`;
    const imageUrl = await instagramImageUrl(env, { r2Key: media.r2_key, sourceUrl, origin });
    // 2枚目からの画像。1枚でも読めなければ、欠けたまま出さずに失敗にする。
    const extraImageUrls: string[] = [];
    for (const extra of parseMediaStorage(row.media_json).instagramExtras.slice(0, INSTAGRAM_EXTRA_MEDIA_MAX)) {
      const extraMedia = await getMediaById(dbFor(env), extra.mediaId, store.lineAccountId);
      if (!extraMedia || extraMedia.kind !== 'image' || extraMedia.archived_at)
        throw new InstagramError('instagram_image_unavailable', 422);
      const extraSource = extraMedia.public_url ?? `${origin}/images/${extraMedia.r2_key}`;
      extraImageUrls.push(await instagramImageUrl(env, { r2Key: extraMedia.r2_key, sourceUrl: extraSource, origin }));
    }
    const pageToken = await decryptInstagramCredential(connection.page_token_encrypted, cfg.encryptionKey);
    // Instagram 用の文章が無ければ Google の本文をそのまま使う。
    const published = await instagramPublish(cfg, connection.instagram_id, pageToken, {
      imageUrl,
      extraImageUrls,
      caption: row.instagram_caption ?? row.summary,
    });
    // instagram_media_id は再送で同じ画像を引くための社内メディアIDなので、Meta 側のIDで上書きしない。
    await setStatusForEnv(env, store.id, row.id, {
      instagramStatus: 'published',
      instagramPermalink: published.permalink,
      instagramError: null,
      instagramPublishedAt: nowIso(),
    });
  } catch (error) {
    const code = error instanceof InstagramError ? error.code : 'instagram_failed';
    const detail = error instanceof InstagramError ? instagramUrlDetail(error.detail) : null;
    const status = /(?:^| )status=([0-9]{3})(?= |$)/.exec(detail ?? '');
    const upstreamCode = /(?:^| )code=([0-9]{1,9})(?= |$)/.exec(detail ?? '');
    const upstreamSubcode = /(?:^| )subcode=([0-9]{1,9})(?= |$)/.exec(detail ?? '');
    const event = detail?.includes('/media_publish') ? 'instagram.cross_post.publish.failed' : detail?.includes('/media') ? 'instagram.cross_post.container.failed' : 'instagram.cross_post.other.failed';
    logger.warn(event, {
      status: status ? Number(status[1]) : undefined,
      upstreamCode: upstreamCode ? Number(upstreamCode[1]) : undefined,
      upstreamSubcode: upstreamSubcode ? Number(upstreamSubcode[1]) : undefined,
    });
    await setStatusForEnv(env, store.id, row.id, { instagramStatus: 'failed', instagramError: code, instagramPermalink: null });
  }
}

/** 下書き保存のときの Instagram 側の決まり（画面の検証と同じ内容をサーバーでも見る）。 */
function instagramDraftError(input: DraftInput): string | null {
  if (!input.instagram.enabled) return null;
  if (!input.instagram.mediaId && !input.mediaId) return 'Instagram にも投稿するときは、画像を1枚選んでください';
  if (input.instagram.caption && input.instagram.caption.length > 2200)
    return 'Instagram 用の文章は2,200文字までです';
  if (input.instagram.extraMedia.length > INSTAGRAM_EXTRA_MEDIA_MAX) return '画像は10枚までです';
  return null;
}

// ---------- GB-4：一覧 ----------

restaurantGooglePosts.get('/api/restaurant-test/google/posts', async (c) => {
  const store = await storeFor(c);
  if (!store) return fail(c, 404, 'このLINEアカウントに店舗が紐付いていません');
  const filter = (c.req.query('filter') ?? 'all') as PostFilter;
  const kind = c.req.query('kind') ?? 'all';
  const { page, limit: perPage } = parseOffsetPaging({ limit: c.req.query('per_page'), page: c.req.query('page') }, { defaultLimit: 20, limitPolicy: { format: 'integer-prefix', fallback: 'falsy', minimum: 1, maximum: LIST_LIMIT_MAX }, pagePolicy: { format: 'integer-prefix', fallback: 'falsy', minimum: 1 } });

  const rows = (await dbFor(c.env, store.id).prepare('SELECT * FROM rt_google_posts WHERE store_id = ? ORDER BY created_at DESC LIMIT 1000').bind(store.id).all<PostRow>()).results;

  const byKind = (r: PostRow) => kind === 'all' || r.kind === kind;
  const byFilter = (r: PostRow) =>
    filter === 'all' ||
    (filter === 'draft' && r.status === 'draft') ||
    (filter === 'published' && r.status === 'published') ||
    (filter === 'attention' && (r.status === 'rejected' || r.status === 'failed')) ||
    (filter === 'scheduled' && r.status === 'scheduled');
  // deleted（Googleから消えた／削除した）も「すべて」には残す。理由が分からないまま消えたように
  // 見えないようにするため。
  const filtered = rows.filter((r) => byKind(r) && byFilter(r));
  const counts = {
    all: rows.length,
    draft: rows.filter((r) => r.status === 'draft').length,
    published: rows.filter((r) => r.status === 'published').length,
    attention: rows.filter((r) => r.status === 'rejected' || r.status === 'failed').length,
    scheduled: rows.filter((r) => r.status === 'scheduled').length,
  };
  const staff = c.get('staff');
  const responseItems = filtered.slice((page - 1) * perPage, page * perPage).map(publicPost);
  return c.json(buildOffsetListResponse({ success: true,
    posts: responseItems,
    total: filtered.length,
    page,
    perPage,
    counts,
    writeEnabled: postWriteEnabled(c.env, store),
    permissions: { canPublish: (staff?.role === 'owner' || staff?.role === 'admin') && !staff.readOnly }, items: responseItems, paging: { limit: perPage, offset: (page - 1) * perPage }, sort: [{ field: 'createdAt', direction: 'desc' }] }));
});

// ---------- 取り込み（sync） ----------

/**
 * Google側の投稿一覧をDBへ写す。手動sync（下のエンドポイント）と定期再同期の両方から使う。
 *
 * 取り込み元の接続のぶんだけを見る。店舗の全投稿を相手にすると、同じ店舗の別の接続で
 * 作った投稿が「Google側に無い」と判定され、黙って削除済みになる。
 * 接続が分からない行（接続解除で connection_id が空になった行）は、名前の突き合わせには
 * 使うが削除判定の対象にしない。
 */
export async function applyGooglePostsSync(
  env: Env['Bindings'],
  connection: { id: string; store_id: string },
  googlePosts: GooglePost[],
): Promise<void> {
  const storeId = connection.store_id;
  const rows = (await dbFor(env, storeId)
    .prepare('SELECT * FROM rt_google_posts WHERE store_id = ? AND (connection_id = ? OR connection_id IS NULL)')
    .bind(storeId, connection.id)
    .all<PostRow>()).results;
  const byName = new Map(rows.filter((r) => r.google_post_name).map((r) => [r.google_post_name as string, r]));
  const seenNames = new Set<string>();
  const now = nowIso();

  for (const post of googlePosts) {
    seenNames.add(post.name);
    const stateStatus: PostStatus = post.state === 'LIVE' ? 'published' : post.state === 'REJECTED' ? 'rejected' : post.state === 'SCHEDULED' ? 'scheduled' : 'accepted';
    const existing = byName.get(post.name);
    if (existing) {
      await setStatusForEnv(env, storeId, existing.id, {
        status: stateStatus,
        googleState: post.state,
        searchUrl: post.searchUrl,
        googleUpdateTime: post.updateTime,
        checkedAt: now,
        publishedAt: stateStatus === 'published' && !existing.published_at ? now : undefined,
        // Google発の投稿（origin='google'）はGoogle側が正なので、画像も毎回最新化する（過去の取りこぼし分もここで自己修復する）。
        // アプリ発（origin='admin'）は社内の登録メディア参照を保持するため触らない。
        mediaJson: existing.origin === 'google' ? JSON.stringify(mediaRefsFromUrls(post.mediaUrls)) : undefined,
      });
      continue;
    }
    // pending_confirm の行に限り、送信直後にできた投稿を指紋で照合して確定させる（結果不明の解消）。
    let matched: PostRow | null = null;
    for (const row of rows) {
      if (row.status !== 'pending_confirm' || !row.content_fingerprint || !row.sent_at) continue;
      if (row.google_post_name) continue;
      if (post.createTime && post.createTime < row.sent_at) continue;
      if ((await fingerprintOfGooglePost(post)) === row.content_fingerprint) {
        matched = row;
        break;
      }
    }
    if (matched) {
      await setStatusForEnv(env, storeId, matched.id, {
        status: stateStatus,
        googlePostName: post.name,
        googleState: post.state,
        searchUrl: post.searchUrl,
        googleCreateTime: post.createTime,
        googleUpdateTime: post.updateTime,
        checkedAt: now,
        publishedAt: stateStatus === 'published' ? now : undefined,
      });
      continue;
    }
    // Google側で直接作られた投稿。編集はさせず、一覧に「Googleで作成」として出す。
    const id = crypto.randomUUID();
    await dbFor(env, storeId)
      .prepare(
        `INSERT INTO rt_google_posts
           (id, store_id, connection_id, kind, origin, summary, title, media_json, status, google_post_name, google_state, search_url,
            google_create_time, google_update_time, checked_at, published_at)
         VALUES (?, ?, ?, ?, 'google', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        storeId,
        connection.id,
        post.kind === 'unknown' || post.kind === 'alert' ? 'standard' : post.kind,
        post.summary,
        post.title,
        JSON.stringify(mediaRefsFromUrls(post.mediaUrls)),
        stateStatus,
        post.name,
        post.state,
        post.searchUrl,
        post.createTime,
        post.updateTime,
        now,
        stateStatus === 'published' ? now : null,
      )
      .run();
  }

  // Google側から消えた公開済み投稿を検知する。消すのは取り込み元の接続の行だけ。
  // connection_id が空の行（解除で接続が消えた行）は、どの接続のものか分からないので
  // 「Google側に無い」と断定できない。名前の突き合わせには使うが削除判定はしない。
  for (const row of rows) {
    if (row.connection_id !== connection.id) continue;
    if (row.status === 'published' && row.google_post_name && !seenNames.has(row.google_post_name)) {
      await setStatusForEnv(env, storeId, row.id, { status: 'deleted', deletedAt: now, checkedAt: now });
    }
  }
}

restaurantGooglePosts.post('/api/restaurant-test/google/posts/sync', inputJsonBoundary(), async (c) => {
  const ctx = await requireConnectedStore(c);
  if (ctx instanceof Response) return ctx;
  const { store, connection } = ctx;
  let options: RequestOptions;
  try {
    options = { fetch, accessToken: await accessTokenFor(c, connection) };
  } catch (error) {
    return googleErrorResponse(c, error);
  }

  let googlePosts: GooglePost[];
  try {
    googlePosts = await listLocalPosts(options, connection.location_name!);
  } catch (error) {
    if (error instanceof GoogleBusinessError && error.kind === 'no_permission') await setConnectionStatus(c, connection, 'no_permission', 'no_permission');
    return googleErrorResponse(c, error);
  }

  await applyGooglePostsSync(c.env, connection, googlePosts);
  return c.json({ success: true });
});

// ---------- 下書き ----------

restaurantGooglePosts.post('/api/restaurant-test/google/posts', inputJsonBoundary({ instagram: ['object', 'null'], publishAt: ['string', 'null'] }), async (c) => {
  const store = await storeFor(c);
  if (!store) return fail(c, 404, 'このLINEアカウントに店舗が紐付いていません');
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
  const instagramFields = body.instagram && typeof body.instagram === 'object'
    ? inputShapeErrors(body.instagram as Record<string, unknown>, { enabled: ['boolean'], caption: ['string', 'null'], mediaId: ['string', 'null'], originalMediaId: ['string', 'null'] }) : {};
  if (Object.keys(instagramFields).length) return fail(c, 400, 'Instagram の入力内容の形式を確認してください', {
    code: 'invalid_request', fields: Object.fromEntries(Object.entries(instagramFields).map(([key, reason]) => [`instagram.${key}`, reason])),
  });
  const input = parseDraftInput(body);
  if (!input) return fail(c, 400, 'kind が不正です', { code: 'invalid_request' }, ["kind","summary","title","schedule","cta","offer","mediaId"]);
  const instagramError = instagramDraftError(input);
  if (instagramError) return fail(c, 400, instagramError, { code: 'invalid_request' }, [!input.instagram.mediaId && !input.mediaId ? 'instagram.mediaId' : input.instagram.extraMedia.length > INSTAGRAM_EXTRA_MEDIA_MAX ? 'instagram.extraMedia' : 'instagram.caption']);
  const publishAtError = publishAtDraftError(input);
  if (publishAtError) return fail(c, 400, publishAtError, { code: 'invalid_request' }, ['publishAt']);
  const mediaResult = await resolveMedia(c, store, input.mediaId);
  if (!mediaResult.ok) return fail(c, 404, mediaResult.error, { code: 'media_not_found' });
  if (input.mediaOriginalId && input.mediaOriginalId !== input.mediaId) {
    const originalMedia = await resolveMedia(c, store, input.mediaOriginalId);
    if (!originalMedia.ok) return fail(c, 404, originalMedia.error, { code: 'media_not_found' });
  }
  if (input.instagram.enabled && input.instagram.mediaId && input.instagram.mediaId !== input.mediaId) {
    const instagramMedia = await resolveMedia(c, store, input.instagram.mediaId);
    if (!instagramMedia.ok) return fail(c, 404, instagramMedia.error, { code: 'media_not_found' });
  }
  if (input.instagram.enabled && input.instagram.originalMediaId && input.instagram.originalMediaId !== input.instagram.mediaId && input.instagram.originalMediaId !== input.mediaId && input.instagram.originalMediaId !== input.mediaOriginalId) {
    const originalMedia = await resolveMedia(c, store, input.instagram.originalMediaId);
    if (!originalMedia.ok) return fail(c, 404, originalMedia.error, { code: 'media_not_found' });
  }
  if (input.instagram.enabled) {
    // 2枚目からの画像も、このアカウントの登録メディアにある画像だけを受け付ける。
    for (const extra of input.instagram.extraMedia) {
      for (const id of new Set([extra.mediaId, extra.originalMediaId])) {
        if (!id) continue;
        const extraMedia = await resolveMedia(c, store, id);
        if (!extraMedia.ok) return fail(c, 404, extraMedia.error, { code: 'media_not_found' });
      }
    }
  }
  const row = await insertDraft(c, store, input, mediaResult.media);
  return c.json({ success: true, post: publicPost(row) });
});

restaurantGooglePosts.get('/api/restaurant-test/google/posts/:id', async (c) => {
  const store = await storeFor(c);
  if (!store) return fail(c, 404, 'このLINEアカウントに店舗が紐付いていません');
  const row = await postFor(c, store.id, c.req.param('id'));
  if (!row) return fail(c, 404, '投稿が見つかりません');
  const staff = c.get('staff');
  return c.json({
    success: true,
    post: publicPost(row),
    store: { id: store.id, name: store.name },
    writeEnabled: postWriteEnabled(c.env, store),
    canPublish: (staff?.role === 'owner' || staff?.role === 'admin') && !staff.readOnly,
  });
});

restaurantGooglePosts.put('/api/restaurant-test/google/posts/:id', inputJsonBoundary({ instagram: ['object', 'null'], publishAt: ['string', 'null'] }), async (c) => {
  const store = await storeFor(c);
  if (!store) return fail(c, 404, 'このLINEアカウントに店舗が紐付いていません');
  const row = await postFor(c, store.id, c.req.param('id'));
  if (!row) return fail(c, 404, '投稿が見つかりません');
  if (row.status !== 'draft') return fail(c, 409, 'この投稿は編集できません', { code: 'not_editable' });
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
  const instagramFields = body.instagram && typeof body.instagram === 'object'
    ? inputShapeErrors(body.instagram as Record<string, unknown>, { enabled: ['boolean'], caption: ['string', 'null'], mediaId: ['string', 'null'], originalMediaId: ['string', 'null'] }) : {};
  if (Object.keys(instagramFields).length) return fail(c, 400, 'Instagram の入力内容の形式を確認してください', {
    code: 'invalid_request', fields: Object.fromEntries(Object.entries(instagramFields).map(([key, reason]) => [`instagram.${key}`, reason])),
  });
  const input = parseDraftInput(body);
  if (!input) return fail(c, 400, 'kind が不正です', { code: 'invalid_request' }, ["kind","summary","title","schedule","cta","offer","mediaId"]);
  const instagramError = instagramDraftError(input);
  if (instagramError) return fail(c, 400, instagramError, { code: 'invalid_request' }, [!input.instagram.mediaId && !input.mediaId ? 'instagram.mediaId' : input.instagram.extraMedia.length > INSTAGRAM_EXTRA_MEDIA_MAX ? 'instagram.extraMedia' : 'instagram.caption']);
  const publishAtError = publishAtDraftError(input);
  if (publishAtError) return fail(c, 400, publishAtError, { code: 'invalid_request' }, ['publishAt']);
  const mediaResult = await resolveMedia(c, store, input.mediaId);
  if (!mediaResult.ok) return fail(c, 404, mediaResult.error, { code: 'media_not_found' });
  if (input.mediaOriginalId && input.mediaOriginalId !== input.mediaId) {
    const originalMedia = await resolveMedia(c, store, input.mediaOriginalId);
    if (!originalMedia.ok) return fail(c, 404, originalMedia.error, { code: 'media_not_found' });
  }
  if (input.instagram.enabled && input.instagram.mediaId && input.instagram.mediaId !== input.mediaId) {
    const instagramMedia = await resolveMedia(c, store, input.instagram.mediaId);
    if (!instagramMedia.ok) return fail(c, 404, instagramMedia.error, { code: 'media_not_found' });
  }
  if (input.instagram.enabled && input.instagram.originalMediaId && input.instagram.originalMediaId !== input.instagram.mediaId && input.instagram.originalMediaId !== input.mediaId && input.instagram.originalMediaId !== input.mediaOriginalId) {
    const originalMedia = await resolveMedia(c, store, input.instagram.originalMediaId);
    if (!originalMedia.ok) return fail(c, 404, originalMedia.error, { code: 'media_not_found' });
  }
  if (input.instagram.enabled) {
    // 2枚目からの画像も、このアカウントの登録メディアにある画像だけを受け付ける。
    for (const extra of input.instagram.extraMedia) {
      for (const id of new Set([extra.mediaId, extra.originalMediaId])) {
        if (!id) continue;
        const extraMedia = await resolveMedia(c, store, id);
        if (!extraMedia.ok) return fail(c, 404, extraMedia.error, { code: 'media_not_found' });
      }
    }
  }
  await updateDraft(c, store, row.id, input, mediaResult.media);
  return c.json({ success: true, post: publicPost((await postFor(c, store.id, row.id))!) });
});

restaurantGooglePosts.post('/api/restaurant-test/google/posts/:id/cancel', inputJsonBoundary(), async (c) => {
  const store = await storeFor(c);
  if (!store) return fail(c, 404, 'このLINEアカウントに店舗が紐付いていません');
  const row = await postFor(c, store.id, c.req.param('id'));
  if (!row) return fail(c, 404, '投稿が見つかりません');
  if (row.status !== 'draft' && row.status !== 'failed') return fail(c, 409, 'この投稿は取り消せません', { code: 'not_cancellable' });
  await setStatus(c, store.id, row.id, { status: 'cancelled' });
  return c.json({ success: true, post: publicPost((await postFor(c, store.id, row.id))!) });
});

/** 予約を取り消して下書きへ戻す（時刻の前だけ。戻したあとは今までどおり直せる）。 */
restaurantGooglePosts.post('/api/restaurant-test/google/posts/:id/unschedule', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  const store = await storeFor(c);
  if (!store) return fail(c, 404, 'このLINEアカウントに店舗が紐付いていません');
  const row = await postFor(c, store.id, c.req.param('id'));
  if (!row) return fail(c, 404, '投稿が見つかりません');
  // 定期処理が送信を始めた行は戻さない（状態を見て1文で書き換える）。
  const result = await dbFor(c.env, store.id)
    .prepare(`UPDATE rt_google_posts SET status = 'draft', confirmation_revision = confirmation_revision + 1, updated_at = ? WHERE id = ? AND store_id = ? AND status = 'scheduled'`)
    .bind(nowIso(), row.id, store.id)
    .run();
  if (!result.meta.changes) return fail(c, 409, 'この投稿の予約は取り消せません', { code: 'not_scheduled' });
  auditLog(c, 'restaurant.google.post.unschedule', { id: row.id, kind: 'rt_google_post' }, { lineAccountId: store.lineAccountId });
  return c.json({ success: true, post: publicPost((await postFor(c, store.id, row.id))!) });
});

// ---------- 公開 ----------

restaurantGooglePosts.post('/api/restaurant-test/google/posts/:id/publish', requireRole('owner', 'admin'), inputJsonBoundary({"confirmed":["boolean"]}), async (c) => {
  const ctx = await requireConnectedStore(c);
  if (ctx instanceof Response) return ctx;
  const { store, connection } = ctx;
  const row = await postFor(c, store.id, c.req.param('id'));
  if (!row) return fail(c, 404, '投稿が見つかりません');
  const body = await c.req.json<{ confirmed?: boolean }>().catch(() => ({}) as { confirmed?: boolean });
  if (body.confirmed !== true) return fail(c, 400, '投稿先・種類・本文の確認が必要です', { code: 'confirmation_required' }, ["confirmed"]);
  if (!postWriteEnabled(c.env, store)) return fail(c, 403, 'この環境ではGoogleへ投稿できません', { code: 'write_disabled' });
  if (row.status === 'published' || row.status === 'accepted') return fail(c, 409, 'この投稿はすでに送信済みです', { code: 'already_sent' });
  if (row.status === 'cancelled' || row.status === 'deleted') return fail(c, 409, 'この投稿は取り消されています', { code: 'cancelled' });
  // 送信を始めた接続が分かっている行は、その接続からしか出せない。別の接続で再実行すると
  // 送達不明の再確認が別の店舗（location）の一覧を見て空振りし、そのまま再投稿して
  // この行の connection_id を今の接続へ付け替えてしまう（二重投稿＋付け替え）。
  if (row.connection_id && row.connection_id !== connection.id) {
    return fail(c, 409, 'この投稿は別のGoogle接続で送信を始めています', { code: 'connection_mismatch' });
  }
  if (row.status === 'scheduled') return c.json({ success: true, scheduled: true, post: publicPost(row) });

  const timeZone = await storeTimeZone(c, store.id);
  const draft = draftFromRow(row);
  const validated = validatePostDraft(draft, todayIn(timeZone));
  if (!validated.ok) return fail(c, 400, `投稿の内容を見直してください（${validated.reason}）`, { code: 'invalid_request' }, ["store"]);

  // 日時を指定した投稿は、ここでは Google へ送らずに「予約」にする。時刻を過ぎた最初の定期処理が出す。
  // 送信結果が不明のまま残った行（pending_confirm）は、下の内容照合つきの送信へ進める。
  if (row.publish_mode === 'scheduled' && (row.status === 'draft' || row.status === 'failed')) {
    const publishAt = row.publish_at ? Date.parse(row.publish_at) : Number.NaN;
    if (!Number.isFinite(publishAt)) return fail(c, 400, '公開する日時を入力してください', { code: 'invalid_request' }, ['publishAt']);
    if (publishAt <= Date.now() + SCHEDULE_MIN_LEAD_MS) return fail(c, 400, '公開する日時が過ぎています。日時を選び直してください', { code: 'publish_at_past' }, ['publishAt']);
    if (publishAt > Date.now() + SCHEDULE_MAX_AHEAD_MS) return fail(c, 400, '公開する日時は90日先までで指定してください', { code: 'publish_at_too_far' }, ['publishAt']);
    await setStatus(c, store.id, row.id, { status: 'scheduled', connectionId: connection.id, error: null });
    auditLog(c, 'restaurant.google.post.schedule', { id: row.id, kind: 'rt_google_post' }, { lineAccountId: store.lineAccountId });
    return c.json({ success: true, scheduled: true, post: publicPost((await postFor(c, store.id, row.id))!) });
  }

  let options: RequestOptions;
  try {
    options = { fetch, accessToken: await accessTokenFor(c, connection) };
  } catch (error) {
    return googleErrorResponse(c, error);
  }

  const fingerprint = await postFingerprintOf(validated.draft);

  // 送信直前にGoogle側を取り直す。既に投稿名を持っていればそれを確認し、無ければ一覧から内容照合で探す
  // （Local Posts APIには冪等キーが無いため、内容照合が二重投稿防止の唯一の手段）。
  try {
    if (row.google_post_name) {
      return c.json({ success: true, alreadyPublished: true, post: publicPost((await postFor(c, store.id, row.id))!) });
    }
    if (row.status === 'pending_confirm' && row.content_fingerprint === fingerprint && row.sent_at) {
      const existing = await listLocalPosts(options, connection.location_name!);
      for (const p of existing) {
        if (!p.createTime || p.createTime < row.sent_at) continue;
        if ((await fingerprintOfGooglePost(p)) !== fingerprint) continue;
        await setStatus(c, store.id, row.id, {
          status: p.state === 'LIVE' ? 'published' : p.state === 'REJECTED' ? 'rejected' : 'accepted',
          connectionId: connection.id,
          googlePostName: p.name,
          googleState: p.state,
          searchUrl: p.searchUrl,
          googleCreateTime: p.createTime,
          checkedAt: nowIso(),
          publishedAt: p.state === 'LIVE' ? nowIso() : undefined,
        });
        return c.json({ success: true, alreadyPublished: true, post: publicPost((await postFor(c, store.id, row.id))!) });
      }
    }
  } catch (error) {
    if (error instanceof GoogleBusinessError && error.kind === 'no_permission') await setConnectionStatus(c, connection, 'no_permission', 'no_permission');
    return googleErrorResponse(c, error);
  }

  const requestId = crypto.randomUUID();
  // 送信を始めた時点でどの接続へ出すかを行に書く。結果が不明なまま残った行も、
  // 次のsyncで同じ接続の一覧と照合できる。
  await setStatus(c, store.id, row.id, { status: 'pending_confirm', connectionId: connection.id, requestId, sentAt: nowIso(), contentFingerprint: fingerprint });
  try {
    const created = await createLocalPost(options, connection.location_name!, validated.draft);
    await setStatus(c, store.id, row.id, {
      status: created.state === 'LIVE' ? 'published' : created.state === 'REJECTED' ? 'rejected' : 'accepted',
      connectionId: connection.id,
      googlePostName: created.name,
      googleState: created.state,
      searchUrl: created.searchUrl,
      googleCreateTime: created.createTime,
      googleUpdateTime: created.updateTime,
      publishedAt: created.state === 'LIVE' ? nowIso() : undefined,
    });
    auditLog(c, 'restaurant.google.post.publish', { id: row.id, kind: 'rt_google_post' }, { lineAccountId: store.lineAccountId });
    // Google の公開はここまでで確定しているので、Instagram はこのあとに出す。
    // 画面を待たせないよう「送信中」にして裏で出す。裏の処理は投げないので、失敗しても Google の公開は残る。
    if (row.instagram_enabled === 1) await startInstagramCrossPost(c, store, row);
    return c.json({ success: true, alreadyPublished: false, post: publicPost((await postFor(c, store.id, row.id))!) });
  } catch (error) {
    const kind = error instanceof GoogleBusinessError ? error.kind : 'unknown';
    // 通信結果が不明（ネットワーク断・5xx）ならpending_confirmのまま残し、次回のsyncで内容照合して確定させる。
    const unknownResult = kind === 'unavailable' || kind === 'unknown';
    const detail = error instanceof GoogleBusinessError && error.message && !error.message.startsWith('google_') ? error.message : null;
    if (!unknownResult) await setStatus(c, store.id, row.id, { status: 'failed', error: detail ?? kind });
    auditLog(c, 'restaurant.google.post.publish', { id: row.id, kind: 'rt_google_post' }, { result: 'failed', lineAccountId: store.lineAccountId });
    if (kind === 'no_permission') await setConnectionStatus(c, connection, 'no_permission', 'no_permission');
    if (kind === 'invalid_request') {
      return fail(c, 400, `Googleに受け付けられない内容です${detail ? `（${detail}）` : ''}`, {
        code: 'invalid_request',
        post: publicPost((await postFor(c, store.id, row.id))!),
      }, []);
    }
    return googleErrorResponse(c, error);
  }
});

/**
 * Instagram への同時投稿を「送信中」にして、応答を待たせずに裏で出す。
 * Meta は画像の準備に数十秒かかることがあるため、画面は Google の結果だけで先に返す。
 * 裏で動かせない環境（試験など）では、その場で最後まで待つ。
 */
async function startInstagramCrossPost(
  c: Context<Env>,
  store: StoreContext,
  row: PostRow,
  after?: () => Promise<void>,
): Promise<void> {
  await setStatus(c, store.id, row.id, { instagramStatus: 'pending', instagramError: null });
  const task = crossPostToInstagram(c, store, row).then(async () => {
    try {
      await after?.();
    } catch {
      /* 後片付けの失敗で投稿の結果を変えない */
    }
  });
  try {
    c.executionCtx.waitUntil(task);
  } catch {
    await task;
  }
}

/**
 * Instagram へ再送する（★V8-B `sKbNq` の「Instagram 失敗・再試行」から呼ばれる口）。
 * Google はもう公開済みなので触らない。出すのは Instagram だけ。
 */
restaurantGooglePosts.post(
  '/api/restaurant-test/google/posts/:id/instagram/retry',
  requireRole('owner', 'admin'),
  inputJsonBoundary(),
  async (c) => {
    const store = await storeFor(c);
    if (!store) return fail(c, 404, 'このLINEアカウントに店舗が紐付いていません');
    const row = await postFor(c, store.id, c.req.param('id'));
    if (!row) return fail(c, 404, '投稿が見つかりません');
    if (!postWriteEnabled(c.env, store)) return fail(c, 403, 'この環境では投稿できません', { code: 'write_disabled' });
    if (row.instagram_enabled !== 1)
      return fail(c, 409, 'この投稿は Instagram へ出さない設定です', { code: 'instagram_disabled' });
    if (!row.google_post_name)
      return fail(c, 409, 'まだ Google ビジネスへ公開されていません', { code: 'not_published' });
    // 送信中のまま2分たった行は、裏の処理が終わらなかったものとして再送を受ける。
    if (row.instagram_status !== 'failed' && row.instagram_status !== 'skipped' && !instagramPendingStale(row))
      return fail(c, 409, 'Instagram へ再送できる状態ではありません', { code: 'not_retryable' });
    await startInstagramCrossPost(c, store, row, async () => {
      const finished = await postFor(c, store.id, row.id);
      auditLog(
        c,
        'restaurant.google.post.instagram_retry',
        { id: row.id, kind: 'rt_google_post' },
        { result: finished?.instagram_status === 'published' ? 'success' : 'failed', lineAccountId: store.lineAccountId },
      );
    });
    return c.json({ success: true, post: publicPost((await postFor(c, store.id, row.id))!) });
  },
);

restaurantGooglePosts.post('/api/restaurant-test/google/posts/:id/remove', requireRole('owner', 'admin'), inputJsonBoundary({"confirmed":["boolean"]}), async (c) => {
  const ctx = await requireConnectedStore(c);
  if (ctx instanceof Response) return ctx;
  const { store, connection } = ctx;
  const row = await postFor(c, store.id, c.req.param('id'));
  if (!row) return fail(c, 404, '投稿が見つかりません');
  const body = await c.req.json<{ confirmed?: boolean; expectedPostRevision?: unknown; expectedConnectionRevision?: unknown; expectedConnectionId?: unknown }>().catch(() => ({} as { confirmed?: boolean; expectedPostRevision?: unknown; expectedConnectionRevision?: unknown; expectedConnectionId?: unknown }));
  if (body.confirmed !== true) return fail(c, 400, '削除の確認が必要です', { code: 'confirmation_required' }, ["confirmed"]);
  if (!writeEnabled(c.env)) return fail(c, 403, 'この環境ではGoogleを操作できません', { code: 'write_disabled' });
  if (!row.google_post_name) return fail(c, 409, 'まだGoogleへ公開されていません', { code: 'not_published' });
  // 投稿は公開した接続の店舗（location）に属する。別の接続のトークンで消そうとすると
  // Googleは not_found を返し、下の catch が「削除済み」と記録してしまう＝他の接続の投稿が
  // 画面から消える。どの接続で出したか分かっている行は、その接続からしか消せないようにする。
  if (row.connection_id && row.connection_id !== connection.id) {
    return fail(c, 409, 'この投稿は別のGoogle接続で公開されています', { code: 'connection_mismatch' });
  }
  for (const value of [body.expectedPostRevision, body.expectedConnectionRevision]) {
    if (value !== undefined && (!Number.isSafeInteger(value) || (value as number) < 1)) return fail(c, 400, '確認した版が不正です');
  }
  if (body.expectedConnectionId !== undefined && (typeof body.expectedConnectionId !== 'string' || !body.expectedConnectionId)) return fail(c, 400, '確認した接続先が不正です');
  const guarded = body.expectedPostRevision !== undefined || body.expectedConnectionRevision !== undefined || body.expectedConnectionId !== undefined;
  if (guarded && (body.expectedPostRevision === undefined || body.expectedConnectionRevision === undefined || body.expectedConnectionId === undefined)) return fail(c, 400, '確認した投稿と接続先の版が必要です');

  const db = dbFor(c.env, store.id);
  const current = async () => {
    const [post, selected] = await Promise.all([
      postFor(c, store.id, row.id),
      // 読み直しは操作対象の接続だけ。店舗で引くと772後は複数行になり、画面が見ている接続と
      // 別の行の版を返して照合が意味を失う。
      db.prepare('SELECT id, confirmation_revision AS confirmationRevision, location_title AS locationTitle FROM rt_google_connections WHERE id = ?').bind(connection.id).first(),
    ]);
    return { post: post ? publicPost(post) : null, connection: selected };
  };
  if (guarded) {
    if ((body.expectedPostRevision !== undefined && body.expectedPostRevision !== row.confirmation_revision)
      || (body.expectedConnectionId !== undefined && body.expectedConnectionId !== connection.id)
      || (body.expectedConnectionRevision !== undefined && body.expectedConnectionRevision !== connection.confirmation_revision)) {
      return c.json({ success: false, error: '対象が変わりました。読み直してください', current: await current() }, 409);
    }
  }
  let options: RequestOptions;
  try {
    options = { fetch, accessToken: await accessTokenFor(c, connection) };
  } catch (error) {
    return googleErrorResponse(c, error);
  }
  if (guarded) {
    // 接続の存在確認は操作対象のID固定。店舗内のどれか1件でよい書き方だと、772後は
    // 同じ店舗の別の接続が connected なだけで版の照合が通ってしまう。
    const claimed = await db.prepare(`UPDATE rt_google_posts SET confirmation_revision = confirmation_revision + 1
    WHERE id = ? AND store_id = ? AND (? IS NULL OR confirmation_revision = ?)
      AND EXISTS (SELECT 1 FROM rt_google_connections WHERE id = ? AND store_id = ? AND (? IS NULL OR id = ?)
        AND (? IS NULL OR confirmation_revision = ?) AND status = 'connected')`)
    .bind(row.id, store.id, body.expectedPostRevision ?? null, body.expectedPostRevision ?? null,
      connection.id, store.id,
      body.expectedConnectionId ?? null, body.expectedConnectionId ?? null,
      body.expectedConnectionRevision ?? null, body.expectedConnectionRevision ?? null).run();
    if ((claimed.meta?.changes ?? 0) !== 1) return c.json({ success: false, error: '対象が変わりました。読み直してください', current: await current() }, 409);
    const state = await current();
    const selected = state.connection as { id?: string; confirmationRevision?: number } | null;
    if ((body.expectedPostRevision !== undefined && state.post?.confirmationRevision !== (body.expectedPostRevision as number) + 1)
      || (body.expectedConnectionId !== undefined && selected?.id !== body.expectedConnectionId)
      || (body.expectedConnectionRevision !== undefined && selected?.confirmationRevision !== body.expectedConnectionRevision)) {
      return c.json({ success: false, error: '対象が変わりました。読み直してください', current: state }, 409);
    }
  }
  try {
    await deleteLocalPost(options, row.google_post_name);
    await setStatus(c, store.id, row.id, { status: 'deleted', deletedAt: nowIso() });
    auditLog(c, 'restaurant.google.post.remove', { id: row.id, kind: 'rt_google_post' }, { lineAccountId: store.lineAccountId });
    return c.json({ success: true, post: publicPost((await postFor(c, store.id, row.id))!) });
  } catch (error) {
    const kind = error instanceof GoogleBusinessError ? error.kind : 'unknown';
    if (kind === 'not_found') {
      await setStatus(c, store.id, row.id, { status: 'deleted', deletedAt: nowIso() });
      return c.json({ success: true, post: publicPost((await postFor(c, store.id, row.id))!) });
    }
    return googleErrorResponse(c, error);
  }
});

// ---------- 予約した投稿を時刻に出す（定期処理） ----------

type DuePostRow = PostRow & { store_name: string; organization_id: string; store_line_account_id: string | null; store_timezone: string | null };

/**
 * 「予約」になっていて時刻を過ぎた投稿を Google へ出す。Instagram へも出す設定なら続けて出す。
 *
 * - 送る前に行を「送信結果を確認中」へ書き換え、書き換えられた行だけを送る（同時に2回動いても二重に出さない）。
 * - 書き込みを許されていない環境・アカウント、接続が切れている、内容が今の決まりに合わない行は、送らずに失敗にする。
 * - 通信結果が不明なときは確認中のまま残し、定期の取り込み（applyGooglePostsSync）が内容照合で確定させる。
 */
export async function publishDueGooglePosts(
  env: Env['Bindings'],
  input: { now: string; fetch?: RequestOptions['fetch']; limit?: number },
): Promise<{ published: number; failed: number; unknown: number }> {
  const db = dbFor(env);
  const due = await db
    .prepare(
      `SELECT p.*, s.name AS store_name, s.organization_id, s.line_account_id AS store_line_account_id, s.timezone AS store_timezone
         FROM rt_google_posts p JOIN rt_stores s ON s.id = p.store_id
        WHERE p.status = 'scheduled' AND p.publish_mode = 'scheduled' AND p.publish_at IS NOT NULL AND p.publish_at <= ?
        ORDER BY p.publish_at, p.id LIMIT ?`,
    )
    .bind(input.now, input.limit ?? 20)
    .all<DuePostRow>();
  const result = { published: 0, failed: 0, unknown: 0 };
  const gate = createFeatureJobGate();
  for (const row of due.results ?? []) {
    // 飲食店の機能を止めているアカウントの予約は、そのまま置いておく（機能を戻せば次の tick で扱う）。
    if (row.store_line_account_id && !(await gate.canRun(env.DB, row.store_line_account_id, 'restaurant_test', 'google scheduled posts'))) continue;
    const stop = async (error: string) => {
      await setStatusForEnv(env, row.store_id, row.id, { status: 'failed', error });
      result.failed += 1;
    };
    if (!row.store_line_account_id) { await stop('not_connected'); continue; }
    const store: StoreContext = { id: row.store_id, name: row.store_name, organizationId: row.organization_id, lineAccountId: row.store_line_account_id };
    if (!postWriteEnabled(env, store)) { await stop('write_disabled'); continue; }
    if (Date.parse(input.now) - Date.parse(row.publish_at!) > SCHEDULE_MISSED_MS) { await stop('schedule_missed'); continue; }
    const connection = row.connection_id ? await connectionForEnv(env, row.store_id, row.connection_id) : null;
    if (!connection || connection.status === 'disconnected' || connection.status === 'pending_location' || !connection.location_name) { await stop('not_connected'); continue; }
    const validated = validatePostDraft(draftFromRow(row), todayIn(row.store_timezone || 'Asia/Tokyo'));
    if (!validated.ok) { await stop(validated.reason); continue; }
    let options: RequestOptions;
    try {
      options = { fetch: input.fetch ?? fetch, accessToken: await accessTokenForConnection(env, connection) };
    } catch (error) {
      await stop(error instanceof GoogleBusinessError ? error.kind : 'unknown');
      continue;
    }
    const fingerprint = await postFingerprintOf(validated.draft);
    const claimed = await dbFor(env, row.store_id)
      .prepare(
        `UPDATE rt_google_posts SET status = 'pending_confirm', request_id = ?, sent_at = ?, content_fingerprint = ?, error = NULL,
                confirmation_revision = confirmation_revision + 1, updated_at = ?
          WHERE id = ? AND store_id = ? AND status = 'scheduled'`,
      )
      .bind(crypto.randomUUID(), nowIso(), fingerprint, nowIso(), row.id, row.store_id)
      .run();
    if (!claimed.meta.changes) continue;
    try {
      const created = await createLocalPost(options, connection.location_name, validated.draft);
      await setStatusForEnv(env, row.store_id, row.id, {
        status: created.state === 'LIVE' ? 'published' : created.state === 'REJECTED' ? 'rejected' : 'accepted',
        googlePostName: created.name,
        googleState: created.state,
        searchUrl: created.searchUrl,
        googleCreateTime: created.createTime,
        googleUpdateTime: created.updateTime,
        publishedAt: created.state === 'LIVE' ? nowIso() : undefined,
      });
      result.published += 1;
    } catch (error) {
      const kind = error instanceof GoogleBusinessError ? error.kind : 'unknown';
      if (kind === 'unavailable' || kind === 'unknown') { result.unknown += 1; continue; }
      const detail = error instanceof GoogleBusinessError && error.message && !error.message.startsWith('google_') ? error.message : null;
      await setStatusForEnv(env, row.store_id, row.id, { status: 'failed', error: detail ?? kind });
      if (kind === 'no_permission') await setConnectionStatusForEnv(env, connection, 'no_permission', 'no_permission');
      result.failed += 1;
      continue;
    }
    const origin = env.WORKER_PUBLIC_URL || env.WORKER_URL;
    if (row.instagram_enabled === 1 && origin) {
      await setStatusForEnv(env, row.store_id, row.id, { instagramStatus: 'pending', instagramError: null });
      await crossPostToInstagramForEnv(env, origin, store, row);
    } else if (row.instagram_enabled === 1) {
      await setStatusForEnv(env, row.store_id, row.id, { instagramStatus: 'failed', instagramError: 'instagram_failed', instagramPermalink: null });
    }
  }
  return result;
}
