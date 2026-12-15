import type { D1Database } from '@cloudflare/workers-types';
import { activeTenantLineAccountSql } from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import {
  decryptInstagramCredential,
  instagramCanMessage,
  instagramGraph,
  type InstagramConfig,
} from './instagram.js';

/** 写真URLは期限付きのため、保存から24時間を目安に取り直す。 */
export const INSTAGRAM_SENDER_PICTURE_TTL_MS = 24 * 60 * 60 * 1000;
/** 取得に失敗した送り主はしばらく待ってから試し直し、後ろの古い会話へ順番を回す。 */
export const INSTAGRAM_SENDER_PROFILE_RETRY_COOLDOWN_MS = 30 * 60 * 1000;
/** 外部API呼び出しの同時実行上限と、1接続・1同期全体の時間上限。 */
export const INSTAGRAM_SENDER_PROFILE_CONCURRENCY = 4;
export const INSTAGRAM_SENDER_PROFILE_SYNC_BUDGET_MS = 2_000;
export const INSTAGRAM_SENDER_PROFILE_ACCOUNT_SYNC_BUDGET_MS = 8_000;
export const INSTAGRAM_SENDER_PROFILE_WAIT_UNTIL_WINDOW_MS = 25_000;
export const INSTAGRAM_SENDER_PROFILE_REQUEST_TIMEOUT_MS = 1_500;
const INSTAGRAM_SENDER_PROFILE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const INSTAGRAM_DEFAULT_SENDER_NAME = 'Instagramユーザー';
const MAX_PROFILE_FETCHES_PER_SYNC = 20;
const MAX_USERNAME_LENGTH = 100;
const MAX_DISPLAY_NAME_LENGTH = 200;
const MAX_PICTURE_URL_LENGTH = 8192;

export type SenderProfileHint = {
  username?: string | null;
  name?: string | null;
};

type ExistingSenderProfileRow = {
  sender_id: string;
  username: string | null;
  name: string | null;
  picture_url: string | null;
  picture_fetched_at: string | null;
  last_failed_at: string | null;
};

type FetchedSenderProfile = {
  username: string | null;
  name: string | null;
  pictureUrl: string | null;
};

type FetchSenderProfileOutcome =
  | { status: 'ok'; profile: FetchedSenderProfile }
  | { status: 'budget_exceeded' }
  | { status: 'failed' };

export type SenderProfileExecutionBudget = {
  remainingMs: number;
  concurrency?: number;
  requestTimeoutMs?: number;
};

export function createSenderProfileExecutionBudget(
  budgetMs = INSTAGRAM_SENDER_PROFILE_SYNC_BUDGET_MS,
  concurrency = INSTAGRAM_SENDER_PROFILE_CONCURRENCY,
  requestTimeoutMs = INSTAGRAM_SENDER_PROFILE_REQUEST_TIMEOUT_MS,
): SenderProfileExecutionBudget {
  return {
    remainingMs: Math.max(0, budgetMs),
    concurrency,
    requestTimeoutMs,
  };
}

export type SenderProfileWriteTarget = {
  connectionId: string;
  connectionVersion: number;
  lineAccountId: string;
  instagramId: string;
};

export type ConnectionSenderProfileSyncInput = {
  connectionId: string;
  connectionVersion: number;
  lineAccountId: string;
  instagramId: string;
  token: string;
  hints: ReadonlyMap<string, SenderProfileHint>;
};

export type WebhookProfileConnection = {
  connection_id: string;
  version: number;
  line_account_id: string;
  instagram_id: string;
  user_token_encrypted: string;
  expires_at: string;
  scopes: string;
};

function activeConnectionGuardSql(): string {
  return `EXISTS (
  SELECT 1
    FROM instagram_connections ic
    JOIN line_accounts la ON la.id = ic.line_account_id
   WHERE ic.id = ?
     AND ic.version = ?
     AND ic.line_account_id = ?
     AND ic.instagram_id = ?
     AND la.is_active = 1
     AND la.archived_at IS NULL
     AND ${activeTenantLineAccountSql('la.id')}
)`;
}

function activeConnectionGuardBinds(target: SenderProfileWriteTarget): [string, number, string, string] {
  return [target.connectionId, target.connectionVersion, target.lineAccountId, target.instagramId];
}

