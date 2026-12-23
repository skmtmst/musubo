'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { RotateCcw } from 'lucide-react'
import { isApiErrorInstance } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Notice from '@/components/shared/notice'
import { notifyToast } from '@/components/shared/toast'
import { api } from '@/lib/api'

/*
 * 1人の紹介を止める・アーカイブする・再開する窓に共通の決まり。
 * 返事が無い時は、送った後に始めた一覧の読み取りで今の状態が分かるまで、もう一度押せない。
 */

export type ReferralTarget = { id: string; name: string }

export type ReferralChange = {
  /** 「再開できたか」など。確認できない時の文の頭に使う。 */
  asked: string
  /** 確かめる一覧の店。 */
  accountId: string | null | undefined
  send: () => Promise<{ success: boolean; error?: string }>
  /** 一覧で分かった今の状態から、済んでいるかを答える。 */
  isDone: (current: { isActive: boolean }) => boolean | Promise<boolean>
  refusedText: string
  doneText?: string
  foundDoneText: string
  notDoneText: string
}

type Scope = { targetId: string; accountId: string | null | undefined; stale: boolean }
type View = { scope: Scope | null; busy: boolean; error: string; notice: string; unknown: 'checking' | 'unreadable' | null }
const IDLE: View = { scope: null, busy: false, error: '', notice: '', unknown: null }

/** 通信の途切れ・時間切れ・サーバーの不調は、変わったかどうかを言い切れない。 */
export function isUnknownReferralOutcome(cause: unknown): boolean {
  return !isApiErrorInstance(cause) || cause.status >= 500 || cause.status === 408 || cause.status <= 0
}

/** 窓を開いた時の人と店。店が替わったら、元の店へ戻っても古いままにする。 */
function useOpenedScope(target: ReferralTarget | null, accountId: string | null | undefined) {
  const ref = useRef<Scope | null>(null)
  if (!target) {
    if (ref.current) ref.current.stale = true
    ref.current = null
  } else if (!ref.current || ref.current.targetId !== target.id) {
    if (ref.current) ref.current.stale = true
    ref.current = { targetId: target.id, accountId, stale: false }
  } else if (ref.current.accountId !== accountId) ref.current.stale = true
  return ref
}

/** 窓の中身が長くて下まで送っていても、出た時に見える所へ寄せる。 */
function OutcomeNotice({ message, action }: { message: string; action?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.scrollIntoView?.({ block: 'nearest' }) }, [])
  return <div ref={ref}><Notice tone="warn" role="alert" message={message} action={action} /></div>
}

