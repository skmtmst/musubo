'use client'

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { api, type ConversionApprovalItem } from '@/lib/api'
import Button from '@/components/shared/button'
import { notifyToast } from '@/components/shared/toast'
import { describeApiFailure, isApiErrorInstance, japaneseDetailOf } from '@/components/shared/api-error-message'
import { isUncertainFailure } from './uncertain-failure'

/**
 * 判断は保存済みで、後の処理（報酬の記録・マイル・案件の動作）だけが残った成果の控え。店ごとに持つ。
 * 同じ判断を送り直すと残った分だけが走るので、結果が分からない時もそのまま押し直せる。
 */
export type FollowupLeft = {
  id: string
  label: string
  action: 'approved' | 'rejected'
  /** サーバーが返した、残っている処理と次にすること。 */
  message: string
  affiliateId?: string
  /**
   * 残りが知らせだけと返された時の、その承認の版。あればやり直しは知らせだけを送り、マイル・タグ・シナリオは動かさない。
   * 送ってよいかはサーバーが今の記録で決め、版が変わっていれば断られる。
   */
  noticeVersion?: string
}

const EMPTY: readonly FollowupLeft[] = []
const held = new Map<string, readonly FollowupLeft[]>()
const listeners = new Set<() => void>()
const keyOf = (accountId: string | null) => accountId ?? ''

function write(accountId: string | null, next: readonly FollowupLeft[]) {
  if (next.length > 0) held.set(keyOf(accountId), next)
  else held.delete(keyOf(accountId))
  for (const listener of listeners) listener()
}
const read = (accountId: string | null) => held.get(keyOf(accountId)) ?? EMPTY

export function rememberFollowupLeft(accountId: string | null, items: readonly FollowupLeft[]) {
  const added = new Set(items.map((item) => item.id))
  write(accountId, [...read(accountId).filter((item) => !added.has(item.id)), ...items])
}

export function forgetFollowupLeft(accountId: string | null, ids: readonly string[]) {
  const next = read(accountId).filter((item) => !ids.includes(item.id))
  if (next.length !== read(accountId).length) write(accountId, next)
}

export function useFollowupLeft(accountId: string | null): readonly FollowupLeft[] {
  return useSyncExternalStore(
    useCallback((listener) => { listeners.add(listener); return () => { listeners.delete(listener) } }, []),
    () => read(accountId),
    () => EMPTY,
  )
}

/** 試験用。画面からは呼ばない。 */
export function resetFollowupLeft() {
  held.clear()
  for (const listener of listeners) listener()
}

/** 送る相手か設定が無い時の文が読めなかった時の案内（サーバーの文と同じ）。 */
const NOTICE_NONE_FALLBACK = '知らせを送る相手か設定が無いため、LINEの知らせは送っていません。'

/** 判断は保存済みで後の処理だけが残った、という返事か。そうならサーバーの案内を返す。 */
export function followupLeftOf(cause: unknown): string | null {
  if (!isApiErrorInstance(cause)) return null
  if (cause.code !== 'approval_followup_incomplete' && cause.code !== 'offer_actions_incomplete' && cause.code !== 'approval_notice_incomplete') return null
  return cause.message
}

/** 残りが知らせだけ、という返事なら、その承認の版を返す。 */
export function noticeVersionOf(cause: unknown): string | undefined {
  if (!isApiErrorInstance(cause) || cause.code !== 'approval_notice_incomplete') return undefined
  const approvedAt = (cause.data as { approvedAt?: unknown } | null | undefined)?.approvedAt
  return typeof approvedAt === 'string' && approvedAt ? approvedAt : undefined
}

/**
 * 一覧の値から、後の処理が残っていると分かる成果か。
 * 承認すると 0 円でも報酬の記録が付くので、記録も確定も無い承認済みは抜けている。却下した成果に取り消していない確定が残るのも抜け。
 */
export function hasFollowupLeft(item: ConversionApprovalItem): boolean {
  if (item.approvalStatus === 'approved') {
    return Boolean(item.offerActionsIncomplete) || item.rewardEntryStatus === 'reversed' || (item.rewardAmount == null && !item.rewardEntryStatus)
  }
  return item.approvalStatus === 'rejected' && Boolean(item.rewardEntryStatus) && item.rewardEntryStatus !== 'reversed'
}