/** 先頭の @ を除いたユーザー名へ整える。空白や制御文字を含む値は受け付けない。 */
export function normalizeInstagramSenderUsername(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^[@\uff20]+/u, '').trim();
  if (!cleaned || cleaned.length > MAX_USERNAME_LENGTH) return null;
  if (/[\s\u0000-\u001f\u007f]/u.test(cleaned)) return null;
  return cleaned;
}

export function normalizeInstagramSenderDisplayName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/gu, '').trim();
  if (!cleaned || cleaned.length > MAX_DISPLAY_NAME_LENGTH) return null;
  return cleaned;
}

/** 写真URLは https のみを許可し、認証情報付きのURLは保存しない。 */
export function normalizeInstagramSenderPictureUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_PICTURE_URL_LENGTH) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/** 受信箱に出す送り主名。ユーザー名があれば @ユーザー名、無ければ表示名または既定名。 */
export function formatInstagramSenderName(username: unknown, name?: unknown): string {
  const normalizedUsername = normalizeInstagramSenderUsername(username);
  if (normalizedUsername) return `@${normalizedUsername}`;
  const normalizedName = normalizeInstagramSenderDisplayName(name);
  return normalizedName ?? INSTAGRAM_DEFAULT_SENDER_NAME;
}

export function isInstagramSenderPictureFresh(
  pictureFetchedAt: string | null | undefined,
  now = Date.now(),
): boolean {
  if (!pictureFetchedAt) return false;
  const fetchedMs = Date.parse(pictureFetchedAt);
  return Number.isFinite(fetchedMs) && now - fetchedMs < INSTAGRAM_SENDER_PICTURE_TTL_MS;
}

export function isInstagramSenderProfileRetryCoolingDown(
  lastFailedAt: string | null | undefined,
  now = Date.now(),
): boolean {
  if (!lastFailedAt) return false;
  const failedMs = Date.parse(lastFailedAt);
  return Number.isFinite(failedMs) && now - failedMs < INSTAGRAM_SENDER_PROFILE_RETRY_COOLDOWN_MS;
}

function needsProfileRefresh(
  existing: ExistingSenderProfileRow | null | undefined,
  now: number,
): boolean {
  if (!existing) return true;
  if (isInstagramSenderProfileRetryCoolingDown(existing.last_failed_at, now)) return false;
  if (!isInstagramSenderPictureFresh(existing.picture_fetched_at, now)) return true;
  if (!normalizeInstagramSenderUsername(existing.username) && !normalizeInstagramSenderDisplayName(existing.name)) {
    return true;
  }
  return false;
}

function isGraphLookupSenderId(senderId: string, businessId: string): boolean {
  return /^\d{1,24}$/.test(senderId) && senderId !== businessId;
}

function logProfileFetchFailure(error: unknown): void {
  // 秘密値・顧客名・写真URL・クエリは記録せず、固定の種別名だけを残す。
  if (error && typeof error === 'object' && 'code' in error && error.code === 'meta_authorization_failed') {
    logger.warn('instagram_sender_profile_fetch_failed.meta_authorization_failed');
  } else {
    logger.warn('instagram_sender_profile_fetch_failed');
  }
}

function parseFetchedSenderProfile(
  raw: Record<string, unknown> | null | undefined,
): FetchedSenderProfile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const username = normalizeInstagramSenderUsername(raw.username);
  const name = normalizeInstagramSenderDisplayName(raw.name);
  const pictureUrl =
    normalizeInstagramSenderPictureUrl(raw.profile_pic) ??
    normalizeInstagramSenderPictureUrl(raw.profile_picture_url);
  if (!username && !name && !pictureUrl) return null;
  return { username, name, pictureUrl };
}

/** Graph API から送り主のプロフィール（name, username, profile_pic）を取る。想定外の形や失敗は null。 */
export async function fetchInstagramSenderProfile(
  cfg: InstagramConfig,
  senderId: string,
  token: string,
): Promise<FetchedSenderProfile | null> {
  try {
    const raw = await instagramGraph<Record<string, unknown>>(
      cfg,
      senderId,
      token,
      { fields: 'name,username,profile_pic' },
      'GET',
      'graph',
      { timeoutMs: INSTAGRAM_SENDER_PROFILE_REQUEST_TIMEOUT_MS },
    );
    return parseFetchedSenderProfile(raw);
  } catch (error) {
    logProfileFetchFailure(error);
    return null;
  }
}

