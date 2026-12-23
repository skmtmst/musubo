'use client'

import { stepUpArgs, StepUpCancelled, useBroadcastStepUp } from '@/components/broadcasts/step-up-operation'
import { staffIdentityGeneration } from '@/lib/staff-identity-state'
import { useInsertTokenNames } from '@/lib/use-insert-token-names'

import { notifyToast } from '@/components/shared/toast'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { useEffect, useRef, useState } from 'react'
import { ListOrdered, Users } from 'lucide-react'
import type { Tag } from '@line-crm/shared'
import { api, type BroadcastApprovalCandidate } from '@/lib/api'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import SendConfirmDialog, { shortWhen } from '@/components/shared/send-confirm-dialog'
import { SingleOperatorFields } from '@/components/broadcasts/broadcast-approval'
import { EntityKindField } from '@/components/shared/entity-picker-sources'
import DateTimeField from '@/components/shared/date-time-field'
import { formatNumber } from '@/lib/format'
import { datetimeLocalJstToUtcIso } from '@/lib/jst-datetime'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import styles from './quick-send.module.css'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { type InsertTextFieldHandle } from '@/components/shared/insert-text-field'
import { MessageBody } from '@/components/shared/message-insert-row'
import InterpolationInput from '@/components/shared/interpolation-input'
import { Field } from '@/components/shared/form-controls'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import { usePermissionLockTip } from '@/components/shared/permission-lock-tip'
import { canUseQuickSendNow, captureQuickSendAccess, useQuickSendAccess, type QuickSendOperation } from './quick-send-access'

/*
 * ★V8 一斉配信 かんたんに送る（板 ・小窓 640）。
 *
 * 今の部品（app/broadcasts/quick-send-dialog.tsx。一覧から開く口が無かった）の動きを写して一から書いた。
 * 本文・相手・いつ・人数の見込み・承認の順。1,000人以上に送るときは承認する人を選んで頼む。
 * 口は今と同じ（tags.list・approval.candidates・preflight・create・send・approval.request）。
 * 入口：一斉配信一覧の「配信を作る ▾」の「かんたんに送る」（分け方）。
 */

/** 承認を頼む境目（絵の文どおり）。 */
/** 「名前」を押して入る文字。送るときに友だちの名前へ置き換わる形（{{name}}）。 */
export const QUICK_SEND_NAME_TOKEN = '{{name}}'
export const APPROVAL_THRESHOLD = 1000
export const TEXT_LIMIT = 5000
const ROLE_LABELS: Record<string, string> = { owner: 'オーナー', admin: '管理者', staff: 'スタッフ' }

type Estimate = { count: number; blocked: number; remaining: number | null }

/** 見込みの1文。今月の残りが読めたときだけ足す。 */
export function estimateText(estimate: Estimate): string {
  const base = `${formatNumber(estimate.count)} 人に届く見込み（ブロック中 ${formatNumber(estimate.blocked)} 人を除く）`
  return estimate.remaining === null ? base : `${base}・今月あと ${formatNumber(estimate.remaining)} 通 送れます`
}

/** 元の札の形を保ち、拒否理由だけを共通の吹き出しへつなぐ。 */
function QuickSendChoice({ lockedReason, ...props }: React.ComponentProps<'button'> & { lockedReason?: string }) {
  const lock = usePermissionLockTip<HTMLButtonElement>(lockedReason)
  return <><button {...props} ref={lock.ref} {...lock.handlers} />{lock.node}</>
}
class QuickSendPermissionChanged extends Error {
  constructor() { super('権限が変わったため、続きの処理を中止しました。配信の状態は一覧で確認してください。') }
}
class QuickSendContextChanged extends Error {}

