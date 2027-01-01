import { formatYen } from '@line-crm/shared';
import type { RestaurantMenuItem } from '../../lib/api.js';

/** 画面に出す料理。編集中の見本では、値段がまだ無いことがある。 */
export type MenuViewItem = Omit<RestaurantMenuItem, 'price'> & { price: number | null };

/** 説明か写真がある物だけ、押して詳細を開ける。 */
export function hasMenuDetail(item: Pick<MenuViewItem, 'description' | 'photos'>): boolean {
  return Boolean(item.description?.trim()) || item.photos.length > 0;
}

export function menuPeriods(item: MenuViewItem): string {
  const labels: Record<string, string> = { lunch: 'ランチ', dinner: 'ディナー' };
  return item.servicePeriods.flatMap((period) => labels[period] ?? []).join('・');
}

export function menuPrice(price: number): string {
  return formatYen(price).replace(/^¥(.+)$/, '$1円');
}