async function fetchSenderProfileWithBudget(
  cfg: InstagramConfig,
  senderId: string,
  token: string,
  budgetSignal: AbortSignal,
  deadlinePerfMs: number,
  requestTimeoutMs: number,
): Promise<FetchSenderProfileOutcome> {
  if (budgetSignal.aborted || performance.now() >= deadlinePerfMs) {
    return { status: 'budget_exceeded' };
  }
  try {
    const raw = await instagramGraph<Record<string, unknown>>(
      cfg,
      senderId,
      token,
      { fields: 'name,username,profile_pic' },
      'GET',
      'graph',
      { signal: budgetSignal, timeoutMs: requestTimeoutMs },
    );
    const parsed = parseFetchedSenderProfile(raw);
    if (!parsed) return { status: 'failed' };
    return { status: 'ok', profile: parsed };
  } catch (error) {
    if (budgetSignal.aborted || performance.now() >= deadlinePerfMs) {
      return { status: 'budget_exceeded' };
    }
    logProfileFetchFailure(error);
    return { status: 'failed' };
  }
}

async function runBoundedSenderProfileFetches(
  cfg: InstagramConfig,
  token: string,
  senderIds: readonly string[],
  budget: SenderProfileExecutionBudget,
  handlers: {
    onSuccess: (senderId: string, profile: FetchedSenderProfile) => Promise<void>;
    onFailure: (senderId: string) => Promise<void>;
  },
): Promise<void> {
  if (!senderIds.length || budget.remainingMs <= 0) return;

  const batchStartedPerfMs = performance.now();
  const batchDeadlinePerfMs = batchStartedPerfMs + budget.remainingMs;
  const concurrency = Math.max(
    1,
    Math.min(budget.concurrency ?? INSTAGRAM_SENDER_PROFILE_CONCURRENCY, senderIds.length),
  );
  const requestTimeoutMs = budget.requestTimeoutMs ?? INSTAGRAM_SENDER_PROFILE_REQUEST_TIMEOUT_MS;
  const budgetController = new AbortController();
  const budgetTimer = setTimeout(() => {
    budgetController.abort();
  }, Math.ceil(budget.remainingMs));

  let cursor = 0;
  try {
    const workers = Array.from({ length: concurrency }, async () => {
      while (cursor < senderIds.length) {
        if (budgetController.signal.aborted || performance.now() >= batchDeadlinePerfMs) {
          break;
        }
        const index = cursor;
        cursor += 1;
        const senderId = senderIds[index];
        if (!senderId) continue;
        const outcome = await fetchSenderProfileWithBudget(
          cfg,
          senderId,
          token,
          budgetController.signal,
          batchDeadlinePerfMs,
          requestTimeoutMs,
        );
        if (outcome.status === 'ok') {
          await handlers.onSuccess(senderId, outcome.profile);
        } else if (outcome.status === 'failed') {
          await handlers.onFailure(senderId);
        } else {
          break;
        }
      }
    });
    await Promise.all(workers);
  } finally {
    clearTimeout(budgetTimer);
    const elapsedMs = Math.max(0, performance.now() - batchStartedPerfMs);
    budget.remainingMs = Math.max(0, budget.remainingMs - elapsedMs);
  }
}

async function upsertSenderHintRow(
  db: D1Database,
  target: SenderProfileWriteTarget,
  senderId: string,
  hint: SenderProfileHint,
  nowIso: string,
): Promise<void> {
  const username = normalizeInstagramSenderUsername(hint.username);
  const name = normalizeInstagramSenderDisplayName(hint.name);
  if (!username && !name) return;
  await db
    .prepare(
      `INSERT INTO instagram_sender_profiles
         (line_account_id,instagram_id,sender_id,username,name,updated_at)
       SELECT ?,?,?,?,?,?
        WHERE ${activeConnectionGuardSql()}
       ON CONFLICT(line_account_id,instagram_id,sender_id) DO UPDATE SET
         username=COALESCE(excluded.username,instagram_sender_profiles.username),
         name=COALESCE(excluded.name,instagram_sender_profiles.name),
         updated_at=excluded.updated_at`,
    )
    .bind(
      target.lineAccountId,
      target.instagramId,
      senderId,
      username,
      name,
      nowIso,
      ...activeConnectionGuardBinds(target),
    )
    .run();
}

