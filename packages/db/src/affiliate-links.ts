import { jstNow } from './utils.js';
import type { Affiliate } from './affiliate-record-types.js';
// =============================================================================
// Affiliate Links — ASP ref-code CRUD + slug generation
// =============================================================================

export interface AffiliateLink {
  id: string;
  affiliate_id: string;
  ref_code: string;
  label: string | null;
  line_account_id: string | null;
  is_active: number;
  created_at: string;
  click_count: number;
  /** Offer this link belongs to (ASP Phase 2). NULL = 汎用リンク. */
  offer_id: string | null;
  /** ref-code lookup時だけ付く。紹介者停止後の新規流入を止める。 */
  affiliate_is_active?: number;
}

// ── slug generation ──────────────────────────────────────────────────────────

const BASE62_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * Generate a base62 slug of the given length using crypto.getRandomValues.
 * Default length is 6 (standard). Pass 8 for the extended fallback.
 */
export function generateRefSlug(length = 6): string {
  const bytes = new Uint8Array(length * 2); // over-allocate to reduce modulo bias
  crypto.getRandomValues(bytes);
  let result = '';
  let i = 0;
  while (result.length < length) {
    // Use rejection sampling to avoid modulo bias (62 is not a power of 2)
    const byte = bytes[i % bytes.length];
    i++;
    if (byte < 248) {
      // 248 = floor(256 / 62) * 62 — anything >= 248 is biased, skip it
      result += BASE62_CHARS[byte % 62];
    }
    // Refresh bytes if we run out (very unlikely for length <= 8)
    if (i >= bytes.length && result.length < length) {
      crypto.getRandomValues(bytes);
      i = 0;
    }
  }
  return result;
}

// ── createAffiliateLink ──────────────────────────────────────────────────────

export interface CreateAffiliateLinkInput {
  affiliateId: string;
  label?: string | null;
  lineAccountId?: string | null;
  /** Offer to scope this link to (ASP Phase 2). Omit for a 汎用リンク. */
  offerId?: string | null;
  /**
   * Stable per-attempt UUID from the client. The registration screen
   * passes the SAME id on a response-loss retry, so the initial link is issued
   * at most once even when two attempts run concurrently. Omit for links that
   * are issued by hand — those stay NULL and may be created freely.
   */
  operationId?: string | null;
}

/** Look up a prior link issued under the same operation UUID. */
async function findLinkByOperationId(
  db: D1Database,
  affiliateId: string,
  operationId: string,
): Promise<AffiliateLink | null> {
  return db
    .prepare(`SELECT * FROM affiliate_links WHERE affiliate_id = ? AND operation_id = ?`)
    .bind(affiliateId, operationId)
    .first<AffiliateLink>();
}

/**
 * Insert an affiliate link row with a unique base62 ref_code.
 *
 * Collision retry strategy:
 *  - Attempt 1..3: 6-char slug
 *  - Attempt 4+  : 8-char slug (virtually collision-free)
 *
 * The optional `_slugGen` parameter allows tests to inject a deterministic
 * generator without touching the public signature behaviour.
 */
