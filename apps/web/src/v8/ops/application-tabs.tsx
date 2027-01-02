import { Tabs } from '@/components/shared/tabs'

/** 「申込アカウント」の中の切り替え。承認の時に選ぶ利用条件も、ここで決める。 */
export default function ApplicationTabs({ current }: { current: 'list' | 'conditions' }) {
  return <Tabs size="compact" label="申込アカウントの切り替え" items={[
    { label: '申込', href: '/ops/applications', current: current === 'list' },
    { label: '利用条件', href: '/ops/applications?tab=conditions', current: current === 'conditions' },
  ]} />
}