async function upsertFetchedSenderRow(
  db: D1Database,
  target: SenderProfileWriteTarget,
  senderId: string,
  fetched: FetchedSenderProfile,
  hint: SenderProfileHint | undefined,
  nowIso: string,
): Promise<void> {
  const username = fetched.username ?? normalizeInstagramSenderUsername(hint?.username);
  const name = fetched.name ?? normalizeInstagramSenderDisplayName(hint?.name);
  const missingIdentityCooldownAt = !username && !name ? nowIso : null;
  await db
    .prepare(
      `INSERT INTO instagram_sender_profiles
         (line_account_id,instagram_id,sender_id,username,name,picture_url,picture_fetched_at,last_failed_at,updated_at)
       SELECT ?,?,?,?,?,?,?,?,?
        WHERE ${activeConnectionGuardSql()}
       ON CONFLICT(line_account_id,instagram_id,sender_id) DO UPDATE SET
         username=COALESCE(excluded.username,instagram_sender_profiles.username),
         name=COALESCE(excluded.name,instagram_sender_profiles.name),
         picture_url=COALESCE(excluded.picture_url,instagram_sender_profiles.picture_url),
         picture_fetched_at=excluded.picture_fetched_at,
         last_failed_at=CASE
           WHEN COALESCE(excluded.username,instagram_sender_profiles.username) IS NULL
            AND COALESCE(excluded.name,instagram_sender_profiles.name) IS NULL
           THEN ?
           ELSE NULL
         END,
         updated_at=excluded.updated_at`,
    )
    .bind(
      target.lineAccountId,
      target.instagramId,
      senderId,
      username,
      name,
      fetched.pictureUrl,
      nowIso,
      missingIdentityCooldownAt,
      nowIso,
      ...activeConnectionGuardBinds(target),
      nowIso,
    )
    .run();
}

async function recordSenderProfileFailureRow(
  db: D1Database,
  target: SenderProfileWriteTarget,
  senderId: string,
  nowIso: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO instagram_sender_profiles
         (line_account_id,instagram_id,sender_id,last_failed_at,updated_at)
       SELECT ?,?,?,?,?
        WHERE ${activeConnectionGuardSql()}
       ON CONFLICT(line_account_id,instagram_id,sender_id) DO UPDATE SET
         last_failed_at=excluded.last_failed_at`,
    )
    .bind(
      target.lineAccountId,
      target.instagramId,
      senderId,
      nowIso,
      nowIso,
      ...activeConnectionGuardBinds(target),
    )
    .run();
}

async function loadExistingProfiles(
  db: D1Database,
  lineAccountId: string,
  instagramId: string,
  senderIds: string[],
): Promise<Map<string, ExistingSenderProfileRow>> {
  if (!senderIds.length) return new Map();
  const rows = await db
    .prepare(
      `SELECT sender_id,username,name,picture_url,picture_fetched_at,last_failed_at
         FROM instagram_sender_profiles
        WHERE line_account_id=? AND instagram_id=?
          AND sender_id IN (SELECT value FROM json_each(?))`,
    )
    .bind(lineAccountId, instagramId, JSON.stringify(senderIds))
    .all<ExistingSenderProfileRow>();
  return new Map((rows.results ?? []).map((row) => [row.sender_id, row]));
}

async function findSendersNeedingBackfill(
  db: D1Database,
  lineAccountId: string,
  instagramId: string,
  retentionCutoffIso: string,
  staleBeforeIso: string,
  retryBeforeIso: string,
  limit: number,
): Promise<string[]> {
  const rows = await db
    .prepare(
      `WITH senders AS (
         SELECT sender_id, MAX(received_at) AS last_at
           FROM instagram_messages
          WHERE line_account_id=? AND instagram_id=? AND created_at>=?
          GROUP BY sender_id
         UNION ALL
         SELECT sender_id, MAX(COALESCE(sent_at,created_at)) AS last_at
           FROM instagram_outbound_messages
          WHERE line_account_id=? AND instagram_id=? AND created_at>=?
          GROUP BY sender_id
       ), grouped AS (
         SELECT sender_id, MAX(last_at) AS last_at
           FROM senders
          GROUP BY sender_id
       )
       SELECT g.sender_id
         FROM grouped g
         LEFT JOIN instagram_sender_profiles sp
           ON sp.line_account_id=? AND sp.instagram_id=? AND sp.sender_id=g.sender_id
        WHERE (sp.last_failed_at IS NULL OR sp.last_failed_at<=?)
          AND (
            sp.sender_id IS NULL
            OR sp.picture_fetched_at IS NULL
            OR sp.picture_fetched_at<=?
            OR ((sp.username IS NULL OR sp.username='') AND (sp.name IS NULL OR sp.name=''))
          )
        ORDER BY (sp.last_failed_at IS NOT NULL) ASC, sp.last_failed_at ASC, g.last_at DESC, g.sender_id DESC
        LIMIT ?`,
    )
    .bind(
      lineAccountId,
      instagramId,
      retentionCutoffIso,
      lineAccountId,
      instagramId,
      retentionCutoffIso,
      lineAccountId,
      instagramId,
      retryBeforeIso,
      staleBeforeIso,
      limit,
    )
    .all<{ sender_id: string }>();
  return (rows.results ?? []).map((row) => row.sender_id);
}

async function loadLastProfileAttemptAt(
  db: D1Database,
  lineAccountId: string,
  instagramId: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT NULLIF(
         MAX(MAX(COALESCE(picture_fetched_at, ''), COALESCE(last_failed_at, ''))),
         ''
       ) AS last_attempt_at
         FROM instagram_sender_profiles
        WHERE line_account_id=? AND instagram_id=?`,
    )
    .bind(lineAccountId, instagramId)
    .first<{ last_attempt_at: string | null }>();
  return row?.last_attempt_at || null;
}