export function useReferralChange({ target, accountId, onClose, onChanged }: {
  target: ReferralTarget | null
  accountId: string | null | undefined
  onClose: () => void
  onChanged: () => void
}) {
  const scopeRef = useOpenedScope(target, accountId)
  const scope = scopeRef.current
  const [state, setState] = useState<View>(IDLE)
  const view = state.scope === scope ? state : IDLE
  const lastChange = useRef<ReferralChange | null>(null)
  const inFlight = useRef<Scope | null>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const stale = Boolean(scope?.stale)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => { if (stale) closeRef.current() }, [stale])

  const isCurrent = () => mounted.current && scope !== null && scopeRef.current === scope && !scope.stale
  const show = (next: Partial<View>) => setState({ ...IDLE, ...next, scope })

  const confirmByList = async (change: ReferralChange, name: string) => {
    show({ unknown: 'checking', notice: `${change.asked}確認できません。一覧を読み直しています。` })
    let result: 'done' | 'not-done' | 'missing' | 'unreadable' = 'unreadable'
    try {
      const list = change.accountId ? await api.affiliates.list(change.accountId) : null
      const row = list?.success ? list.data.find((item) => item.id === scope?.targetId) : undefined
      if (list?.success) result = !row ? 'missing' : await change.isDone(row) ? 'done' : 'not-done'
    } catch { /* 読めない時は、確認できないままにする。 */ }
    if (!isCurrent()) {
      notifyToast(`「${name}」：${change.asked}確認できません。元のアカウントの一覧で確かめてください。`, { tone: 'error' })
      return
    }
    if (result === 'done') {
      onChanged()
      onClose()
      notifyToast(change.foundDoneText)
    } else if (result === 'not-done') show({ notice: change.notDoneText })
    else show({
      unknown: 'unreadable',
      notice: result === 'missing'
        ? `${change.asked}確認できません。一覧にこの人が見つかりませんでした。`
        : `${change.asked}確認できません。一覧も読み直せませんでした。通信を確かめて、一覧を読み直してください。`,
    })
  }

  const run = async (change: ReferralChange) => {
    if (!target || !isCurrent() || view.busy || view.unknown || inFlight.current === scope) return
    const name = target.name
    inFlight.current = scope
    lastChange.current = change
    show({ busy: true })
    try {
      let refusal: string | null = null
      try {
        const response = await change.send()
        if (!response.success) refusal = response.error || change.refusedText
      } catch (cause) {
        if (isUnknownReferralOutcome(cause)) {
          if (isCurrent()) onChanged()
          await confirmByList(change, name)
          return
        }
        refusal = change.refusedText
      }
      if (refusal !== null) {
        if (isCurrent()) show({ error: refusal })
        else notifyToast(`「${name}」：${refusal}`, { tone: 'error' })
        return
      }
      if (isCurrent()) {
        onChanged()
        onClose()
      }
      if (change.doneText) notifyToast(change.doneText)
    } finally {
      if (inFlight.current === scope) inFlight.current = null
    }
  }

  const recheck = () => {
    if (!target || !lastChange.current || !isCurrent() || view.unknown !== 'unreadable') return
    void confirmByList(lastChange.current, target.name)
  }

  return {
    scope,
    isCurrent,
    busy: view.busy,
    error: view.error,
    locked: view.unknown !== null,
    run,
    /** 結果が分からない時の知らせ。失敗の欄には出さない。 */
    outcomeNotice: view.notice ? (
      <OutcomeNotice
        message={view.notice}
        action={view.unknown ? (
          <Button type="button" onClick={recheck} disabled={view.unknown === 'checking'} busy={view.unknown === 'checking'} busyLabel="読み直しています">
            <RotateCcw size={16} aria-hidden="true" /> 一覧を読み直す
          </Button>
        ) : undefined}
      />
    ) : null,
  }
}

export const REFERRAL_LOCKED_REASON = '一覧を読み直して、今の状態が分かると押せます'

/** 止めた人の紹介を再開する確認の窓。 */
export function AffiliateResumeDialog({ target, accountId, onClose, onChanged }: {
  target: ReferralTarget | null
  accountId: string | null | undefined
  onClose: () => void
  onChanged: () => void
}) {
  const change = useReferralChange({ target, accountId, onClose, onChanged })
  const resume = () => {
    if (!target) return
    void change.run({
      asked: '再開できたか',
      accountId,
      send: async () => ({ success: (await api.affiliates.update(target.id, { isActive: true })).success }),
      isDone: (current) => current.isActive,
      refusedText: '紹介を再開できませんでした。状態を読み直してお試しください。',
      doneText: '紹介を再開しました',
      foundDoneText: `一覧を読み直しました。「${target.name}」の紹介は再開しています。`,
      notDoneText: '再開できたか確認できなかったため、一覧を読み直しました。今は停止中です。もう一度押すと再開します。',
    })
  }
  return (
    <ConfirmDialog
      open={target !== null}
      title={`「${target?.name ?? ''}」の紹介を再開しますか？`}
      description="紹介リンクからの成果を再び数えます。"
      confirmLabel="紹介を再開する"
      busy={change.busy}
      error={change.error}
      confirmDisabled={change.locked}
      confirmDisabledReason={change.locked ? REFERRAL_LOCKED_REASON : undefined}
      onConfirm={resume}
      onCancel={onClose}
    >
      {change.outcomeNotice}
    </ConfirmDialog>
  )
}
