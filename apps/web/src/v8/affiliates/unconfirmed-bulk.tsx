'use client'

import { Fragment, useCallback, useSyncExternalStore } from 'react'
import Button from '@/components/shared/button'
import { formatNumber } from '@/lib/format'

/**
 * 停止・承認の操作で、結果を確認できない対象の控え。店ごとに持ち、次の操作・店の切り替え・画面の移動では消さない。
 * 消えるのは、一覧で状態が変わったと分かった時と、本人が［確かめました］を押した時だけ。
 */
export type UnconfirmedBulkItem = {
  id: string
  label: string
  /** 送る前の状態。一覧の状態がこれと違えば、確かめられたとみなす。 */
  before: string
  /** 引き出しで、その人の対象だけを出すための紹介者 ID。 */
  affiliateId?: string
}
export type UnconfirmedBulkKind = 'stop' | 'approval'

const EMPTY: readonly UnconfirmedBulkItem[] = []
const held = new Map<string, readonly UnconfirmedBulkItem[]>()
const listeners = new Set<() => void>()
const keyOf = (kind: UnconfirmedBulkKind, accountId: string | null) => `${kind}:${accountId ?? ''}`

function write(key: string, next: readonly UnconfirmedBulkItem[]) {
  if (next.length > 0) held.set(key, next)
  else held.delete(key)
  for (const listener of listeners) listener()
}

export function rememberUnconfirmed(kind: UnconfirmedBulkKind, accountId: string | null, items: readonly UnconfirmedBulkItem[]) {
  const key = keyOf(kind, accountId)
  const added = new Set(items.map((item) => item.id))
  write(key, [...(held.get(key) ?? EMPTY).filter((item) => !added.has(item.id)), ...items])
}

/** 読めた一覧で状態が変わったと分かった対象だけを消す。一覧にいない対象と、送る前のままの対象は残す。 */
export function settleUnconfirmed(kind: UnconfirmedBulkKind, accountId: string | null, states: ReadonlyMap<string, string>) {
  const key = keyOf(kind, accountId)
  const current = held.get(key)
  if (!current) return
  const next = current.filter((item) => (states.get(item.id) ?? item.before) === item.before)
  if (next.length !== current.length) write(key, next)
}

export function heldUnconfirmed(kind: UnconfirmedBulkKind, accountId: string | null): readonly UnconfirmedBulkItem[] {
  return held.get(keyOf(kind, accountId)) ?? EMPTY
}

export function acknowledgeUnconfirmed(kind: UnconfirmedBulkKind, accountId: string | null, ids: readonly string[]) {
  const key = keyOf(kind, accountId)
  write(key, (held.get(key) ?? EMPTY).filter((item) => !ids.includes(item.id)))
}

export function useUnconfirmedBulk(kind: UnconfirmedBulkKind, accountId: string | null): readonly UnconfirmedBulkItem[] {
  const key = keyOf(kind, accountId)
  return useSyncExternalStore(
    useCallback((listener) => { listeners.add(listener); return () => { listeners.delete(listener) } }, []),
    () => held.get(key) ?? EMPTY,
    () => EMPTY,
  )
}

/** 試験用。画面からは呼ばない。 */
export function resetUnconfirmedBulk() {
  held.clear()
  for (const listener of listeners) listener()
}

const LABEL_LIMIT = 5

/** 知らせの中の1文。入り切らない時は文の頭で折り返し、言葉の途中では割らない。 */
export function WholeSentence({ children }: { children: string }) {
  return <span className="inline-block">{children}</span>
}

/** 1文を1行に並べる。「、」で終わる部分は、入り切るなら次の部分と同じ行に続ける。 */
export function SentenceLines({ sentences }: { sentences: readonly string[] }) {
  return <>{sentences.map((sentence, index) => (
    <Fragment key={sentence}>
      {index > 0 && !sentences[index - 1]!.endsWith('、') ? <br /> : null}
      <WholeSentence>{sentence}</WholeSentence>
    </Fragment>
  ))}</>
}

export function CheckListSentence() {
  return <WholeSentence>一覧で今の状態を確かめてください。</WholeSentence>
}

export function UnconfirmedBulkActions({ onReload, onAcknowledge }: { onReload?: () => void; onAcknowledge?: () => void }) {
  if (!onReload && !onAcknowledge) return null
  return (
    <span className="ml-2 inline-flex gap-4">
      {onReload ? <Button type="button" variant="text" size="inline" onClick={onReload}>一覧を読み直す</Button> : null}
      {onAcknowledge ? <Button type="button" variant="text" size="inline" onClick={onAcknowledge}>確かめました</Button> : null}
    </span>
  )
}

export function UnconfirmedBulkNote({ items, subject, unit, onReload, onAcknowledge }: {
  items: readonly UnconfirmedBulkItem[]
  /** 例：「止まったか確認できない紹介者」。 */
  subject: string
  unit: string
  onReload: () => void
  onAcknowledge: () => void
}) {
  const rest = items.length - LABEL_LIMIT
  return (
    <>
      {`${subject} ${formatNumber(items.length)} ${unit}：${items.slice(0, LABEL_LIMIT).map((item) => item.label).join('、')}${rest > 0 ? ` ほか ${formatNumber(rest)} ${unit}` : ''}。`}
      <CheckListSentence />
      <UnconfirmedBulkActions onReload={onReload} onAcknowledge={onAcknowledge} />
    </>
  )
}