/**
 * 複数接続の送り主プロフィールを、1回の同期全体の上限（目安8秒）と接続ごとの上限（2秒）の中で補完する。
 * 前回取り残した接続（未取得または最終試行が古い接続）から先に1波ずつ順番を回す。
 */
export async function saveInstagramSenderHints(
  db: D1Database,
  target: SenderProfileWriteTarget,
  hints: ReadonlyMap<string, SenderProfileHint>,
  now = Date.now(),
): Promise<void> {
  if (!hints.size) return;
  const nowIso = new Date(now).toISOString();
  for (const [senderId, hint] of hints.entries()) {
    if (!senderId || senderId === target.instagramId) continue;
    await upsertSenderHintRow(db, target, senderId, hint, nowIso);
  }
}

export async function syncSenderProfilesForConnections(
  db: D1Database,
  cfg: InstagramConfig,
  inputs: readonly ConnectionSenderProfileSyncInput[],
  options?: {
    now?: number;
    accountBudgetMs?: number;
    perConnectionBudgetMs?: number;
    deadlinePerfMs?: number;
    hintsAlreadySaved?: boolean;
  },
): Promise<void> {
  if (!inputs.length) return;
  const baseNow = options?.now ?? Date.now();
  const baseNowIso = new Date(baseNow).toISOString();
  const retentionCutoffIso = new Date(baseNow - INSTAGRAM_SENDER_PROFILE_RETENTION_MS).toISOString();
  const staleBeforeIso = new Date(baseNow - INSTAGRAM_SENDER_PICTURE_TTL_MS).toISOString();
  const retryBeforeIso = new Date(baseNow - INSTAGRAM_SENDER_PROFILE_RETRY_COOLDOWN_MS).toISOString();
  const effectiveAccountBudgetMs = Math.max(
    0,
    options?.accountBudgetMs ?? INSTAGRAM_SENDER_PROFILE_ACCOUNT_SYNC_BUDGET_MS,
  );
  const perConnectionLimitMs = options?.perConnectionBudgetMs ?? INSTAGRAM_SENDER_PROFILE_SYNC_BUDGET_MS;
  const remainingUntilDeadlineMs = () =>
    options?.deadlinePerfMs !== undefined
      ? Math.max(0, options.deadlinePerfMs - performance.now())
      : Number.POSITIVE_INFINITY;

  if (!options?.hintsAlreadySaved) {
    for (const item of inputs) {
      if (!item) continue;
      await saveInstagramSenderHints(
        db,
        {
          connectionId: item.connectionId,
          connectionVersion: item.connectionVersion,
          lineAccountId: item.lineAccountId,
          instagramId: item.instagramId,
        },
        item.hints,
        baseNow,
      );
    }
  }

  if (effectiveAccountBudgetMs <= 0 || remainingUntilDeadlineMs() <= 0) return;

  type ConnectionFetchQueue = {
    input: ConnectionSenderProfileSyncInput;
    writeTarget: SenderProfileWriteTarget;
    targetsToFetch: string[];
    lastAttemptAt: string | null;
    orderIndex: number;
    cursor: number;
    remainingConnMs: number;
  };

  const queues: ConnectionFetchQueue[] = [];
  for (let idx = 0; idx < inputs.length; idx++) {
    if (remainingUntilDeadlineMs() <= 0) break;
    const item = inputs[idx];
    if (!item) continue;
    const writeTarget: SenderProfileWriteTarget = {
      connectionId: item.connectionId,
      connectionVersion: item.connectionVersion,
      lineAccountId: item.lineAccountId,
      instagramId: item.instagramId,
    };

    const backfill = await findSendersNeedingBackfill(
      db,
      item.lineAccountId,
      item.instagramId,
      retentionCutoffIso,
      staleBeforeIso,
      retryBeforeIso,
      MAX_PROFILE_FETCHES_PER_SYNC,
    );
    if (remainingUntilDeadlineMs() <= 0) break;
    const candidateIds = Array.from(new Set([...item.hints.keys(), ...backfill])).filter((senderId) =>
      isGraphLookupSenderId(senderId, item.instagramId),
    );
    if (!candidateIds.length) continue;

    const existingMap = await loadExistingProfiles(db, item.lineAccountId, item.instagramId, candidateIds);
    if (remainingUntilDeadlineMs() <= 0) break;
    const targetsToFetch = candidateIds
      .filter((senderId) => needsProfileRefresh(existingMap.get(senderId), baseNow))
      .slice(0, MAX_PROFILE_FETCHES_PER_SYNC);
    if (!targetsToFetch.length) continue;

    const lastAttemptAt = await loadLastProfileAttemptAt(db, item.lineAccountId, item.instagramId);
    if (remainingUntilDeadlineMs() <= 0) break;
    queues.push({
      input: item,
      writeTarget,
      targetsToFetch,
      lastAttemptAt,
      orderIndex: idx,
      cursor: 0,
      remainingConnMs: perConnectionLimitMs,
    });
  }

  if (!queues.length || remainingUntilDeadlineMs() <= 0) return;

  queues.sort((a, b) => {
    const aTried = a.lastAttemptAt !== null ? 1 : 0;
    const bTried = b.lastAttemptAt !== null ? 1 : 0;
    if (aTried !== bTried) return aTried - bTried;
    if (a.lastAttemptAt !== null && b.lastAttemptAt !== null && a.lastAttemptAt !== b.lastAttemptAt) {
      return a.lastAttemptAt < b.lastAttemptAt ? -1 : 1;
    }
    return a.orderIndex - b.orderIndex;
  });

  const initialAccountMs = Math.min(effectiveAccountBudgetMs, remainingUntilDeadlineMs());
  if (initialAccountMs <= 0) return;
  const accountBudget = createSenderProfileExecutionBudget(initialAccountMs);

  while (accountBudget.remainingMs > 0 && remainingUntilDeadlineMs() > 0) {
    let progressed = false;
    for (const q of queues) {
      const untilDeadlineMs = remainingUntilDeadlineMs();
      if (accountBudget.remainingMs <= 0 || untilDeadlineMs <= 0) break;
      if (q.cursor >= q.targetsToFetch.length || q.remainingConnMs <= 0) continue;

      const wave = q.targetsToFetch.slice(
        q.cursor,
        q.cursor + INSTAGRAM_SENDER_PROFILE_CONCURRENCY,
      );
      if (!wave.length) continue;
      q.cursor += wave.length;
      progressed = true;

      const allowedMs = Math.min(q.remainingConnMs, accountBudget.remainingMs, untilDeadlineMs);
      if (allowedMs <= 0) break;
      const waveBudget = createSenderProfileExecutionBudget(allowedMs);
      await runBoundedSenderProfileFetches(cfg, q.input.token, wave, waveBudget, {
        onSuccess: async (senderId, fetched) => {
          const stampIso = options?.now !== undefined ? baseNowIso : new Date().toISOString();
          await upsertFetchedSenderRow(
            db,
            q.writeTarget,
            senderId,
            fetched,
            q.input.hints.get(senderId),
            stampIso,
          );
        },
        onFailure: async (senderId) => {
          const stampIso = options?.now !== undefined ? baseNowIso : new Date().toISOString();
          await recordSenderProfileFailureRow(db, q.writeTarget, senderId, stampIso);
        },
      });

      const usedMs = Math.max(0, allowedMs - waveBudget.remainingMs);
      q.remainingConnMs = Math.max(0, q.remainingConnMs - usedMs);
      accountBudget.remainingMs = Math.max(0, accountBudget.remainingMs - usedMs);
    }
    if (!progressed) break;
  }
}

