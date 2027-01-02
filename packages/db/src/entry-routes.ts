import type { RefTracking } from './entry-route-tracking-types.js';
export type { RefTracking } from './entry-route-tracking-types.js';
import { jstNow, nextVersionToken } from './utils.js';
import { ensureEntryRouteGenre, prepareEntryRouteGenre } from './entry-route-genres.js';
import { EntryRouteSlugTaken, isEntryRouteSlugCollision, saveEntryRouteSlugStatements } from './entry-route-slugs.js';
import { FIRST_MESSAGE_NAME_SQL, firstMessageReferenceStatement } from './entry-first-message.js';
import { DEFAULT_TENANT_ID, type EntryRouteMonth } from '@line-crm/shared';

export interface EntryRoute {
  id: string;
  ref_code: string;
  url_slug?: string;
  genre: string | null;
  name: string;
  tag_id: string | null;
  scenario_id: string | null;
  redirect_url: string | null;
  pool_id: string | null;
  intro_template_id: string | null;
  intro_template_name?: string | null;
  run_account_friend_add_scenarios: number;
  is_active: number;
  /** 476: 受付を止めた時刻。受付中・止めた記録が無い古い行は null。 */
  stopped_at: string | null;
  /** 476: 止めた理由。受付中は null。 */
  stopped_reason: string | null;
  tenant_id: string | null;
  /** migration 308 より前の互換行は未割当のため null。 */
  line_account_id?: string | null;
  coupon_asset_id?: string | null;
  coupon_enabled?: number;
  coupon_audience?: 'new_friends' | 'all_friends';
  created_at: string;
  updated_at: string;
}

export type AdClickIdType = 'fbclid' | 'gclid' | 'twclid' | 'ttclid';

export type AdClickSelection =
  | {
      status: 'eligible';
      refTrackingId: string;
      clickId: string;
      clickIdType: AdClickIdType;
      recordedAt: string;
      expiresAt: string;
      consentAt: string;
      ipAddress: string | null;
      userAgent: string | null;
    }
  | {
      status: 'missing_consent' | 'expired';
      refTrackingId: string;
      clickId: string;
      clickIdType: AdClickIdType;
      recordedAt: string;
      expiresAt: string;
    }
  | { status: 'missing_click_id'; clickIdType: AdClickIdType };

export interface CreateEntryRouteInput {
  refCode: string;
  genre?: string | null;
  name: string;
  tagId?: string | null;
  scenarioId?: string | null;
  redirectUrl?: string | null;
  poolId?: string | null;
  introTemplateId?: string | null;
  couponAssetId?: string | null;
  couponEnabled?: boolean;
  couponAudience?: 'new_friends' | 'all_friends';
  runAccountFriendAddScenarios?: boolean;
  isActive?: boolean;
  tenantId?: string;
  /**
   * 作成時に所属させるLINEアカウント。migration 308 の
   * line_account_id 列へ保存する。未指定は未割当のまま残す。
   */
  lineAccountId?: string | null;
}

export interface EntryRouteFunnel {
  new_friend_add_count: number;
  coupon_received_count: number;
  coupon_used_count: number;
  click_count: number;
  friend_add_count: number;
  form_submission_count: number;
  cv_count: number;
  remainingCount: number;
  blockedCount: number;
  conversionValueSum: number;
  valuePerFriend: number | null;
  monthly: EntryRouteMonth[];
}

export async function getEntryRoutes(db: D1Database, tenantId: string): Promise<EntryRoute[]> {
  const result = await db
    .prepare(`SELECT entry_routes.*, COALESCE((SELECT slug FROM entry_route_slugs WHERE entry_route_id=entry_routes.id AND is_current=1), ref_code) AS url_slug, ${FIRST_MESSAGE_NAME_SQL} AS intro_template_name FROM entry_routes
      WHERE tenant_id = ? OR (tenant_id IS NULL AND ? = ?)
      ORDER BY created_at DESC`)
    .bind(tenantId, tenantId, DEFAULT_TENANT_ID)
    .all<EntryRoute>();
  return result.results;
}