type FollowupLeftNoteProps = {
  items: readonly FollowupLeft[]
  accountId: string | null
  disabled?: boolean
  onSettled: () => void
}

/** 店ごとに作り直す。前の店のやり直しの「処理中」と知らせを、今の店に持ち込まない。 */
export function FollowupLeftNote(props: FollowupLeftNoteProps) {
  return <ShopFollowupLeftNote key={keyOf(props.accountId)} {...props} />
}

function ShopFollowupLeftNote({ items, accountId, disabled, onSettled }: FollowupLeftNoteProps) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const lock = useRef(false)
  /* この店の知らせが画面に出ている間だけ true。店を替えるか画面を離れたら、残りは送らず控えに残す。 */
  const shown = useRef(true)
  useEffect(() => {
    shown.current = true
    return () => { shown.current = false }
  }, [])
  const redo = async () => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setProblem('')
    try {
      for (const item of items) {
        if (!shown.current) break
        try {
          /* 期待する状態も同じ判断にする。判断は書き換わらず、残った処理だけが走る。 */
          const res = item.noticeVersion ? await api.conversionApprovals.resendNotice(item.id, item.noticeVersion)
            : item.action === 'approved' ? await api.conversionApprovals.approve(item.id, item.action)
            : await api.conversionApprovals.reject(item.id, item.action)
          if (!res.success) throw new Error(res.error)
          if (res.data?.notice) notifyToast(res.data.notice, { tone: 'error' })
          forgetFollowupLeft(accountId, [item.id])
        } catch (cause) {
          const message = followupLeftOf(cause)
          if (message) {
            rememberFollowupLeft(accountId, [{ ...item, message, noticeVersion: noticeVersionOf(cause) }])
          } else if (isApiErrorInstance(cause) && cause.code === 'approval_notice_none') {
            /* 送る相手か設定が無く、送っていない。やり直しても同じなので控えから外し、理由を出す。 */
            forgetFollowupLeft(accountId, [item.id])
            notifyToast(`${item.label} の成果：${japaneseDetailOf(cause) || NOTICE_NONE_FALLBACK}`, { tone: 'error' })
          } else if (isApiErrorInstance(cause) && cause.code === 'approval_conflict') {
            forgetFollowupLeft(accountId, [item.id])
            setProblem(`${item.label} の成果は、ほかの人が判断を変えたので、やり直しを止めました。`)
            /* 最後の1件なら知らせの欄ごと消えるので、止めた理由は通知でも出す。 */
            notifyToast(`${item.label} の成果は、状態が変わったので、やり直しを止めました。一覧を読み直しました。`, { tone: 'error' })
          } else if (isUncertainFailure(cause)) {
            setProblem('やり直せたか確認できません。もう一度押しても、二重にはなりません。')
            break
          } else {
            setProblem(describeApiFailure(cause, '残りの処理'))
            break
          }
        }
      }
    } finally {
      lock.current = false
      if (shown.current) {
        setBusy(false)
        onSettled()
      }
    }
  }
  const groups = new Map<string, string[]>()
  for (const item of items) groups.set(item.message, [...(groups.get(item.message) ?? []), item.label])
  return (
    <>
      {[...groups].map(([message, labels]) => (
        <span key={message} className="block">
          {`${labels.slice(0, 5).join('、')}${labels.length > 5 ? ` ほか ${labels.length - 5} 件` : ''} の成果：${message}`}
        </span>
      ))}
      {problem ? <span className="block">{problem}</span> : null}
      <span className="inline-flex gap-4">
        <Button type="button" variant="text" size="inline" disabled={disabled} busy={busy} busyLabel="やり直しています…" onClick={() => { void redo() }}>残りの処理をやり直す</Button>
        <Button type="button" variant="text" size="inline" disabled={busy} onClick={() => forgetFollowupLeft(accountId, items.map((item) => item.id))}>閉じる</Button>
      </span>
    </>
  )
}