/**
 * 会話同期で見つかった送り主と、過去の未取得・写真期限切れの送り主をまとめて補完する。
 * Graph API の失敗では前の保存値を消さず、同期全体も止めない。
 */
export async function syncSenderProfilesForConnection(
  db: D1Database,
  cfg: InstagramConfig,
  input: {
    connectionId: string;
    connectionVersion: number;
    lineAccountId: string;
    instagramId: string;
    token: string;
    hints: ReadonlyMap<string, SenderProfileHint>;
    now?: number;
    budget?: SenderProfileExecutionBudget;
    deadlinePerfMs?: number;
    hintsAlreadySaved?: boolean;
  },
): Promise<void> {
  const perConnectionBudgetMs = input.budget?.remainingMs ?? INSTAGRAM_SENDER_PROFILE_SYNC_BUDGET_MS;
  await syncSenderProfilesForConnections(db, cfg, [input], {
    now: input.now,
    accountBudgetMs: perConnectionBudgetMs,
    perConnectionBudgetMs,
    deadlinePerfMs: input.deadlinePerfMs,
    hintsAlreadySaved: input.hintsAlreadySaved,
  });
}

/**
 * Webhook でメッセージを受け取った送り主のユーザー名・写真を保存・更新する。
 * 同じ統括の複数店舗で同じ Instagram を共有していても、Graph API へは送り主ごとに1回だけ問い合わせる。
 */
