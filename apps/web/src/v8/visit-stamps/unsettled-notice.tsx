'use client'

import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import { dismissible, retryable, type UnsettledWrite } from './unsettled-writes'

/** 帯の文。what は「前の押印（○○さん・2 個）」のような、何の書き込みか。 */
export function unsettledText(write: UnsettledWrite, what: string): string {
  if (write.phase !== 'unknown') return `${what}の結果を確かめています`
  if (write.kind === 'card-create') return `${what}の結果が分かりません。カードが出ているか確かめてください`
  if (write.refused) return `${what}を確かめられませんでした。下の記録で${write.kind === 'grant' ? '入った' : '使われた'}か見てください`
  return write.kind === 'legacy-use' ? `${what}の結果が分かりません。同じ特典と理由で決めると確かめます` : `${what}の結果が分かりません`
}

/**
 * 結果が分かっていない書き込みの帯。操作（［確かめる］・［…を確かめた］）は canAct の人だけに出す（閲覧のみは文だけ）。
 * ［…を確かめた］は、不明になった後に始めた読み取りが成功している時だけ出す（readOkTick）。
 */
export function UnsettledNotice({ write, what, canAct, readOkTick, busy, onRetry, onRead, onDismiss }: {
  write: UnsettledWrite
  what: string
  canAct: boolean
  readOkTick: number | null
  busy?: boolean
  /** 同じ組・同じ鍵で送る（再送できる種類だけ）。 */
  onRetry?: () => void
  /** 一覧・記録を読む（再送できない種類）。 */
  onRead?: () => void
  onDismiss: () => void
}) {
  const unknown = write.phase === 'unknown'
  const canDismiss = canAct && dismissible(write, readOkTick)
  const retry = canAct && unknown && retryable(write.kind) && onRetry
  const read = canAct && unknown && !retryable(write.kind) && !canDismiss && onRead
  const actions = <>
    {retry ? <Button variant="secondary" size="compact" busy={busy} onClick={onRetry}>確かめる</Button> : null}
    {read ? <Button variant="secondary" size="compact" onClick={onRead}>確かめる</Button> : null}
    {canDismiss ? <Button variant="secondary" size="compact" onClick={onDismiss}>{write.kind === 'card-create' ? '一覧を確かめた' : '記録を確かめた'}</Button> : null}
  </>
  return <Notice tone="warn" statusWord={false} message={unsettledText(write, what)} action={retry || read || canDismiss ? actions : undefined} />
}
