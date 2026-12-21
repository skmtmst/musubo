/** LIFFに結び付く店が1つのときだけ、その店の既存の席予約入口を返す。 */
export async function restaurantBookingEntry(db: D1Database, accountId: string, liffId: string): Promise<string | null> {
  const stores = await db.prepare(`SELECT id FROM rt_stores
    WHERE line_account_id=? AND status='active' LIMIT 2`)
    .bind(accountId).all<{ id: string }>();
  if (stores.results.length !== 1) return null;
  // store_id が主キー。既存の共有リンクと同じ、店舗ごとの1件を使う。
  const link = await db.prepare('SELECT token FROM rt_reservation_links WHERE store_id=?')
    .bind(stores.results[0].id).first<{ token: string }>();
  if (!link?.token) return null;
  return `/o?${new URLSearchParams({ liffId, page: 'restaurant', token: link.token })}`;
}