export async function getEntryRouteByRefCode(
  db: D1Database,
  refCode: string,
): Promise<EntryRoute | null> {
  return db
    .prepare(`SELECT * FROM entry_routes WHERE ref_code = ? AND is_active = 1`)
    .bind(refCode)
    .first<EntryRoute>();
}

/**
 * ref 名前空間の所有確認用。is_active を問わず行を返す。
 * 停止した経路を「存在しない」と区別し、公開URL受付を止めるために使う。
 * 返す行の redirect_url / pool_id / tag_id 等を公開応答に含めてはならない。
 */
export async function getEntryRouteByRefCodeAny(
  db: D1Database,
  refCode: string,
): Promise<EntryRoute | null> {
  return db
    .prepare(`SELECT * FROM entry_routes WHERE ref_code = ?`)
    .bind(refCode)
    .first<EntryRoute>();
}

/** Resolve an old or current public URL before using a ref as an attribution key. */
export async function resolveEntryRouteRef(db: D1Database, ref: string): Promise<string> {
  if (!ref || !/^[A-Za-z0-9_-]{1,64}$/.test(ref)) return ref;
  const route = await db.prepare(`SELECT r.ref_code FROM entry_route_slugs s
    JOIN entry_routes r ON r.id=s.entry_route_id WHERE s.slug=?`)
    .bind(ref).first<{ ref_code: string }>();
  return route?.ref_code ?? ref;
}

