'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import BulkBar from './bulk-bar'
import BulkRunDialog, { type BulkRunAction } from './bulk-run-dialog'
import { pruneSelection } from './bulk-scope'
import { useBulkRunner } from './bulk-runner'
import Button from './button'
import type { ListLeadHeadSelection, ListLeadSelection } from './list-lead'

/**
 * まとめて操作の1つ。button はバーの押しボタンの文字。
 * lockedReason があると、権限の足りない人には押せない灰色のボタンと理由の吹き出しを出す（隠さない）。
 * onlyWhenApplies を付けた操作は、選んだ中に効く行（applies）が1つも無い間はバーに出さない（行の種類で使える操作が違う一覧用）。
 */
export type ListBulkAction<T> = BulkRunAction<T> & { key: string; button: string; lockedReason?: string | null; onlyWhenApplies?: boolean }

/**
 * 一覧の左はしの四角で選び、白いバー（BulkBar）から操作を選ぶ→確かめる→結果の窓（BulkRunDialog）。
 * 操作は「…」にある物のうち、まとめてやって安全な物だけを渡す（フォルダへ移す・停止・保管・削除）。
 * 公開・送信・配布・有効にする、はここに入れない。1件ずつの API をくり返し、失敗だけ残してやり直せる。
 *
 * 選べるのは今見えている行だけ。絞り込み・検索・ページ・フォルダ・店（resetKey・accountId）が変わったら選択を外し、
 * 見えなくなった行は対象に入れない。権限を失ったら開いている窓を閉じて選択を外す。
 */
export function useListBulk<T>({ items, getId, getName, noun, accountId, resetKey, canEdit, pending = false, loading = false, busy = false, selectable, actions, hint, onChanged }: {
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
  /** 一覧を読み込んでいる間。前の条件の行は選べない。 */
  loading?: boolean
  /** 一覧が保存中など、いま選び直させたくない間。帯と窓も押せない。 */
  busy?: boolean
  /** 選べない行（共通項目など）の理由。null なら選べる。選べない行は全選択にも件数にも入らない。 */
  selectable?: (item: T) => string | null
  actions: ListBulkAction<T>[]
  hint?: ReactNode
  /** 実行したら呼ぶ（途中で止めた時も）。成功した物と、残った（やり直せる）物の ID。 */
  onChanged: (result: { succeededIds: string[]; failedIds: string[] }) => void
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [openKey, setOpenKey] = useState<string | null>(null)
  const allowed = canEdit && !pending
  useEffect(() => { setSelected(new Set()); setOpenKey(null) }, [accountId, resetKey, allowed])
  const shownIds = items.map(getId)
  const shownKey = shownIds.join('\u0000')
  /* 一覧から消えた行の選択は外す。戻ってきても選ばれていない。 */
  useEffect(() => { setSelected(current => pruneSelection(current, shownKey ? shownKey.split('\u0000') : [])) }, [shownKey])
  const reasonOf = (item: T) => selectable?.(item) ?? null
  const pickable = items.filter(item => !reasonOf(item))
  const pickableIds = pickable.map(getId)
  const pickedOnPage = pickableIds.filter(id => selected.has(id))
  const readonlyReason = canEdit || pending ? null : '閲覧のみのため選べません'
  const frozen = pending || busy || loading
  const setMany = (ids: string[], checked: boolean) => setSelected(current => {
    const next = new Set(current)
    for (const id of ids) { if (checked) next.add(id); else next.delete(id) }
    return next
  })

  /* 見出しの四角は、このページの選べる行だけを選ぶ。 */
  const pageSelection: ListLeadHeadSelection = {
    label: `表示中の${noun}をすべて選ぶ`,
    resetKey: `${accountId ?? ''}|${resetKey}`,
    checked: allowed && pickableIds.length > 0 && pickedOnPage.length === pickableIds.length,
    indeterminate: allowed && pickedOnPage.length > 0 && pickedOnPage.length < pickableIds.length,
    unavailableReason: readonlyReason ?? (allowed && !loading && pickableIds.length === 0 ? `選べる${noun}がありません` : null),
    disabled: frozen,
    onCheckedChange: checked => { if (allowed && !frozen) setMany(pickableIds, checked) },
  }
  const rowSelection = (item: T): ListLeadSelection => ({
    label: `${getName(item)}を選ぶ`,
    checked: allowed && !reasonOf(item) && selected.has(getId(item)),
    /* 権限の確認中は「閲覧のみ」を出さない。行そのものの理由（共通項目など）は権限と関係ないので出す。 */
    unavailableReason: pending ? reasonOf(item) : readonlyReason ?? reasonOf(item),
    disabled: frozen,
    onCheckedChange: checked => { if (allowed && !frozen && !reasonOf(item)) setMany([getId(item)], checked) },
  })

  /* 対象は常に、今見えていて選べる行のうち選ばれている物だけ。 */
  const chosen = allowed ? pickable.filter(item => selected.has(getId(item))) : []
  const targets = loading ? [] : chosen
  const action = actions.find(item => item.key === openKey)
  const actionLocked = Boolean(action?.lockedReason)
  useEffect(() => { if (actionLocked) setOpenKey(null) }, [actionLocked])
  /* 操作の世代。店・条件・権限が変わると窓の中の実行は次の更新を始めない。 */
  const scope = [accountId ?? '', resetKey, allowed, openKey ?? '', actionLocked].join('|')
  /* 窓の中の照らし合わせは、読み込み中でも今見えている行で行う（読み込み中は始めず、実行中なら終わるのを待つ）。 */
  const runner = useBulkRunner<T>({ getId, live: chosen, scope, allowed, loading })
  const pickableRef = useRef(pickableIds)
  pickableRef.current = pickableIds
  /* 店が変わった後に着いた結果では、前の店の一覧を読み直さない。 */
  const accountRef = useRef(accountId)
  accountRef.current = accountId
  const onChangedRef = useRef(onChanged)
  onChangedRef.current = onChanged
  const openedAccount = accountId
  const changedHere = (result: { succeededIds: string[]; failedIds: string[] }) => { if (accountRef.current === openedAccount) onChangedRef.current(result) }
  const openAction = (item: ListBulkAction<T>) => { if (!item.lockedReason && !busy) setOpenKey(item.key) }
  const bar = targets.length > 0 ? <BulkBar runner={runner} count={targets.length} onClear={() => setSelected(new Set())} hint={hint}>
    {actions.filter(item => !item.onlyWhenApplies || targets.some(target => item.applies?.(target) ?? true)).map(item => item.destructive
      ? <Button key={item.key} type="button" variant="text" textTone="danger" lockedReason={item.lockedReason ?? undefined} disabled={busy} onClick={() => openAction(item)}>{item.button}</Button>
      : <Button key={item.key} type="button" variant="secondary" lockedReason={item.lockedReason ?? undefined} disabled={busy} onClick={() => openAction(item)}>{item.button}</Button>)}
  </BulkBar> : null

  const dialog = allowed && action && !actionLocked ? <BulkRunDialog<T>
    noun={noun}
    runner={runner}
    getId={getId}
    getName={getName}
    action={action}
    blocked={busy}
    /* やり直せる物だけを選び直す。今の一覧に無い ID は入れない。 */
    onFinish={(result) => { const shown = new Set(pickableRef.current); setSelected(new Set(result.failedIds.filter(id => shown.has(id)))); changedHere(result) }}
    onInterrupted={changedHere}
    onClose={() => setOpenKey(null)}
  /> : null

  return { pageSelection, rowSelection, bar, dialog, isSelected: (id: string) => allowed && selected.has(id) }
}
