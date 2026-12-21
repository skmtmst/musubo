'use client'

import { useState } from 'react'
import Card, { CardHeader } from '@/components/shared/card'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import { GridTable, GridRow, GridCell } from '@/components/shared/grid-table'

type SetupTab = 'menus' | 'staff' | 'hours'
const ITEMS = [
  { key: 'menus', label: 'メニューを作る', action: 'メニューを設定する' },
  { key: 'staff', label: '担当スタッフを登録して割り当てる', action: '担当スタッフを設定する' },
  { key: 'hours', label: '受付枠を決める', action: '受付枠を設定する' },
] as const

/** 既存のタブ移動口を使い、書きかけの確認を通す導入案内。 */
export default function BookingSetupGuide({ ready, failed = false, onSelect }: {
  tab: string
  failed?: boolean
  ready: readonly [boolean | null, boolean | null, boolean | null]
  onSelect: (tab: SetupTab) => void
}) {
  const [collapsed, setCollapsed] = useState(false)
  const done = ready.filter(value => value === true).length
  const configured = done === ITEMS.length
  const next = ready.findIndex(value => value !== true)
  return <Card variant="form">
    <CardHeader size="stacked" title="予約受付を始める3手順" meta={ready.some(value => value === null) ? failed ? '— / 3（取得失敗）' : '— / 3（確認中）' : `${done}/3 済み`}
      action={configured ? <Button variant="text" onClick={() => setCollapsed(value => !value)}>{collapsed ? '手順を見る' : '手順を畳む'}</Button> : undefined} />
    {!configured || !collapsed ? <GridTable label="予約受付を始める3手順" framed={false}
      design={{ columns: 'minmax(0, 1fr) max-content max-content', gap: 'var(--polish-space-card)', rowPadding: 'var(--polish-space-card)', fontSize: 'var(--text-body)' }}>
      {ITEMS.map((item, index) => <GridRow key={item.key}>
        <GridCell>{`${index + 1} ${item.label}`}</GridCell>
        <GridCell><StatusBadge tone={ready[index] === true || ready[index] === false && index === next ? 'success' : 'neutral'}>{ready[index] === true ? '済み' : ready[index] === null ? '未確認' : index === next ? '次はここ' : '未設定'}</StatusBadge></GridCell>
        <GridCell align="right"><Button onClick={() => onSelect(item.key)}>{item.action}</Button></GridCell>
      </GridRow>)}
    </GridTable> : null}
    {ready.some(value => value === null) ? <Notice tone={failed ? 'warn' : 'info'}>{failed ? '設定状況を読み込めませんでした。各タブからもう一度読み込んでください。' : '設定状況を確認しています。'}</Notice> : null}
  </Card>
}
