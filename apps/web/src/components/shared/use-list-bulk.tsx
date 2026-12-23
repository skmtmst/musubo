'use client'

import { useEffect, useState, type ReactNode } from 'react'
import BulkBar from './bulk-bar'
import BulkRunDialog, { type BulkRunAction } from './bulk-run-dialog'
import Button from './button'
import type { ListLeadSelection } from './list-lead'

/** まとめて操作の1つ。button はバーの押しボタンの文字。 */
export type ListBulkAction<T> = BulkRunAction<T> & { key: string; button: string }

/**
 * 一覧の左はしの四角で選び、白いバー（BulkBar）から操作を選ぶ→確かめる→結果の窓（BulkRunDialog）。
 * 操作は「…」にある物のうち、まとめてやって安全な物だけを渡す（フォルダへ移す・停止・保管・削除）。
 * 公開・送信・配布・有効にする、はここに入れない。1件ずつの API をくり返し、失敗だけ残してやり直せる。
 */
export function useListBulk<T>({ items, getId, getName, noun, accountId, canEdit, actions, hint, onChanged }: {
  /** いま表に出ている行（このページ）。 */
  items: readonly T[]
  getId: (item: T) => string
  getName: (item: T) => string
  /** 「リマインダ」など、窓の題に使う名前。 */
  noun: string
  accountId: string | null | undefined
  canEdit: boolean
  actions: ListBulkAction<T>[]
  hint?: ReactNode
  onChanged: () => void
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [openKey, setOpenKey] = useState<string | null>(null)
  useEffect(() => { setSelected(new Set()); setOpenKey(null) }, [accountId])
  const shownIds = items.map(getId)
  const shownSelected = shownIds.filter(id => selected.has(id))
  const readonlyReason = canEdit ? null : '閲覧のみのため選べません'
  const setMany = (ids: string[], checked: boolean) => setSelected(current => {
    const next = new Set(current)
    for (const id of ids) { if (checked) next.add(id); else next.delete(id) }
    return next
  })

  const pageSelection: ListLeadSelection = {
    label: `表示中の${noun}をすべて選ぶ`,
    checked: shownIds.length > 0 && shownSelected.length === shownIds.length,
    indeterminate: shownSelected.length > 0 && shownSelected.length < shownIds.length,
    unavailableReason: readonlyReason ?? (shownIds.length === 0 ? `選べる${noun}がありません` : null),
    onCheckedChange: checked => setMany(shownIds, checked),
  }
  const rowSelection = (item: T): ListLeadSelection => ({
    label: `${getName(item)}を選ぶ`,
    checked: selected.has(getId(item)),
    unavailableReason: readonlyReason,
    onCheckedChange: checked => setMany([getId(item)], checked),
  })

  const targets = items.filter(item => selected.has(getId(item)))
  const bar = canEdit && targets.length > 0 ? <BulkBar count={targets.length} total={shownIds.length} onSelectAll={() => setMany(shownIds, true)} onClear={() => setSelected(new Set())} hint={hint}>
    {actions.map(action => action.destructive
      ? <Button key={action.key} type="button" variant="text" textTone="danger" onClick={() => setOpenKey(action.key)}>{action.button}</Button>
      : <Button key={action.key} type="button" variant="secondary" onClick={() => setOpenKey(action.key)}>{action.button}</Button>)}
  </BulkBar> : null

  const action = actions.find(item => item.key === openKey)
  const dialog = action ? <BulkRunDialog<T>
    noun={noun}
    targets={targets}
    getId={getId}
    getName={getName}
    action={action}
    onFinish={({ failedIds }) => { setSelected(new Set(failedIds)); onChanged() }}
    onClose={() => setOpenKey(null)}
  /> : null

  return { pageSelection, rowSelection, bar, dialog, isSelected: (id: string) => selected.has(id) }
}