export async function syncSenderProfilesForWebhook(
  db: D1Database,
  cfg: InstagramConfig | null,
  connections: readonly WebhookProfileConnection[],
  hints: ReadonlyMap<string, SenderProfileHint>,
  now = Date.now(),
  budget?: SenderProfileExecutionBudget,
): Promise<void> {
  if (!connections.length || !hints.size) return;
  const nowIso = new Date(now).toISOString();
  const toTarget = (conn: WebhookProfileConnection): SenderProfileWriteTarget => ({
    connectionId: conn.connection_id,
    connectionVersion: conn.version,
    lineAccountId: conn.line_account_id,
    instagramId: conn.instagram_id,
  });

  for (const conn of connections) {
    const target = toTarget(conn);
    for (const [senderId, hint] of hints.entries()) {
      if (!senderId || senderId === conn.instagram_id) continue;
      await upsertSenderHintRow(db, target, senderId, hint, nowIso);
    }
  }

  if (!cfg) return;
  const usable = connections.find(
    (conn) => instagramCanMessage(conn.scopes) && Date.parse(conn.expires_at) > now,
  );
  if (!usable) return;

  const senderIds = Array.from(hints.keys()).filter((senderId) =>
    isGraphLookupSenderId(senderId, usable.instagram_id),
  );
  if (!senderIds.length) return;

  const existingByAccount = new Map<string, Map<string, ExistingSenderProfileRow>>();
  for (const conn of connections) {
    existingByAccount.set(
      `${conn.line_account_id}:${conn.instagram_id}`,
      await loadExistingProfiles(db, conn.line_account_id, conn.instagram_id, senderIds),
    );
  }

  const targetsToFetch = senderIds
    .filter((senderId) =>
      connections.some((conn) => {
        const existing = existingByAccount.get(`${conn.line_account_id}:${conn.instagram_id}`)?.get(senderId);
        return needsProfileRefresh(existing, now);
      }),
    )
    .slice(0, MAX_PROFILE_FETCHES_PER_SYNC);
  if (!targetsToFetch.length) return;

  const effectiveBudget = budget ?? createSenderProfileExecutionBudget();
  if (effectiveBudget.remainingMs <= 0) return;

  let token: string;
  try {
    token = await decryptInstagramCredential(usable.user_token_encrypted, cfg.encryptionKey);
  } catch {
    logger.warn('instagram_sender_profile_fetch_failed');
    return;
  }

  await runBoundedSenderProfileFetches(cfg, token, targetsToFetch, effectiveBudget, {
    onSuccess: async (senderId, fetched) => {
      for (const conn of connections) {
        await upsertFetchedSenderRow(
          db,
          toTarget(conn),
          senderId,
          fetched,
          hints.get(senderId),
          nowIso,
        );
      }
    },
    onFailure: async (senderId) => {
      for (const conn of connections) {
        await recordSenderProfileFailureRow(db, toTarget(conn), senderId, nowIso);
      }
    },
  });
}
