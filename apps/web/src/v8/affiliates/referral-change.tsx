'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { RotateCcw } from 'lucide-react'
import { isApiErrorInstance } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Notice from '@/components/shared/notice'
import { notifyToast } from '@/components/shared/toast'
import { api } from '@/lib/api'
import { clearReferralMark, getReferralMark, markReferralUnknown, startReferralSend, useReferralMarks, type ReferralKind, type ReferralMark } from './referral-marks'

/*
 * 1人の紹介を止める・アーカイブする・再開する窓に共通の決まり。
 * 返事が無い時は、その後に始めた一覧の読み取りで今の状態が分かるまで、もう一度押せない。
 */

export type ReferralTarget = { id: string; name: string }

type ReferralChange = {
  kind: ReferralKind
  /** 確かめる一覧の店。渡さなければ、窓を開いた店。 */
  listAccountId?: string | null
  send: () => Promise<{ success: boolean; error?: string }>
}

type Scope = { targetId: string; accountId: string | null | undefined; stale: boolean }
type View = { scope: Scope | null; busy: boolean; error: string; notice: string; unknown: 'checking' | 'unreadable' | null }
const IDLE: View = { scope: null, busy: false, error: '', notice: '', unknown: null }

const WORDS: Record<ReferralKind, { asked: string; refused: string; done?: string; foundDone: (name: string) => string; notDone: string }> = {
  pause: {
    asked: '紹介を止められたか',
    refused: '紹介を止められませんでした。もう一度お試しください。',
    foundDone: (name) => `一覧を読み直しました。「${name}」の紹介は止まっています。`,
    notDone: '紹介を止められたか確認できなかったため、一覧を読み直しました。今は計測中です。もう一度押すと止めます。',
  },
  archive: {
    asked: 'アーカイブできたか',
    refused: 'アーカイブできませんでした。もう一度お試しください。',
    foundDone: (name) => `一覧を読み直しました。「${name}」はアーカイブされています。`,
    notDone: 'アーカイブできたか確認できなかったため、今の状態を読み直しました。まだアーカイブされていません。もう一度押すとアーカイブします。',
  },
  resume: {
    asked: '再開できたか',
    refused: '紹介を再開できませんでした。状態を読み直してお試しください。',
    done: '紹介を再開しました',
    foundDone: (name) => `一覧を読み直しました。「${name}」の紹介は再開しています。`,
    notDone: '再開できたか確認できなかったため、一覧を読み直しました。今は停止中です。もう一度押すと再開します。',
  },
}

/** 一覧の今の状態から、送った操作が済んでいるかを答える。止まっているだけでは、アーカイブ済みと言わない。 */
async function isReferralDone(kind: ReferralKind, current: { id: string; isActive: boolean }): Promise<boolean> {
  if (kind === 'resume') return current.isActive
  if (current.isActive || kind === 'pause') return !current.isActive
  const impact = await api.affiliates.archiveImpact(current.id)
  if (!impact.success) throw new Error(impact.error)
  return impact.data.lifecycle === 'archived'
}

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

