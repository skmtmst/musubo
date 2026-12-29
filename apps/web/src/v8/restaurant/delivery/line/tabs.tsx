import { Tabs } from '@/components/shared/tabs'

export type LineDeliveryView = 'orders' | 'menu' | 'settings'
const BASE = '/restaurant-test/delivery'
const ITEMS: Array<{ label: string; key: LineDeliveryView; href: string }> = [
  { label: '受注', key: 'orders', href: BASE },
  { label: 'メニューと値段', key: 'menu', href: `${BASE}?view=menu` },
  { label: '設定', key: 'settings', href: `${BASE}?view=settings` },
]

/** デリバリーの中の画面。Uber Direct をつないだ店にだけ出す。 */
export default function DeliveryTabs({ current }: { current: LineDeliveryView }) {
  return <Tabs label="デリバリーの画面" items={ITEMS.map(({ key, label, href }) => ({ label, href, current: key === current }))} />
}