export async function createAffiliateLink(
  db: D1Database,
  input: CreateAffiliateLinkInput,
  _slugGen: (len: number) => string = generateRefSlug,
): Promise<AffiliateLink> {
  const id = crypto.randomUUID();
  const now = jstNow();
  const affiliate = await db
    .prepare(`SELECT line_account_id FROM affiliates WHERE id = ? AND substr(code,1,18)<>'deleted-affiliate:'`)
    .bind(input.affiliateId)
    .first<{ line_account_id: string | null }>();
  if (!affiliate) throw new Error('affiliate not found');
  const lineAccountId = input.lineAccountId ?? affiliate.line_account_id;
  if (lineAccountId !== affiliate.line_account_id) {
    throw new Error('affiliate link account mismatch');
  }
  if (input.offerId) {
    const offer = await db
      .prepare(`SELECT line_account_id FROM affiliate_offers WHERE id = ?`)
      .bind(input.offerId)
      .first<{ line_account_id: string | null }>();
    if (!offer || offer.line_account_id !== affiliate.line_account_id) {
      throw new Error('affiliate offer account mismatch');
    }
  }

  // 同じ操作UUIDで既に発行済みなら、それを返す。応答だけ失われた
  // 再送でリンクを増やさない。
  if (input.operationId) {
    const existing = await findLinkByOperationId(db, input.affiliateId, input.operationId);
    if (existing) return existing;
  }

  let attempt = 0;
  while (true) {
    attempt++;
    const len = attempt <= 3 ? 6 : 8;
    const refCode = _slugGen(len);

    try {
      const saved = await db
        .prepare(
          `INSERT INTO affiliate_links
             (id, affiliate_id, ref_code, label, line_account_id, offer_id, is_active, created_at, operation_id)
           SELECT ?, ?, ?, ?, ?, ?, 1, ?, ?
           WHERE NOT EXISTS (SELECT 1 FROM entry_route_slugs WHERE slug=?)
             AND EXISTS(SELECT 1 FROM affiliates a WHERE a.id=? AND substr(a.code,1,18)<>'deleted-affiliate:')`,
        )
        .bind(
          id,
          input.affiliateId,
          refCode,
          input.label ?? null,
          lineAccountId,
          input.offerId ?? null,
          now,
          input.operationId ?? null,
          refCode,
          input.affiliateId,
        )
        .run();
      if (saved.meta.changes !== 1) {
        if (attempt >= 10) throw new Error('ENTRY_ROUTE_SLUG_TAKEN');
        continue;
      }

      // Insert succeeded — fetch and return the row
      return (await db
        .prepare(`SELECT * FROM affiliate_links WHERE id = ?`)
        .bind(id)
        .first<AffiliateLink>())!;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // 操作UUIDの衝突は「同時に走ったもう一方が先に発行した」ということ。
      // 別のslugで作り直すと2本になるので、相手の行を回収して返す。
      // ref_code の衝突とここを混ぜると、無限に retry して発行し続ける。
      if (
        input.operationId &&
        /UNIQUE constraint failed/i.test(msg) &&
        /affiliate_links\.operation_id/i.test(msg)
      ) {
        const winner = await findLinkByOperationId(db, input.affiliateId, input.operationId);
        if (winner) return winner;
        throw err;
      }
      if (/UNIQUE constraint failed/i.test(msg)) {
        // Collision — retry with a new slug
        continue;
      }
      throw err;
    }
  }
}

// ── getAffiliateLinkByRefCode ────────────────────────────────────────────────

export async function getAffiliateLinkByRefCode(
  db: D1Database,
  refCode: string,
): Promise<AffiliateLink | null> {
  return db
    .prepare(
      `SELECT al.*, a.is_active AS affiliate_is_active
         FROM affiliate_links al
         JOIN affiliates a ON a.id = al.affiliate_id
        WHERE al.ref_code = ?`,
    )
    .bind(refCode)
    .first<AffiliateLink>();
}

// ── listAffiliateLinks ───────────────────────────────────────────────────────

export async function listAffiliateLinks(
  db: D1Database,
  affiliateId: string,
  opts: { lineAccountId?: string | null } = {},
): Promise<AffiliateLink[]> {
  const hasAccount = Object.prototype.hasOwnProperty.call(opts, 'lineAccountId');
  const result = await db
    .prepare(
      `SELECT * FROM affiliate_links
        WHERE affiliate_id = ?${hasAccount ? ' AND line_account_id IS ?' : ''}
        ORDER BY created_at DESC`,
    )
    .bind(affiliateId, ...(hasAccount ? [opts.lineAccountId ?? null] : []))
    .all<AffiliateLink>();
  return result.results;
}

// ── countAffiliateLinks ──────────────────────────────────────────────────────

export async function countAffiliateLinks(
  db: D1Database,
  affiliateId: string,
): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS cnt FROM affiliate_links WHERE affiliate_id = ?`)
    .bind(affiliateId)
    .first<{ cnt: number }>();
  return row?.cnt ?? 0;
}

// ── incrementAffiliateLinkClick ──────────────────────────────────────────────

export async function incrementAffiliateLinkClick(
  db: D1Database,
  refCode: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE affiliate_links SET click_count = click_count + 1 WHERE ref_code = ?`,
    )
    .bind(refCode)
    .run();
}

// ── getAffiliateByFriendId ───────────────────────────────────────────────────

export async function getAffiliateByFriendId(
  db: D1Database,
  friendId: string,
  lineAccountId?: string | null,
): Promise<Affiliate | null> {
  const hasAccount = arguments.length >= 3;
  return db
    .prepare(
      `SELECT * FROM affiliates WHERE friend_id = ? AND substr(code,1,18)<>'deleted-affiliate:'${hasAccount ? ' AND line_account_id IS ?' : ''}`,
    )
    .bind(friendId, ...(hasAccount ? [lineAccountId ?? null] : []))
    .first<Affiliate>();
}
