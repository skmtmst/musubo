'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { RotateCcw } from 'lucide-react'
import { isApiErrorInstance } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Notice from '@/components/shared/notice'
import { notifyToast } from '@/components/shared/toast'
import { api } from '@/lib/api'
import { withRequestTimeout } from '@/lib/request-timeout'
import { clearReferralMark, getReferralMark, markReferralUnknown, setReferralCheck, startReferralSend, useReferralMarks, watchReferralMark, type ReferralKind, type ReferralMark } from './referral-marks'

/*
 * 1人の紹介を止める・アーカイブする・再開する窓に共通の決まり。
 * 返事が無い時は、その後に始めた一覧の読み取りで今の状態が分かるまで、もう一度押せない。
 */

export type ReferralTarget = { id: string; name: string }

type ReferralChange = {
  kind: ReferralKind
  /** その人が所属する店。分からなければ、確かめる窓の店の一覧を読む。 */
  listAccountId?: string | null
  send: () => Promise<{ success: boolean; error?: string }>
}

type Scope = { targetId: string; accountId: string | null | undefined; stale: boolean }
type View = { scope: Scope | null; busy: boolean; error: string }
const IDLE: View = { scope: null, busy: false, error: '' }

const WORDS: Record<ReferralKind, { asked: string; refused: string; done?: string; foundDone: (name: string) => string; notDone: string }> = {
  pause: {
    asked: '紹介を止められたか',
    refused: '紹介を止められませんでした。もう一度お試しください。',
    foundDone: (name) => `「${name}」の紹介は止まっています。`,
    notDone: '紹介を止められたか確認できなかったため、一覧を読み直しました。今は計測中です。もう一度押すと止めます。',
  },
  archive: {
    asked: 'アーカイブできたか',
    refused: 'アーカイブできませんでした。もう一度お試しください。',
    foundDone: (name) => `「${name}」はアーカイブされています。`,
    notDone: 'アーカイブできたか確認できなかったため、今の状態を読み直しました。まだアーカイブされていません。もう一度押すとアーカイブします。',
  },
  resume: {
    asked: '再開できたか',
    refused: '紹介を再開できませんでした。状態を読み直してお試しください。',
    done: '紹介を再開しました',
    foundDone: (name) => `「${name}」の紹介は再開しています。`,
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

/**
 * 送った操作の返事で、印を片付ける。画面が先に待つのをやめても、返事が来るまでは「返事待ち」のまま残る。
 * 先に送った分が後から届くと、間に入ったほかの人の操作を上書きするため、その前に送り直させない。
 */
export function followReferralSend(mark: ReferralMark, send: Promise<{ success: boolean }>) {
  void send.then(
    (response) => clearReferralMark(mark, response.success ? { done: true, isActive: mark.kind === 'resume', reread: false } : null),
    (cause: unknown) => { if (isUnknownReferralOutcome(cause)) markReferralUnknown(mark); else clearReferralMark(mark) },
  )
}

const unknownElsewhere = (kind: ReferralKind, name: string) =>
  `「${name}」：${WORDS[kind].asked}確認できません。元のアカウントの一覧で確かめてください。`

/**
 * 一覧を読み、今の状態が分かった時だけ印を消す。経過も結果も印に書き、窓はそれを見て出す。
 * 同じ印を同時に2回読まない。見ている窓が無ければ、画面の知らせに出す。
 */
async function checkReferral(mark: ReferralMark, name: string, accountId: string | null | undefined) {
  if (mark.unknownAt === null || mark.check === 'checking' || getReferralMark(mark.id) !== mark) return
  setReferralCheck(mark, 'checking')
  let failed: 'unreadable' | 'missing' = 'unreadable'
  try {
    const listAccountId = mark.listAccountId ?? accountId
    const list = listAccountId ? await withRequestTimeout(api.affiliates.list(listAccountId)) : null
    if (list?.success) {
      const row = list.data.find((item) => item.id === mark.id)
      if (row) {
        const done = await withRequestTimeout(isReferralDone(mark.kind, row))
        const unseen = mark.watchers === 0
        clearReferralMark(mark, { done, isActive: row.isActive, reread: true })
        if (unseen) {
          notifyToast(`一覧を読み直しました。${done ? WORDS[mark.kind].foundDone(name) : `「${name}」は${row.isActive ? '計測中' : '停止中'}です。`}`)
        }
        return
      }
      failed = 'missing'
    }
  } catch { /* 読めない時は、確認できないままにする。 */ }
  setReferralCheck(mark, failed)
  if (mark.watchers === 0) notifyToast(unknownElsewhere(mark.kind, name), { tone: 'error' })
}

/** 印の今の様子を、窓に出す言葉にする。 */
function markNotice(mark: ReferralMark, live: boolean, kinds: readonly ReferralKind[]): string {
  const { asked, notDone } = WORDS[mark.kind]
  if (!live) {
    if (!mark.result?.reread) return ''
    if (!kinds.includes(mark.kind)) return `前の操作の結果を確かめるため、一覧を読み直しました。今は${mark.result.isActive ? '計測中' : '停止中'}です。`
    return mark.result.done ? '' : notDone
  }
  if (mark.unknownAt === null) return '前の操作の返事を待っています。返事が来るまで、もう一度は押せません。'
  if (mark.check === 'missing') return `${asked}確認できません。一覧にこの人が見つかりませんでした。`
  if (mark.check === 'unreadable') return `${asked}確認できません。一覧も読み直せませんでした。通信を確かめて、一覧を読み直してください。`
  return `${asked}確認できません。一覧を読み直しています。`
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
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const stale = Boolean(scope?.stale)
  const isCurrent = () => mounted.current && scope !== null && scopeRef.current === scope && !scope.stale
  const show = (next: Partial<View>) => setState({ ...IDLE, ...next, scope })

  useReferralMarks()
  const mark = target ? getReferralMark(target.id) : undefined
  /* 印が消えた後も、この窓が見ていた印の結果は出す。 */
  const seenRef = useRef<{ scope: Scope | null; mark: ReferralMark } | null>(null)
  if (mark) seenRef.current = { scope, mark }
  const seen = seenRef.current?.scope === scope ? seenRef.current?.mark : undefined
  const sentHere = useRef<{ scope: Scope; mark: ReferralMark } | null>(null)

  const latest = useRef({ target, accountId, onClose, onChanged })
  latest.current = { target, accountId, onClose, onChanged }
  useEffect(() => { if (stale) latest.current.onClose() }, [stale])
  useEffect(() => (mark && !stale ? watchReferralMark(mark) : undefined), [mark, scope, stale])

  /* 返事が無かった直後も、閉じた窓をもう一度開く時も、ここで確かめ始める。 */
  const unknownMark = mark && mark.unknownAt !== null && !stale ? mark : undefined
  const check = () => { if (unknownMark && latest.current.target) void checkReferral(unknownMark, latest.current.target.name, latest.current.accountId) }
  const checkRef = useRef(check)
  checkRef.current = check
  useEffect(() => { if (unknownMark) checkRef.current() }, [unknownMark, scope])

  /* 見ていた印の結果が分かった時。この窓が送って返事を受けた分は run が片付ける。 */
  const result = seen && !mark && !stale ? seen.result : null
  const settle = () => {
    if (!seen || !result || !target) return
    if (!result.reread && sentHere.current?.mark === seen && sentHere.current.scope === scope) return
    const own = kinds.includes(seen.kind)
    if (own && !result.done) return
    onChanged()
    if (!own) return
    onClose()
    notifyToast(`${result.reread ? '一覧を読み直しました。' : ''}${WORDS[seen.kind].foundDone(target.name)}`)
  }
  const settleRef = useRef(settle)
  settleRef.current = settle
  useEffect(() => { if (result) settleRef.current() }, [result])

  const run = async (change: ReferralChange) => {
    if (!target || !scope || readonly || !isCurrent() || view.busy || getReferralMark(target.id)) return
    const { id, name } = target
    const words = WORDS[change.kind]
    const sent = startReferralSend(id, change.kind, change.listAccountId)
    sentHere.current = { scope, mark: sent }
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
        } else if (sent.watchers === 0) notifyToast(unknownElsewhere(change.kind, name), { tone: 'error' })
        return
      }
      refusal = words.refused
    }
    if (refusal !== null) {
      clearReferralMark(sent)
      if (isCurrent()) show({ error: refusal })
      else notifyToast(`「${name}」：${refusal}`, { tone: 'error' })
      return
    }
    const seenElsewhere = !isCurrent() && sent.watchers > 0
    clearReferralMark(sent, { done: true, isActive: change.kind === 'resume', reread: false })
    if (isCurrent()) {
      onChanged()
      onClose()
    }
    if (words.done && !seenElsewhere) notifyToast(words.done)
  }

  const notice = seen && !view.busy && !view.error ? markNotice(seen, Boolean(mark), kinds) : ''
  const reading = unknownMark?.check !== 'unreadable' && unknownMark?.check !== 'missing'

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
        action={unknownMark ? (
          <Button type="button" onClick={check} disabled={reading} busy={reading} busyLabel="読み直しています">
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