export async function createEntryRoute(
  db: D1Database,
  input: CreateEntryRouteInput,
): Promise<EntryRoute> {
  const id = crypto.randomUUID();
  const now = jstNow();
  const isActive = input.isActive !== false ? 1 : 0;

  const runAccount = input.runAccountFriendAddScenarios !== false ? 1 : 0;

  const genre = input.genre ? prepareEntryRouteGenre(db, input.genre) : null;
  const firstMessage = input.introTemplateId ? [firstMessageReferenceStatement(db, input.introTemplateId)] : [];
  const insert = db
    .prepare(
      `INSERT INTO entry_routes
         (id, ref_code, genre, name, tag_id, scenario_id, redirect_url,
          pool_id, intro_template_id, run_account_friend_add_scenarios,
          is_active, tenant_id, line_account_id, coupon_asset_id, coupon_enabled, coupon_audience, created_at, updated_at)
       VALUES (?, CASE WHEN EXISTS (SELECT 1 FROM entry_route_slugs WHERE slug=?) THEN NULL ELSE ? END, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      input.refCode,
      input.refCode,
      input.genre?.trim() || null,
      input.name,
      input.tagId ?? null,
      input.scenarioId ?? null,
      input.redirectUrl ?? null,
      input.poolId ?? null,
      input.introTemplateId ?? null,
      runAccount,
      isActive,
      input.tenantId ?? DEFAULT_TENANT_ID,
      input.lineAccountId ?? null,
      input.couponAssetId ?? null,
      input.couponEnabled === true ? 1 : 0,
      input.couponAudience ?? 'new_friends',
      now,
      now,
    );
  try {
    await db.batch([...(genre ? [genre] : []), ...firstMessage, insert]);
  } catch (error) {
    if (/NOT NULL constraint failed: entry_routes\.ref_code/i.test(String(error))) throw new EntryRouteSlugTaken();
    throw error;
  }

  // Backfill historical ref_tracking rows that were recorded *before* this
  // entry_route existed (e.g. X Harness UUIDs first seen as unregistered
  // inflow, later registered via the /inflow-links 登録 button). Without
  // this, getEntryRouteFunnel — which counts clicks via
  // ref_tracking.entry_route_id — would drop every pre-registration click
  // even though the same rows still show in the inflow-links list. Only
  // touch rows whose entry_route_id is NULL so we don't clobber attribution
  // from any other route that happens to share a ref_code.
  await db
    .prepare(
      `UPDATE ref_tracking
       SET entry_route_id = ?
       WHERE ref_code = ? AND entry_route_id IS NULL`,
    )
    .bind(id, input.refCode)
    .run();

  return (await getEntryRouteById(db, id))!;
}

export async function updateEntryRoute(
  db: D1Database,
  id: string,
  input: Partial<CreateEntryRouteInput> & { stoppedReason?: string | null; expectedUpdatedAt?: string; urlSlug?: string },
): Promise<EntryRoute | null> {
  const existing = await getEntryRouteById(db,id);
  if (!existing) return null;
  if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== existing.updated_at) throw new Error('ENTRY_ROUTE_VERSION_CONFLICT');
  const now = nextVersionToken(existing.updated_at);
  const fields: string[] = ['updated_at = ?'];
  const values: unknown[] = [now];

  const slug = input.urlSlug;
  if (input.refCode !== undefined && input.refCode !== existing.ref_code) throw new Error('ENTRY_ROUTE_REF_IMMUTABLE');
  if (slug === undefined && input.genre) await ensureEntryRouteGenre(db, input.genre);

  if (input.couponAssetId !== undefined) { fields.push('coupon_asset_id = ?'); values.push(input.couponAssetId); }
  if (input.couponEnabled !== undefined) { fields.push('coupon_enabled = ?'); values.push(input.couponEnabled ? 1 : 0); }
  if (input.couponAudience !== undefined) { fields.push('coupon_audience = ?'); values.push(input.couponAudience); }
  if (input.name !== undefined) { fields.push('name = ?'); values.push(input.name); }
  if (input.genre !== undefined) { fields.push('genre = ?'); values.push(input.genre?.trim() || null); }
  if (input.tagId !== undefined) { fields.push('tag_id = ?'); values.push(input.tagId ?? null); }
  if (input.scenarioId !== undefined) { fields.push('scenario_id = ?'); values.push(input.scenarioId ?? null); }
  if (input.redirectUrl !== undefined) { fields.push('redirect_url = ?'); values.push(input.redirectUrl ?? null); }
  if (input.poolId !== undefined) { fields.push('pool_id = ?'); values.push(input.poolId ?? null); }
  if (input.introTemplateId !== undefined) { fields.push('intro_template_id = ?'); values.push(input.introTemplateId ?? null); }
  if (input.runAccountFriendAddScenarios !== undefined) {
    fields.push('run_account_friend_add_scenarios = ?');
    values.push(input.runAccountFriendAddScenarios ? 1 : 0);
  }
  if (input.isActive !== undefined) {
    fields.push('is_active = ?');
    values.push(input.isActive ? 1 : 0);
    if (!input.isActive) {
      // 受付停止はいつ・なぜ止めたかを残す。QRダイアログの停止表示が読む。
      fields.push('stopped_at = ?');
      values.push(now);
      const reason = input.stoppedReason?.trim() || null;
      fields.push('stopped_reason = ?');
      values.push(reason);
    } else {
      // 受付再開で停止の記録を消す。古い停止表示が残らないようにする。
      fields.push('stopped_at = ?');
      values.push(null);
      fields.push('stopped_reason = ?');
      values.push(null);
    }
  }

  values.push(id);
  const expected = input.expectedUpdatedAt ?? (slug !== undefined ? existing.updated_at : undefined);
  if (expected !== undefined) values.push(expected);

  const update = db.prepare(`UPDATE entry_routes SET ${fields.join(', ')} WHERE id = ?${expected !== undefined ? ' AND updated_at = ?' : ''}`).bind(...values);
  const firstMessage = input.introTemplateId ? [firstMessageReferenceStatement(db, input.introTemplateId)] : [];
  if (slug !== undefined) {
    const genre = input.genre ? prepareEntryRouteGenre(db, input.genre) : null;
    try {
      await db.batch([
        ...firstMessage,
        update,
        db.prepare("SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'ENTRY_ROUTE_VERSION_CONFLICT' END)"),
        ...(genre ? [genre] : []),
        ...(slug === existing.url_slug ? [] : saveEntryRouteSlugStatements(db, existing, slug, now)),
      ]);
    } catch (error) {
      if (isEntryRouteSlugCollision(error)) throw new EntryRouteSlugTaken();
      if (/malformed JSON|ENTRY_ROUTE_VERSION_CONFLICT/i.test(String(error))) throw new Error('ENTRY_ROUTE_VERSION_CONFLICT');
      throw error;
    }
  } else {
    const saved = firstMessage.length ? (await db.batch([...firstMessage, update])).at(-1)! : await update.run();
    if (expected !== undefined && !saved.meta.changes) throw new Error('ENTRY_ROUTE_VERSION_CONFLICT');
  }

  return getEntryRouteById(db, id);
}

export type DeleteEntryRouteResult = 'deleted' | 'not_found' | 'name_mismatch' | 'in_use';

/**
 * 取り消せない完全削除は、現在名の一致と利用履歴0件をDBのDELETE条件にも入れる。
 * route取得後にクリック等が増えた場合も、確認と削除の間で履歴だけを孤立させない。
 */
export async function deleteEntryRoute(
  db: D1Database,
  id: string,
  expectedName: string,
): Promise<DeleteEntryRouteResult> {
  const result = await db.prepare(
    `DELETE FROM entry_routes
      WHERE id = ?
        AND name = ?
        AND NOT EXISTS (SELECT 1 FROM entry_route_coupon_receipts WHERE entry_route_id = entry_routes.id)
        AND NOT EXISTS (
          SELECT 1 FROM ref_tracking rt
           WHERE rt.entry_route_id = ? OR rt.ref_code = entry_routes.ref_code
        )
        AND NOT EXISTS (
          SELECT 1 FROM friends f
           WHERE f.ref_code = entry_routes.ref_code OR f.last_ref_code = entry_routes.ref_code
        )
        AND NOT EXISTS (
          SELECT 1 FROM friend_add_events fae
           WHERE fae.entry_route_id = ? OR fae.ref_code = entry_routes.ref_code
        )
        AND NOT EXISTS (
          SELECT 1 FROM friend_add_attribution_candidates fac
           WHERE fac.entry_route_id = ? OR fac.ref_code = entry_routes.ref_code
        )
        AND NOT EXISTS (
          SELECT 1 FROM conversion_events ce
           WHERE ce.attributed_ref_code = entry_routes.ref_code
        )
        AND NOT EXISTS (
          SELECT 1 FROM entry_route_stop_suppressions ers
           WHERE ers.ref_code = entry_routes.ref_code
        )`,
  ).bind(id, expectedName, id, id, id).run();

  if ((result.meta.changes ?? 0) > 0) return 'deleted';

  const existing = await getEntryRouteById(db, id);
  if (!existing) return 'not_found';
  if (existing.name !== expectedName) return 'name_mismatch';
  return 'in_use';
}

export async function getEntryRouteById(
  db: D1Database,
  id: string,
): Promise<EntryRoute | null> {
  return db
    .prepare(`SELECT entry_routes.*, COALESCE((SELECT slug FROM entry_route_slugs WHERE entry_route_id=entry_routes.id AND is_current=1), ref_code) AS url_slug, ${FIRST_MESSAGE_NAME_SQL} AS intro_template_name FROM entry_routes WHERE id = ?`)
    .bind(id)
    .first<EntryRoute>();
}

/**
 * ファネル集計を entry_route_id ベースで返す。
 *
 *   - クリック: ref_tracking の当該 route 行数
 *               (OAuth/LIFF 完了したクリックのみ。/r/:ref ランディングで離脱
 *                したケースは現状計測対象外)
 *   - 友だち追加: friends.ref_code = entry_routes.ref_code の friend 数
 *               (first-touch 判定。friends.ref_code は初回流入時にのみ書かれる
 *                 → 既存友だちが後で別 link を踏んでもこの数には載らない)
 *   - フォーム送信: 上記 first-touch friend が送信した form_submissions 件数
 *   - CV: 上記 first-touch friend が起こした conversion_events 件数
 *
 * `/api/liff/link` は既存友だちにも ref_tracking 行を書くため、ref_tracking の
 * MIN(created_at) でなく friends.ref_code を使うことで、既存友だちの再訪問を
 * friend_add_count から除外している。
 */
export async function getEntryRouteFunnel(
  db: D1Database,
  entryRouteId: string,
): Promise<EntryRouteFunnel> {
  const row = await db
    .prepare(
      `WITH route AS (SELECT id, ref_code, line_account_id FROM entry_routes WHERE id = ?),
       first_touch AS (
         SELECT f.id AS friend_id, f.is_following
         FROM friends f
         INNER JOIN route er ON er.ref_code = f.ref_code
       )
       SELECT
         (SELECT COUNT(DISTINCT e.friend_id) FROM friend_add_events e JOIN route r ON r.id = e.entry_route_id AND r.line_account_id = e.line_account_id WHERE e.friend_kind = 'first_time') AS new_friend_add_count,
         (SELECT COUNT(*) FROM entry_route_coupon_receipts WHERE entry_route_id IN (SELECT id FROM route) AND received_at IS NOT NULL) AS coupon_received_count,
         (SELECT COUNT(DISTINCT cr.entry_route_coupon_receipt_id) FROM coupon_redemptions cr JOIN entry_route_coupon_receipts r ON r.id = cr.entry_route_coupon_receipt_id WHERE r.entry_route_id IN (SELECT id FROM route)) AS coupon_used_count,
         (SELECT COUNT(*) FROM ref_tracking WHERE entry_route_id IN (SELECT id FROM route)) AS click_count,
         (SELECT COUNT(*) FROM first_touch) AS friend_add_count,
         (SELECT COUNT(*) FROM form_submissions
            WHERE friend_id IN (SELECT friend_id FROM first_touch)) AS form_submission_count,
         (SELECT COUNT(*) FROM conversion_events
            WHERE friend_id IN (SELECT friend_id FROM first_touch)) AS cv_count,
         (SELECT COUNT(*) FROM first_touch WHERE is_following = 1) AS remainingCount,
         (SELECT COUNT(*) FROM first_touch WHERE is_following = 0) AS blockedCount,
         (SELECT COALESCE(SUM(COALESCE(ce.value_snapshot, cp.value, 0)), 0) FROM conversion_events ce
            LEFT JOIN conversion_points cp ON cp.id = ce.conversion_point_id
            WHERE ce.friend_id IN (SELECT friend_id FROM first_touch)) AS conversionValueSum`,
    )
    .bind(entryRouteId)
    .first<EntryRouteFunnel>();
  const monthly = await db.prepare(`WITH route AS (SELECT ref_code FROM entry_routes WHERE id = ?),
    cv AS (SELECT ce.friend_id, COUNT(*) AS n, SUM(COALESCE(ce.value_snapshot, cp.value, 0)) AS amount
      FROM conversion_events ce LEFT JOIN conversion_points cp ON cp.id = ce.conversion_point_id
      WHERE ce.friend_id IN (SELECT f.id FROM friends f JOIN route r ON r.ref_code = f.ref_code) GROUP BY ce.friend_id)
    SELECT strftime('%Y-%m', CASE
        WHEN substr(f.created_at,-1) = 'Z' OR substr(f.created_at,-6,1) IN ('+','-')
        THEN datetime(f.created_at,'+9 hours') ELSE f.created_at END) AS month,
      COUNT(*) AS friendAddCount,
      SUM(CASE WHEN f.is_following = 1 THEN 1 ELSE 0 END) AS remainingCount,
      SUM(CASE WHEN f.is_following = 0 THEN 1 ELSE 0 END) AS blockedCount,
      SUM(COALESCE(cv.n,0)) AS conversionCount,
      SUM(COALESCE(cv.amount,0)) AS conversionValueSum
    FROM friends f JOIN route r ON r.ref_code = f.ref_code LEFT JOIN cv ON cv.friend_id = f.id
    GROUP BY month ORDER BY month DESC`).bind(entryRouteId).all<EntryRouteMonth>();
  const summary = row ?? { new_friend_add_count: 0, coupon_received_count: 0, coupon_used_count: 0, click_count: 0, friend_add_count: 0, form_submission_count: 0, cv_count: 0, remainingCount: 0, blockedCount: 0, conversionValueSum: 0 };
  return { ...summary, valuePerFriend: summary.friend_add_count > 0 ? summary.conversionValueSum / summary.friend_add_count : null, monthly: monthly.results };

}

export interface EntryRouteSource {
  /** 画面に出す名前。utm_source か、参照元URLのホスト名 */
  label: string;
  count: number;
}

/**
 * そのリンクのクリックが「どこから来ているか」。
 *
 * 優先するのは utm_source。広告やSNSの投稿ごとに付け分けられるので、
 * 参照元URLより細かく分けられる（「Instagram アプリ」と
 * 「Instagram ストーリーズ」を分けたいのはこの理由）。
 *
 * utm_source が無いときは参照元URLのホスト名を使う。どちらも無いクリックは
 * 「直接アクセス」。QRコードや、紙に印刷したURLを打ち込んだ場合がこれになる。
 */
export async function getEntryRouteSources(
  db: D1Database,
  entryRouteId: string,
  top = 5,
): Promise<EntryRouteSource[]> {
  const { results } = await db
    .prepare(
      `SELECT
         COALESCE(
           NULLIF(TRIM(utm_source), ''),
           NULLIF(TRIM(source_url), ''),
           '直接アクセス'
         ) AS label,
         COUNT(*) AS count
       FROM ref_tracking
       WHERE entry_route_id = ?
       GROUP BY label
       ORDER BY count DESC, label ASC`,
    )
    .bind(entryRouteId)
    .all<{ label: string; count: number }>();

  // source_url はURLのまま入っている。画面に出すのはホスト名だけでよい。
  // 同じホストが utm_source 有り・無しで別行になることがあるので、
  // ホスト名にしてから足し直す。
  const merged = new Map<string, number>();
  for (const r of results ?? []) {
    const label = hostOf(r.label);
    merged.set(label, (merged.get(label) ?? 0) + r.count);
  }
  const sorted = [...merged.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => (b.count - a.count) || a.label.localeCompare(b.label));

  // 上位だけ出して残りを黙って捨てると、合計が合わずに「どこから来たか
  // 分からない分」が消える。残りは「その他」にまとめる。
  if (sorted.length <= top) return sorted;
  const rest = sorted.slice(top).reduce((sum, r) => sum + r.count, 0);
  return [...sorted.slice(0, top), { label: 'その他', count: rest }];
}

/** URLならホスト名、そうでなければそのまま返す。 */
function hostOf(value: string): string {
  if (!value.includes('://')) return value;
  try {
    return new URL(value).host || value;
  } catch {
    return value;
  }
}

export async function recordRefTracking(
  db: D1Database,
  opts: {
    refCode: string;
    friendId?: string | null;
    entryRouteId?: string | null;
    sourceUrl?: string | null;
    fbclid?: string | null;
    gclid?: string | null;
    twclid?: string | null;
    ttclid?: string | null;
    utmSource?: string | null;
    utmMedium?: string | null;
    utmCampaign?: string | null;
    userAgent?: string | null;
    ipAddress?: string | null;
    /**
     * 広告媒体への送信同意を実際に取得した時刻。
     * LINE Login / LIFFの完了は広告送信への同意ではないため、
     * 未指定は同意なし(null)としてfail-closedにする。
     */
    adConversionConsentAt?: string | null;
  },
): Promise<RefTracking> {
  const id = crypto.randomUUID();
  const now = jstNow();

  await db
    .prepare(
      `INSERT INTO ref_tracking
       (id, ref_code, friend_id, entry_route_id, source_url,
        fbclid, gclid, twclid, ttclid, utm_source, utm_medium, utm_campaign,
        user_agent, ip_address, line_account_id, ad_conversion_consent_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
         (SELECT line_account_id FROM friends WHERE id = ?), ?, ?)`,
    )
    .bind(
      id,
      opts.refCode,
      opts.friendId ?? null,
      opts.entryRouteId ?? null,
      opts.sourceUrl ?? null,
      opts.fbclid ?? null,
      opts.gclid ?? null,
      opts.twclid ?? null,
      opts.ttclid ?? null,
      opts.utmSource ?? null,
      opts.utmMedium ?? null,
      opts.utmCampaign ?? null,
      opts.userAgent ?? null,
      opts.ipAddress ?? null,
      opts.friendId ?? null,
      opts.adConversionConsentAt ?? null,
      now,
    )
    .run();

  if (opts.friendId) {
    await db
      .prepare(`UPDATE friends SET last_ref_code = ?, last_ref_at = ? WHERE id = ?`)
      .bind(opts.refCode, now, opts.friendId)
      .run();
  }

  return (await db
    .prepare(`SELECT * FROM ref_tracking WHERE id = ?`)
    .bind(id)
    .first<RefTracking>())!;
}

const CLICK_COLUMN_BY_PLATFORM = {
  meta: 'fbclid',
  google: 'gclid',
  x: 'twclid',
  tiktok: 'ttclid',
} as const;

/**
 * 媒体ごとに、同じaccountで直近の利用可能なクリックIDを選ぶ。
 * 期限は [記録時刻, 記録時刻+日数) とし、満了時刻ちょうどは期限切れ。
 */
export async function selectAdClickForPlatform(
  db: D1Database,
  input: {
    friendId: string;
    lineAccountId: string;
    platformName: keyof typeof CLICK_COLUMN_BY_PLATFORM;
    validityDays: number;
    now?: Date;
  },
): Promise<AdClickSelection> {
  const clickIdType = CLICK_COLUMN_BY_PLATFORM[input.platformName];
  const now = input.now ?? new Date();
  const rows = await db
    .prepare(
      `SELECT id, ${clickIdType} AS click_id, created_at,
              strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+' || ? || ' days') AS expires_at,
              ad_conversion_consent_at, ip_address, user_agent
       FROM ref_tracking
       WHERE friend_id = ? AND line_account_id = ?
         AND ${clickIdType} IS NOT NULL AND TRIM(${clickIdType}) <> ''
       ORDER BY
         CASE
           WHEN ad_conversion_consent_at IS NOT NULL
             AND julianday(created_at, '+' || ? || ' days') > julianday(?) THEN 0
           WHEN ad_conversion_consent_at IS NULL
             AND julianday(created_at, '+' || ? || ' days') > julianday(?) THEN 1
           ELSE 2
         END,
         julianday(created_at) DESC, id DESC
       LIMIT 1`,
    )
    .bind(
      input.validityDays,
      input.friendId,
      input.lineAccountId,
      input.validityDays,
      now.toISOString(),
      input.validityDays,
      now.toISOString(),
    )
    .all<{
      id: string;
      click_id: string;
      created_at: string;
      expires_at: string | null;
      ad_conversion_consent_at: string | null;
      ip_address: string | null;
      user_agent: string | null;
    }>();
  const row = rows.results[0];
  if (!row) return { status: 'missing_click_id', clickIdType };

  const recordedAtMs = new Date(row.created_at).getTime();
  const expiresAt = row.expires_at ?? row.created_at;
  const expiresAtMs = new Date(expiresAt).getTime();
  const common = {
    refTrackingId: row.id,
    clickId: row.click_id,
    clickIdType,
    recordedAt: row.created_at,
    expiresAt,
  };
  if (!row.ad_conversion_consent_at && expiresAtMs > now.getTime()) {
    return { status: 'missing_consent', ...common };
  }
  if (!Number.isFinite(recordedAtMs) || expiresAtMs <= now.getTime()) {
    return { status: 'expired', ...common };
  }
  return {
    status: 'eligible',
    ...common,
    consentAt: row.ad_conversion_consent_at!,
    ipAddress: row.ip_address,
    userAgent: row.user_agent,
  };
}

export async function getRefTrackingWithClickIds(
  db: D1Database,
  friendId: string,
): Promise<RefTracking | null> {
  return db
    .prepare(
      `SELECT * FROM ref_tracking
       WHERE friend_id = ?
       AND (fbclid IS NOT NULL OR gclid IS NOT NULL OR twclid IS NOT NULL OR ttclid IS NOT NULL)
       ORDER BY created_at DESC
       LIMIT 1`,
    )
    .bind(friendId)
    .first<RefTracking>();
}

export async function getRefTrackingByFriend(
  db: D1Database,
  friendId: string,
): Promise<RefTracking[]> {
  const result = await db
    .prepare(`SELECT * FROM ref_tracking WHERE friend_id = ? ORDER BY created_at DESC`)
    .bind(friendId)
    .all<RefTracking>();
  return result.results;
}

export async function getRefTrackingStats(
  db: D1Database,
  refCode: string,
): Promise<{ ref_code: string; count: number }> {
  const row = await db
    .prepare(
      `SELECT ref_code, COUNT(*) as count FROM ref_tracking WHERE ref_code = ? GROUP BY ref_code`,
    )
    .bind(refCode)
    .first<{ ref_code: string; count: number }>();
  return row ?? { ref_code: refCode, count: 0 };
}
