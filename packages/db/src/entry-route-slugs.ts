import type { EntryRouteSlugAvailability } from '@line-crm/shared';

export class EntryRouteSlugTaken extends Error {
  constructor() { super('ENTRY_ROUTE_SLUG_TAKEN'); }
}

export function isEntryRouteSlugFormat(slug: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(slug);
}

// main is the historical generic landing link; xh: is the private handshake.
function reservedSlug(slug: string): boolean {
  return slug === 'main' || slug.startsWith('xh:');
}

// All writers check the other tables inside the same write/transaction.
// The primary key reserves former slugs as well as the current one.
const taken = `EXISTS (SELECT 1 FROM entry_route_slugs s WHERE s.slug=requested.slug AND s.entry_route_id<>requested.route_id)
 OR EXISTS (SELECT 1 FROM entry_routes r WHERE r.ref_code=requested.slug AND r.id<>requested.route_id)
 OR EXISTS (SELECT 1 FROM affiliate_links a WHERE a.ref_code=requested.slug)
 OR EXISTS (SELECT 1 FROM tracked_links t WHERE t.id=requested.slug)
 OR EXISTS (SELECT 1 FROM traffic_pools p WHERE p.slug=requested.slug)
 OR EXISTS (SELECT 1 FROM ref_tracking t WHERE t.ref_code=requested.slug)`;

export async function entryRouteSlugAvailability(db: D1Database, route: { id: string; ref_code: string; url_slug?: string }, slug: string): Promise<EntryRouteSlugAvailability> {
  if (slug === route.ref_code || slug === route.url_slug) return { available: true };
  if (reservedSlug(slug)) return { available: false, reason: 'taken' };
  if (!isEntryRouteSlugFormat(slug)) return { available: false, reason: 'format' };
  const conflict = await db.prepare(`WITH requested(slug,route_id) AS (VALUES (?,?))
    SELECT ${taken} AS taken FROM requested`).bind(slug, route.id).first<{ taken: number }>();
  return conflict?.taken ? { available: false, reason: 'taken' } : { available: true };
}

/** Execute within the same batch as the route's version-checked update. */
export function saveEntryRouteSlugStatements(db: D1Database, route: { id: string; ref_code: string }, slug: string, now: string): D1PreparedStatement[] {
  if (slug !== route.ref_code && reservedSlug(slug)) throw new EntryRouteSlugTaken();
  if (slug !== route.ref_code && !isEntryRouteSlugFormat(slug)) throw new Error('ENTRY_ROUTE_SLUG_FORMAT');
  return [
    db.prepare('UPDATE entry_route_slugs SET is_current=0 WHERE entry_route_id=? AND is_current=1').bind(route.id),
    // NOT NULL makes a namespace conflict abort the entire batch, including the route edit.
    db.prepare(`INSERT INTO entry_route_slugs(slug,entry_route_id,is_current,created_at)
      SELECT CASE WHEN requested.slug=? OR NOT (${taken}) THEN requested.slug ELSE NULL END,
        requested.route_id,1,? FROM (SELECT ? AS slug, ? AS route_id) requested WHERE 1
      ON CONFLICT(slug) DO UPDATE SET is_current=1 WHERE entry_route_slugs.entry_route_id=excluded.entry_route_id`)
      .bind(route.ref_code, now, slug, route.id),
  ];
}

export function isEntryRouteSlugCollision(error: unknown): boolean {
  return /(?:NOT NULL|UNIQUE) constraint failed: entry_route_slugs\.slug/i.test(String(error));
}
