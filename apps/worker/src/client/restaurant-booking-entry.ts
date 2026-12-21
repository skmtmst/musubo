/** 古いサロン予約リンクも、飲食店では席予約へそろえる。 */
export function restaurantBookingLocation(current: string, entry: string): string {
  const url = new URL(current);
  const target = new URL(entry, url.origin);
  if (target.origin !== url.origin || target.pathname !== '/o' || target.searchParams.get('page') !== 'restaurant' || !target.searchParams.get('token')) {
    throw new Error('席予約の入口を確認できませんでした。お店にお問い合わせください。');
  }
  const history = url.pathname === '/booking/history' || url.searchParams.get('tab') === 'history' || url.searchParams.get('view') === 'history';
  url.pathname = target.pathname;
  for (const key of ['page', 'token', 'liffId']) url.searchParams.set(key, target.searchParams.get(key)!);
  if (history) url.searchParams.set('view', 'mine');
  return `${url.pathname}${url.search}${url.hash}`;
}
