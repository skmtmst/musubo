import { Tabs } from '@/components/shared/tabs'

/** 「代理店」の中の切り替え。報酬の条件も、ここにまとめる。 */
export default function AgencyTabs({ current }: { current: 'list' | 'patterns' }) {
  return <Tabs size="compact" label="代理店の切り替え" items={[
    { label: '代理店', href: '/ops/agencies', current: current === 'list' },
    { label: '報酬パターン', href: '/ops/agencies?tab=patterns', current: current === 'patterns' },
  ]} />
}