export default function QuickSendV8({
  open,
  accountId,
  onClose,
  onSent,
}: {
  open: boolean
  accountId: string | null
  onClose: () => void
  /** 送った・予約した・承認を頼んだあと、一覧を読み直す。 */
  onSent: () => void
}) {
  const saveErrors = useSaveFormErrors()
  const stepUp = useBroadcastStepUp()
  useEffect(() => stepUp.cancel, [open, accountId, stepUp.cancel])
  const access = useQuickSendAccess()
  const context = useRef({ open, accountId, active: true })
  const tokenNames = useInsertTokenNames(open ? accountId : null)
  if (context.current.open !== open || context.current.accountId !== accountId) context.current = { open, accountId, active: true }
  const renderedContext = context.current
  useEffect(() => { const current = context.current; current.active = true; return () => { current.active = false } }, [open, accountId])
  const [text, setText] = useState('')
  const [target, setTarget] = useState<'unselected' | 'all' | 'tag'>('unselected')
  const [tags, setTags] = useState<Tag[]>([])
  const [tagId, setTagId] = useState('')
  const [when, setWhen] = useState<'unselected' | 'now' | 'scheduled'>('unselected')
  const [scheduledValue, setScheduledValue] = useState('')
  const [estimate, setEstimate] = useState<Estimate | null>(null)
  const [estimating, setEstimating] = useState(false)
  const [estimateFailed, setEstimateFailed] = useState(false)
  const [estimateRetry, setEstimateRetry] = useState(0)
  const [candidates, setCandidates] = useState<BroadcastApprovalCandidate[]>([])
  const [approverId, setApproverId] = useState('')
  const [approvalConfig, setApprovalConfig] = useState<{threshold: number; singleOperator: boolean} | null>(null)
  const [configLoadFailed, setConfigLoadFailed] = useState(false)
  const [configRetry, setConfigRetry] = useState(0)
  const [countInput, setCountInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const estimateTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const createKeyRef = useRef<{ fingerprint: string; key: string } | null>(null)
  const pendingRef = useRef<{ id: string; scheduledAt: string | null; needsApproval: boolean } | null>(null)
  const sendingRef = useRef<object | null>(null)
  const [pending, setPending] = useState(false)
  /** 確認へ進もうとした（足りない所を赤くする）。 */
  const [attempted, setAttempted] = useState(false)
  /** 下書きを保存しようとした（本文が無ければ赤くする）。 */
  const [draftAttempted, setDraftAttempted] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  /** 窓を開き直すたびに確認の窓も作り直す。前の窓の送信待ちが新しい窓の連打防止に残らない。 */
  const [confirmGeneration, setConfirmGeneration] = useState(0)
  const [draftSaving, setDraftSaving] = useState(false)
  const draftKeyRef = useRef<{ fingerprint: string; key: string } | null>(null)
  const guard = useUnsavedGuard({ dirty: open && (text !== '' || scheduledValue !== ''), busy: busy || draftSaving, onDiscard: onClose })
  const textRef = useRef<InsertTextFieldHandle | HTMLTextAreaElement | null>(null)

  // 開いたら入力を空に戻し、タグと承認する人の候補を読む。
  useEffect(() => {
    let cancelled = false
    if (!open) return
    setApprovalConfig(null)
    setConfigLoadFailed(false)
    setCountInput('')
    setTags([])
    setCandidates([])
    createKeyRef.current = null
    pendingRef.current = null
    sendingRef.current = null
    setPending(false)
    setAttempted(false)
    setDraftAttempted(false)
    setConfirmOpen(false)
    setConfirmGeneration((n) => n + 1)
    setDraftSaving(false)
    draftKeyRef.current = null
    setText('')
    setTarget('unselected')
    setTagId('')
    setWhen('unselected')
    setScheduledValue('')
    setEstimate(null)
    setApproverId('')
    setBusy(false)
    setError(null)
    if (!accountId) return
    void api.tags.list({ accountId }).then((res) => {
      if (!cancelled && res.success) setTags(res.data)
    }).catch(() => undefined)
    void api.broadcasts.approval.candidates(accountId).then((res) => {
      if (!cancelled && res.success) setCandidates(res.data)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [open, accountId])

  useEffect(() => {
    let cancelled = false
    if (!open || !accountId) return
    setConfigLoadFailed(false)
    void api.broadcasts.approval.config(accountId)
      .then((res) => {
        if (cancelled) return
        if (res.success) {
          setApprovalConfig(res.data)
          setConfigLoadFailed(false)
        } else {
          setConfigLoadFailed(true)
        }
      })
      .catch(() => {
        if (!cancelled) setConfigLoadFailed(true)
      })
    return () => { cancelled = true }
  }, [open, accountId, configRetry])

  // 本文・相手が変わったら人数を見積もる（少し待ってから1回だけ）。
  useEffect(() => {
    let cancelled = false
    setEstimating(false)
    setEstimateFailed(false)
    if (!open || !accountId || !access.preflight) return
    setEstimate(null)
    setCountInput('')
    const current = context.current
    const permitted = captureQuickSendAccess()
    const available = () => !cancelled && current === context.current && current.active && permitted('preflight')
    if (estimateTimer.current) clearTimeout(estimateTimer.current)
    if (!text.trim() || target === 'unselected' || (target === 'tag' && !tagId)) {
      setEstimate(null)
      return
    }
    estimateTimer.current = setTimeout(() => {
      void (async () => {
        if (!available()) return
        setEstimating(true)
        try {
          const res = await api.broadcasts.preflight({
            targetType: target,
            targetTagId: target === 'tag' ? tagId || null : null,
            lineAccountId: accountId,
            messageContent: text,
            messageCount: 1,
          })
          if (available() && res.success) {
            setEstimate({ count: res.data.audienceCount, blocked: res.data.hiddenExcluded, remaining: res.data.quota?.remaining ?? null })
          } else if (available()) setEstimateFailed(true)
        } catch (saveFailure) {
          if (available() && !saveErrors.capture(saveFailure)) setEstimateFailed(true)
          // 人数を確認できるまで送信は止め、入力は保つ。
        } finally {
          if (available()) setEstimating(false)
        }
      })()
    }, 500);

    return () => {
      cancelled = true
      if (estimateTimer.current) clearTimeout(estimateTimer.current)
    }
  }, [open, accountId, text, target, tagId, saveErrors, access.identity, access.session, access.preflight, estimateRetry])

  const needsCountConfirmation = estimate !== null && approvalConfig !== null && estimate.count >= approvalConfig.threshold && approvalConfig.singleOperator
  const needsApproval = estimate !== null && approvalConfig !== null && estimate.count >= approvalConfig.threshold && !approvalConfig.singleOperator
  const countMatched = countInput.trim() !== '' && Number(countInput) === estimate?.count
  const scheduledAt = when === 'scheduled' && scheduledValue ? datetimeLocalJstToUtcIso(scheduledValue) : null
  const selectionKey = JSON.stringify([target, tagId, when, scheduledValue])
  const latestSelection = useRef(selectionKey)
  latestSelection.current = selectionKey
  const selectionReady = target !== 'unselected' && when !== 'unselected'
  const currentAttempt = pendingRef.current
  const operation: QuickSendOperation = currentAttempt?.needsApproval || (!currentAttempt && needsApproval) ? 'approval'
    : (currentAttempt ? currentAttempt.scheduledAt : when === 'scheduled') ? 'schedule' : 'send'
  const operationAllowed = selectionReady ? canUseQuickSendNow(operation) && (currentAttempt !== null || access.create) : access.create
  const operationReason = access.reason(operationAllowed ? undefined : operation === 'send' && access.session?.impersonation ? 'send' : !currentAttempt && !access.create ? 'create' : operation)
  const editReason = access.reason('create')
  const changeInput = <T,>(change: (value: T) => void) => (value: T) => { if (canUseQuickSendNow('create')) change(value) }
  const canSend = selectionReady && operationAllowed && text.trim().length > 0
    && text.length <= TEXT_LIMIT
    && (target === 'all' || (target === 'tag' && tagId !== ''))
    && (when === 'now' || (when === 'scheduled' && scheduledAt !== null))
    && (!needsApproval || approverId !== '')
    && approvalConfig !== null
    && estimate !== null
    && (!needsCountConfirmation || countMatched)
    && !busy
  /*
   * 入力が足りないときは［確認へ進む］を押せるままにし、押したら足りない物を知らせて欄を赤くする。
   * 人数の確認中・承認の設定の読み込み中など、入力では直せない理由のときだけ押せなくする。
   */
  const missingInputs = [
    !text.trim() ? '本文' : null,
    target === 'unselected' ? '送る相手' : null,
    target === 'tag' && !tagId ? '送る相手のタグ' : null,
    when === 'unselected' ? 'いつ送るか' : null,
    when === 'scheduled' && !scheduledAt ? '送る日時' : null,
    needsApproval && !approverId ? '承認する人' : null,
    needsCountConfirmation && !countMatched ? '確認した人数' : null,
  ].filter((item): item is string => item !== null)
  const showMissing = attempted && missingInputs.length > 0
  const textInvalid = (attempted || draftAttempted) && !text.trim()
  const missingNotice = showMissing ? `確認へ進めません。足りないもの：${missingInputs.join('・')}`
    : draftAttempted && !text.trim() ? '下書きを保存できません。本文を入れてください。' : null
  const sendDisabledReason = !text.trim() ? '送る本文を入力してください。'
    : text.length > TEXT_LIMIT ? `本文は${TEXT_LIMIT}文字以内で入力してください。`
      : target === 'unselected' ? '送る相手を選んでください。'
        : when === 'unselected' ? '送る時間を選んでください。'
      : target === 'tag' && !tagId ? '送る相手のタグを選んでください。'
        : when === 'scheduled' && !scheduledAt ? '送る日時を選んでください。'
          : needsApproval && !approverId ? '承認を頼む相手を選んでください。'
            : approvalConfig === null ? (error || configLoadFailed) ? '配信の承認設定を確認できません。もう一度読み込んでください。' : '配信の承認設定を確認しています。'
              : estimate === null ? estimateFailed ? '送る相手の人数を読み直してください。' : error ? '送る相手の人数を確認できません。本文や宛先を確認してください。' : '送る相手の人数を確認しています。'
                : needsCountConfirmation && !countMatched ? '確認した対象人数を入力してください。'
                  : busy ? '送っています。完了までお待ちください。' : undefined

  async function handleSend() {
    if (target === 'unselected' || when === 'unselected' || !canSend || latestSelection.current !== selectionKey || !accountId || sendingRef.current) return
    const current = renderedContext
    const token = {}
    const permitted = captureQuickSendAccess()
    const isCurrent = () => current === context.current && current.active && current.open
    if (!isCurrent()) return
    const requireAccess = (action: QuickSendOperation) => {
      if (!isCurrent()) throw new QuickSendContextChanged()
      if (!permitted(action)) throw new QuickSendPermissionChanged()
    }
    sendingRef.current = token
    setBusy(true)
    setError(null)
    try {
      requireAccess(operation)
      let attempt = pendingRef.current
      if (!attempt) requireAccess('create')
      if (attempt) {
        // 応答だけを失った場合は実物を読み、既に始まった送信・承認依頼を繰り返さない。
        const existing = await api.broadcasts.get(attempt.id)
        requireAccess(operation)
        if (!existing.success) throw new Error(existing.error ?? '配信の状態を確認できませんでした。時間をおいて、もう一度お試しください。')
        if (existing.data.status === 'sent' || existing.data.status === 'sending'
          || (attempt.needsApproval && existing.data.approvalStatus === 'pending')) {
          notifyToast(existing.data.approvalStatus === 'pending' ? '配信の承認を頼みました' : existing.data.status === 'sent' ? '配信を送りました' : '配信の送信を受け付けました')
          guard.disarm()
          onSent()
          onClose()
          return
        }
      }
      if (needsCountConfirmation) {
        requireAccess('preflight')
        const current = await api.broadcasts.preflight({
          targetType: target,
          targetTagId: target === 'tag' ? tagId : null,
          lineAccountId: accountId,
          messageContent: text,
          messageCount: 1,
        })
        requireAccess('preflight')
        if (!current.success) throw new Error(current.error || '現在の人数を確認できませんでした。時間をおいて、もう一度お試しください。')
        if (current.data.audienceCount !== Number(countInput)) {
          setEstimate({ count: current.data.audienceCount, blocked: current.data.hiddenExcluded, remaining: current.data.quota?.remaining ?? null })
          setCountInput('')
          setError('対象人数が変わりました。現在の人数を確認して、もう一度入力してください。')
          return
        }
      }
      if (!attempt) {
        requireAccess('create')
        requireAccess(operation)
        const fingerprint = JSON.stringify([accountId, text, target, tagId, scheduledAt, needsCountConfirmation ? countInput : null])
        if (createKeyRef.current?.fingerprint !== fingerprint) createKeyRef.current = { fingerprint, key: crypto.randomUUID() }
        const idempotencyKey = createKeyRef.current.key
        const created = await stepUp.run((stepUpToken) => api.broadcasts.create({
          title: text.trim().slice(0, 20) || 'かんたん送信',
          messageType: 'text',
          messageContent: text,
          targetType: target,
          targetTagId: target === 'tag' ? tagId : null,
          scheduledAt,
          status: scheduledAt ? 'scheduled' : 'draft',
          lineAccountId: accountId,
          ...(needsCountConfirmation ? { confirmedRecipientCount: Number(countInput) } : {}),
        }, { idempotencyKey, stepUpToken }), 'broadcast.send', () => isCurrent() && permitted(operation) && permitted('create'))
        if (!isCurrent()) throw new QuickSendContextChanged()
        if (!created.success) throw new Error(created.error ?? '作れませんでした')
        attempt = { id: created.data.id, scheduledAt, needsApproval }
        pendingRef.current = attempt
        setPending(true)
      }
      const id = attempt.id
      if (attempt.needsApproval) {
        requireAccess('approval')
        const requested = await stepUp.run((token) => api.broadcasts.approval.request(id, { approverStaffId: approverId }, ...stepUpArgs(token)), 'broadcast.approval', () => isCurrent() && permitted('approval'))
        requireAccess('approval')
        if (!requested.success) throw new Error(requested.error)
        notifyToast('配信の承認を頼みました')
      } else if (!attempt.scheduledAt) {
        requireAccess('send')
        const sent = await stepUp.run((token) => api.broadcasts.send(id, needsCountConfirmation ? { confirmedRecipientCount: Number(countInput) } : undefined, ...stepUpArgs(token)), 'broadcast.send', () => isCurrent() && permitted('send'))
        requireAccess('send')
        if (!sent.success) throw new Error(sent.error)
        notifyToast(sent.data?.status === 'sent' ? '配信を送りました' : '配信の送信を受け付けました')
      } else {
        requireAccess('schedule')
        notifyToast('配信を予約しました')
      }
      guard.disarm()
      onSent()
      onClose()
    } catch (e) {
      if (!isCurrent() || e instanceof StepUpCancelled) return
      if (e instanceof QuickSendPermissionChanged) setError(describeApiFailure(e, '配信の変更'))
      else if (!saveErrors.capture(e)) setError(describeApiFailure(e, '保存'))
    } finally {
      if (sendingRef.current === token) sendingRef.current = null
      if (isCurrent()) setBusy(false)
    }
  }

  async function handleSaveDraft() {
    if (!accountId || busy || draftSaving || !canUseQuickSendNow('create')) return
    if (!text.trim()) { setDraftAttempted(true); return }
    const current = renderedContext
    const isCurrent = () => current === context.current && current.active && current.open
    const [scheduledDate = '', scheduledTime = ''] = scheduledValue.split('T')
    // 詳しく作るの下書きと同じ印を付ける。開き直すと、未選択は未選択のまま同じ中身から続けられる。
    const draft = {
      title: text.trim().slice(0, 20) || 'かんたん送信',
      messageType: 'text' as const,
      messageContent: text,
      // 全員は選んだ時だけ。未選択はタグ未指定の形で残し、一覧で「送る相手は未選択」と出て、送信・予約の口でも止まる。
      targetType: target === 'all' ? 'all' as const : 'tag' as const,
      targetTagId: target === 'all' ? null : target === 'tag' ? tagId : '',
      draftTargetMode: target,
      scheduledAt,
      draftSendChoice: when,
      draftScheduledDate: when === 'scheduled' ? scheduledDate : '',
      draftScheduledTime: when === 'scheduled' ? scheduledTime : '',
      lineAccountId: accountId,
      saveAsDraft: true,
      draftStep: target === 'unselected' || (target === 'tag' && !tagId) ? 'audience' as const
        : when === 'unselected' || (when === 'scheduled' && !scheduledAt) ? 'schedule' as const : 'confirm' as const,
    }
    const fingerprint = JSON.stringify(draft)
    if (draftKeyRef.current?.fingerprint !== fingerprint) draftKeyRef.current = { fingerprint, key: crypto.randomUUID() }
    setDraftSaving(true)
    setError(null)
    try {
      const saved = await api.broadcasts.create(draft, { idempotencyKey: draftKeyRef.current.key })
      if (!isCurrent()) return
      if (!saved.success) throw new Error(saved.error ?? '下書きを保存できませんでした。時間をおいて、もう一度お試しください。')
      notifyToast('下書きを保存しました。一覧の下書きから続けられます')
      guard.disarm()
      onSent()
      onClose()
    } catch (e) {
      if (isCurrent() && !saveErrors.capture(e)) setError(describeApiFailure(e, '保存'))
    } finally {
      if (isCurrent()) setDraftSaving(false)
    }
  }

  function handleProceed() {
    if (missingInputs.length > 0) { setAttempted(true); return }
    if (!canSend) return
    setConfirmOpen(true)
  }

  const sendLabel = operation === 'approval' ? '承認を頼む' : operation === 'schedule' ? '予約する' : '送る'

  return (
    <SaveErrorScope errors={saveErrors}><>
    <Dialog
      open={open}
      confirmation
      designNode="P6vbxn"
      designWidth={720}
      title="かんたんに送る"
      error={(confirmOpen ? null : error) ?? missingNotice ?? undefined}
      busy={busy || draftSaving}
      onCancel={() => { if (!busy) onClose() }}
      footer={(<DialogActions align="center" leadingAction={access.create ? <Button variant="text" size="field" href="/broadcasts/new">
            <ListOrdered size={16} aria-hidden="true" />詳しく作るへ
          </Button> : <Button type="button" variant="text" size="field" disabled lockedReason={editReason}>
            <ListOrdered size={16} aria-hidden="true" />詳しく作るへ
          </Button>}>


          <Button type="button" variant="secondary" onClick={onClose} disabled={busy || draftSaving}>キャンセル</Button>
          <Button type="button" variant="secondary" onClick={() => handleSaveDraft()} disabled={busy || draftSaving || pending} lockedReason={editReason} busy={draftSaving} busyLabel="保存中" widthReserve="idle">
            下書き保存
          </Button>
          <Button type="button" variant="primary" onClick={handleProceed} disabled={missingInputs.length === 0 && !canSend} lockedReason={operationReason} disabledReason={missingInputs.length === 0 && !operationReason && access.known ? sendDisabledReason : undefined} busy={busy} busyLabel="送っています…" widthReserve="idle">
            確認へ進む
          </Button>

          {/* ［確認へ進む］はまだ送らないので送る印を付けない。キャンセル・下書き保存・確認へ進むを窓の真ん中に1段で置く。 */}

        </DialogActions>)}
    >
      <div className={styles.body}><OperationTargetSummary accounts={[{ id: accountId ?? '' }]} />{configLoadFailed ? <Notice tone="danger" action={<Button size="compact" onClick={() => setConfigRetry((count) => count + 1)}>もう一度読み込む</Button>}>承認の設定を読み込めませんでした。開き直してください。</Notice> : null}{access.known && (!access.create || !access.preflight) ? <ReadOnlyNotice need="feature" /> : null}<Field label="本文" htmlFor="quick-send-v8-text" required><SaveErrorField names={["text","messageContent"]}><MessageBody><InterpolationInput accountId={open ? accountId : null} surface="quick_send" permissionKey={`${staffIdentityGeneration()}:${access.session?.impersonation?.id ?? ''}:${access.session?.impersonation?.mode ?? ''}`} canChangeNow={() => canUseQuickSendNow('create') && renderedContext === context.current && context.current.active} lockedReason={editReason} count={`${formatNumber(text.length)} / ${formatNumber(TEXT_LIMIT)}`} tokenNames={tokenNames}
          id="quick-send-v8-text"
          ref={textRef}
          className={styles.textarea}
          value={text}
          maxLength={TEXT_LIMIT}
          disabled={busy || pending || !access.create}
          onValueChange={changeInput(setText)}
          aria-invalid={textInvalid || undefined}
        />
        </MessageBody></SaveErrorField></Field>

<p className={styles.label} id="quick-send-v8-target">送る相手</p>
<Field errorFrame error={showMissing && target === 'unselected' ? '送る相手を選んでください。' : undefined}><div className={styles.chips} role="radiogroup" aria-labelledby="quick-send-v8-target">
          {([['all', '友だち全員'], ['tag', 'タグで絞る']] as const).map(([value, label]) => (
            <QuickSendChoice key={value} lockedReason={editReason} type="button" role="radio" disabled={busy || pending || !access.create} aria-checked={target === value} className={styles.chip} onClick={() => { if (canUseQuickSendNow('create')) setTarget(value) }}>
              {label}
            </QuickSendChoice>
          ))}
          {target === 'tag' ? (
            <div className={styles.tagPick}>
              <SaveErrorField names={["tagId"]}><EntityKindField kind="tag" label="タグ" disabled={busy || pending || !access.create} value={tagId} onChange={changeInput(setTagId)} options={tags} /></SaveErrorField>
            </div>
          ) : null}
        </div></Field>
<p className={styles.label} id="quick-send-v8-when">いつ</p>
<Field errorFrame error={showMissing && when === 'unselected' ? '送る時間を選んでください。' : undefined}><div className={styles.chips} role="radiogroup" aria-labelledby="quick-send-v8-when">
          {([['now', '今すぐ'], ['scheduled', '日時を決める']] as const).map(([value, label]) => (
            <QuickSendChoice key={value} lockedReason={editReason} type="button" role="radio" disabled={busy || pending || !access.create} aria-checked={when === value} className={styles.chip} onClick={() => { if (canUseQuickSendNow('create')) setWhen(value) }}>
              {label}
            </QuickSendChoice>
          ))}
          {when === 'scheduled' ? (
            <div className={styles.whenPick}>
              <SaveErrorField names={["scheduledValue","scheduled_value"]}><DateTimeField disabled={busy || pending || !access.create} value={scheduledValue} onChange={changeInput(setScheduledValue)} aria-label="送る日時" /></SaveErrorField>
            </div>
          ) : null}
        </div></Field>
<div className={styles.estimateBox}>
          <div className={styles.estimate} aria-live="polite">
            <Users size={16} aria-hidden="true" className={styles.estimateIcon} />
            <span>
              {estimating ? '人数を数えています…' : estimate ? estimateText(estimate) : estimateFailed ? '人数を確認できませんでした' : '本文を入力し、送る相手を選ぶと、届く人数の見込みが出ます'}
            </span>
          </div>
          {estimateFailed && access.preflight ? <Notice tone="danger" action={<Button onClick={() => setEstimateRetry(n => n + 1)}>人数を読み直す</Button>}>送る相手の人数を読み込めませんでした。</Notice> : null}
          {needsCountConfirmation && estimate ? <fieldset className={styles.countFields} disabled={!access.preflight || busy}><SingleOperatorFields recipientCount={estimate.count} value={countInput} onChange={value => { if (canUseQuickSendNow('preflight')) setCountInput(value) }} /></fieldset> : null}
          {needsApproval ? (
            <div className={styles.approval}>
              <p className={styles.approvalTitle}>{`${formatNumber(approvalConfig?.threshold ?? APPROVAL_THRESHOLD)} 人以上に送るときは承認が要ります。承認する人を選んで頼んでください。`}</p>
              <SaveErrorField names={["approverId","approverStaffId","approver_id"]}><EntitySelect
                aria-label="承認する人"
                size="full"
                value={approverId}
                onChange={value => { if (canUseQuickSendNow('approval')) setApproverId(value) }}
                disabled={!access.preflight || busy}
                lockedReason={access.reason('approval')}
                options={[{ value: '', label: '承認する人を選ぶ' }, ...candidates.map((item) => ({ ...entityOptionMetadata(item), value: item.id, label: item.name, hint: ROLE_LABELS[item.role] }))]}
              /></SaveErrorField>
              <p className={styles.approvalNote}>1人で運用しているときは、人数を確かめるチェックだけで送れます。</p>
            </div>
          ) : null}
        </div>
        <p className={styles.nextNote}>次に確認の画面が開きます（まだ送りません）</p></div>
    </Dialog>
    <SendConfirmDialog
      key={confirmGeneration}
      open={open && confirmOpen}
      subtitle={`かんたんに送る ・ ${target === 'tag' ? 'タグで絞る' : '友だち全員'}`}
      scheduled={when === 'scheduled' || needsApproval}
      state={estimate ? 'ready' : estimating ? 'loading' : 'error'}
      onRetry={() => setEstimateRetry((n) => n + 1)}
      recipients={estimate?.count ?? null}
      recipientsNote={estimate ? `ブロック中 ${formatNumber(estimate.blocked)} 人を除く` : undefined}
      purpose="marketing"
      whenLabel={when === 'scheduled' && scheduledAt ? `${shortWhen(scheduledAt)} に送る（予約）` : '今すぐ送る'}
      bodyHead={text.trim().slice(0, 60)}
      allRecipients={target === 'all'}
      approval={needsApproval ? { note: '承認する人が認めると送ります' } : null}
      primaryLabel={sendLabel}
      onConfirm={() => handleSend()}
      onBack={() => { if (!busy) setConfirmOpen(false) }}
      error={error ?? undefined}
    />
    {stepUp.prompt}
    <UnsavedLeaveDialog open={guard.leaveTarget !== null} busy={busy} onConfirm={guard.confirmLeave} onCancel={guard.cancelLeave} />
    </></SaveErrorScope>
  )
}