export function useReferralChange({ target, accountId, kinds, readonly = false, onClose, onChanged }: {
  target: ReferralTarget | null
  accountId: string | null | undefined
  /** この窓が行う操作。ほかの操作の結果を確かめた時は、窓を閉じずに今の状態だけを出す。 */
  kinds: readonly ReferralKind[]
  readonly?: boolean
  onClose: () => void
  onChanged: () => void
}) {
  const scopeRef = useOpenedScope(target, accountId)
  const scope = scopeRef.current
  const [state, setState] = useState<View>(IDLE)
  const view = state.scope === scope ? state : IDLE
  const checking = useRef<ReferralMark | null>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  useReferralMarks()
  const mark = target ? getReferralMark(accountId, target.id) : undefined

  const stale = Boolean(scope?.stale)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => { if (stale) closeRef.current() }, [stale])
  useEffect(() => {
    if (!mark) return
    mark.held = true
    return () => { mark.held = false }
  }, [mark, scope])

  const isCurrent = () => mounted.current && scope !== null && scopeRef.current === scope && !scope.stale
  const show = (next: Partial<View>) => setState({ ...IDLE, ...next, scope })

  /** 一覧を読み、今の状態が分かった時だけ印を消す。 */
  const confirmByList = async (unknown: ReferralMark, { id, name }: ReferralTarget) => {
    if (checking.current === unknown) return
    checking.current = unknown
    const words = WORDS[unknown.kind]
    show({ unknown: 'checking', notice: `${words.asked}確認できません。一覧を読み直しています。` })
    let row: { id: string; isActive: boolean } | undefined
    let done: boolean | null = null
    let missing = false
    try {
      const listAccountId = unknown.listAccountId ?? accountId
      const list = listAccountId ? await api.affiliates.list(listAccountId) : null
      if (list?.success) {
        row = list.data.find((item) => item.id === id)
        missing = !row
        if (row) done = await isReferralDone(unknown.kind, row)
      }
    } catch { /* 読めない時は、確認できないままにする。 */ }
    checking.current = null
    if (done !== null) clearReferralMark(unknown)
    if (!isCurrent()) {
      if (done) notifyToast(words.foundDone(name))
      else notifyToast(`「${name}」：${words.asked}確認できません。元のアカウントの一覧で確かめてください。`, { tone: 'error' })
      return
    }
    if (done === null) {
      show({
        unknown: 'unreadable',
        notice: missing
          ? `${words.asked}確認できません。一覧にこの人が見つかりませんでした。`
          : `${words.asked}確認できません。一覧も読み直せませんでした。通信を確かめて、一覧を読み直してください。`,
      })
    } else if (!kinds.includes(unknown.kind)) {
      onChanged()
      show({ notice: `前の操作の結果を確かめるため、一覧を読み直しました。今は${row?.isActive ? '計測中' : '停止中'}です。` })
    } else if (done) {
      onChanged()
      onClose()
      notifyToast(words.foundDone(name))
    } else show({ notice: words.notDone })
  }
  const confirmRef = useRef(confirmByList)
  confirmRef.current = confirmByList

  /* 返事が無かった直後も、閉じた窓をもう一度開く時も、ここで確かめ始める。 */
  const unknownMark = mark && mark.unknownAt !== null && !stale ? mark : undefined
  const shouldCheck = Boolean(unknownMark) && view.unknown === null
  useEffect(() => {
    if (shouldCheck && unknownMark && target) void confirmRef.current(unknownMark, target)
  }, [shouldCheck, unknownMark, target])

  const run = async (change: ReferralChange) => {
    if (!target || !scope || readonly || !isCurrent() || view.busy || getReferralMark(accountId, target.id)) return
    const { id, name } = target
    const words = WORDS[change.kind]
    const sent = startReferralSend(accountId, id, change.kind, change.listAccountId)
    show({ busy: true })
    let refusal: string | null = null
    try {
      const response = await change.send()
      if (!response.success) refusal = response.error || words.refused
    } catch (cause) {
      if (isUnknownReferralOutcome(cause)) {
        markReferralUnknown(sent)
        if (isCurrent()) {
          show({})
          onChanged()
        } else notifyToast(`「${name}」：${words.asked}確認できません。元のアカウントの一覧で確かめてください。`, { tone: 'error' })
        return
      }
      refusal = words.refused
    }
    clearReferralMark(sent)
    if (refusal !== null) {
      if (isCurrent()) show({ error: refusal })
      else notifyToast(`「${name}」：${refusal}`, { tone: 'error' })
      return
    }
    if (isCurrent()) {
      onChanged()
      onClose()
    }
    if (words.done) notifyToast(words.done)
  }

  const waiting = Boolean(mark) && !view.busy && view.unknown === null
  const notice = waiting && !view.notice ? '前の操作の返事を待っています。返事が来るまで、もう一度は押せません。' : view.notice

  return {
    scope,
    isCurrent,
    busy: view.busy,
    error: view.error,
    locked: Boolean(mark) && !view.busy,
    run,
    /** 結果が分からない時の知らせ。失敗の欄には出さない。 */
    outcomeNotice: notice ? (
      <OutcomeNotice
        message={notice}
        action={view.unknown ? (
          <Button type="button" onClick={() => { if (unknownMark && target) void confirmByList(unknownMark, target) }} disabled={view.unknown === 'checking'} busy={view.unknown === 'checking'} busyLabel="読み直しています">
            <RotateCcw size={16} aria-hidden="true" /> 一覧を読み直す
          </Button>
        ) : undefined}
      />
    ) : null,
  }
}

const RESUME_KINDS = ['resume'] as const

export const REFERRAL_LOCKED_REASON = '一覧を読み直して、今の状態が分かると押せます'

/** 止めた人の紹介を再開する確認の窓。 */
export function AffiliateResumeDialog({ target, accountId, readonly, onClose, onChanged }: {
  target: ReferralTarget | null
  accountId: string | null | undefined
  readonly: boolean
  onClose: () => void
  onChanged: () => void
}) {
  const change = useReferralChange({ target, accountId, kinds: RESUME_KINDS, readonly, onClose, onChanged })
  const resume = () => {
    if (!target) return
    void change.run({
      kind: 'resume',
      send: async () => ({ success: (await api.affiliates.update(target.id, { isActive: true })).success }),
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
