'use client'

import { useEffect, useState, type ReactNode } from 'react'
import BulkBar from './bulk-bar'
import BulkRunDialog, { type BulkRunAction } from './bulk-run-dialog'
import Button from './button'
import type { ListLeadSelection } from './list-lead'

/**
 * まとめて操作の1つ。button はバーの押しボタンの文字。
 * lockedReason があると、権限の足りない人には押せない灰色のボタンと理由の吹き出しを出す（隠さない）。
 */
export type ListBulkAction<T> = BulkRunAction<T> & { key: string; button: string; lockedReason?: string | null }

/**
 * 一覧の左はしの四角で選び、白いバー（BulkBar）から操作を選ぶ→確かめる→結果の窓（BulkRunDialog）。
 * 操作は「…」にある物のうち、まとめてやって安全な物だけを渡す（フォルダへ移す・停止・保管・削除）。
 * 公開・送信・配布・有効にする、はここに入れない。1件ずつの API をくり返し、失敗だけ残してやり直せる。
 *
 * 選べるのは今見えている行だけ。絞り込み・検索・ページ・フォルダ・店（resetKey・accountId）が変わったら選択を外し、
 * 見えなくなった行は対象に入れない。権限を失ったら開いている窓を閉じて選択を外す。
 */
export function useListBulk<T>({ items, getId, getName, noun, accountId, resetKey, canEdit, pending = false, busy = false, actions, hint, onChanged }: {
  /** いま表に出ている行（このページ）。 */
  items: readonly T[]
  getId: (item: T) => string
  getName: (item: T) => string
  /** 「リマインダ」など、窓の題に使う名前。 */
  noun: string
  accountId: string | null | undefined
  /** 絞り込み・検索・ページ・フォルダなど、見えている行の範囲を決める値をつないだ文字。変わると選択を外す。 */
  resetKey: string
  canEdit: boolean
  /** 権限をまだ確かめている間。鍵や「閲覧のみ」は出さず、押せないだけにする。 */
  pending?: boolean
  /** 一覧が保存中など、いま選び直させたくない間。 */
  busy?: boolean
  actions: ListBulkAction<T>[]
  hint?: ReactNode
  /** 1回でも実行したら呼ぶ。成功した物と、残った（失敗した）物の ID。 */
  onChanged: (result: { succeededIds: string[]; failedIds: string[] }) => void
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [openKey, setOpenKey] = useState<string | null>(null)
  const allowed = canEdit && !pending
  useEffect(() => { setSelected(new Set()); setOpenKey(null) }, [accountId, resetKey, allowed])
  const shownIds = items.map(getId)
  const shownSelected = shownIds.filter(id => selected.has(id))
  const readonlyReason = canEdit || pending ? null : '閲覧のみのため選べません'
  const setMany = (ids: string[], checked: boolean) => setSelected(current => {
    const next = new Set(current)
    for (const id of ids) { if (checked) next.add(id); else next.delete(id) }
    return next
  })

  const pageSelection: ListLeadSelection = {
    label: `表示中の${noun}をすべて選ぶ`,
    checked: allowed && shownIds.length > 0 && shownSelected.length === shownIds.length,
    indeterminate: allowed && shownSelected.length > 0 && shownSelected.length < shownIds.length,
    unavailableReason: readonlyReason ?? (allowed && shownIds.length === 0 ? `選べる${noun}がありません` : null),
    disabled: pending || busy,
    onCheckedChange: checked => { if (allowed) setMany(shownIds, checked) },
  }
  const rowSelection = (item: T): ListLeadSelection => ({
    label: `${getName(item)}を選ぶ`,
    checked: allowed && selected.has(getId(item)),
    unavailableReason: readonlyReason,
    disabled: pending || busy,
    onCheckedChange: checked => { if (allowed) setMany([getId(item)], checked) },
  })

  /* 対象は常に、今見えている行のうち選ばれている物だけ。 */
  const targets = allowed ? items.filter(item => selected.has(getId(item))) : []
  const action = actions.find(item => item.key === openKey)
  const actionLocked = Boolean(action?.lockedReason)
  useEffect(() => { if (actionLocked) setOpenKey(null) }, [actionLocked])
  const bar = targets.length > 0 ? <BulkBar count={targets.length} onClear={() => setSelected(new Set())} hint={hint}>
    {actions.map(item => item.destructive
      ? <Button key={item.key} type="button" variant="text" textTone="danger" lockedReason={item.lockedReason ?? undefined} onClick={() => { if (!item.lockedReason) setOpenKey(item.key) }}>{item.button}</Button>
      : <Button key={item.key} type="button" variant="secondary" lockedReason={item.lockedReason ?? undefined} onClick={() => { if (!item.lockedReason) setOpenKey(item.key) }}>{item.button}</Button>)}
  </BulkBar> : null

  const dialog = allowed && action && !actionLocked ? <BulkRunDialog<T>
    noun={noun}
    targets={targets}
    getId={getId}
    getName={getName}
    action={action}
    onFinish={(result) => { setSelected(new Set(result.failedIds)); onChanged(result) }}
    onClose={() => setOpenKey(null)}
  /> : null

  return { pageSelection, rowSelection, bar, dialog, isSelected: (id: string) => allowed && selected.has(id) }
}
