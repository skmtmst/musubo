import { Tabs } from '@/components/shared/tabs'

export type LineDeliveryView = 'menu' | 'profit' | 'settings'
export const isLineDeliveryView = (value: string | null): value is LineDeliveryView => value === 'menu' || value === 'profit' || value === 'settings'
const BASE = '/restaurant-test/delivery'
const ITEMS = [
  { label: '受注', key: 'orders', href: BASE },
  { label: 'メニューと値段', key: 'menu', href: `${BASE}?view=menu` },
  { label: '利益', key: 'profit', href: `${BASE}?view=profit` },
  { label: '設定', key: 'settings', href: `${BASE}?view=settings` },
]

/** デリバリーの中の4つの画面。Uber Direct をつないだ店にだけ出す。 */
export default function DeliveryTabs({ current }: { current: LineDeliveryView | 'orders' }) {
  return <Tabs label="デリバリーの画面" items={ITEMS.map(({ key, label, href }) => ({ label, href, current: key === current }))} />
}
