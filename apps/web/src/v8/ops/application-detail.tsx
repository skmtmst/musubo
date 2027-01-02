'use client'

import PagePending from '@/components/templates/page-pending'

import { formatTime, formatYmd } from '@/lib/format'

import { Suspense, useCallback, useEffect, useRef, useState, useTransition } from 'react'
import { createPortal } from 'react-dom'
import { useRouter, useSearchParams } from 'next/navigation'
import { api, type OpsApplication } from '@/lib/api'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import TargetMissing from '@/components/shared/target-missing'
import Notice from '@/components/shared/notice'
import { useOverlayFocus, useOverlayLayer } from '@/components/shared/overlay-utils'
import { withViewTransition } from '@/components/shared/view-transition'
import { PageFrame } from '@/components/templates/page-frame'
import Button from '@/components/shared/button'
import TextLink from '@/components/shared/text-link'
import { OPS_READONLY_LOCK_REASON, useOpsReadOnlyState } from './use-ops-read-only'
import { OPS_COUNTS_CHANGED } from './use-menu-counts'
import { TextArea } from '@/components/shared/text-field'
import EntitySelect from '@/components/shared/entity-select'
import { Field } from '@/components/shared/form-controls'
import type { StoredMusuboPricingCondition } from '@/lib/api/features/pricing-conditions'
import styles from './application-detail.module.css'

const statusLabel: Record<OpsApplication['status'], string> = {
  pending: '未対応', contacted: '連絡中', approved: '承認済み',
  rejected: '見送り', activated: '利用開始済み',
}

export const dateTime = (value: string) => {
  const day = formatYmd(value)
  return day ? `${day.replaceAll('-', '/')} ${formatTime(value)}` : '—'
}
export const shortDateTime = (value: string) => {
  const day = formatYmd(value)
  return day ? `${day.slice(5).replace('-', '/')} ${formatTime(value)}` : '—'
}

export default function OpsApplicationDetail() {
  return <Suspense fallback={<PagePending title="申込の詳細" loadingTitle="申込を読み込んでいます" />}><Detail /></Suspense>
}

function Detail() {
  const id = useSearchParams().get('id') ?? ''
  const router = useRouter()
  const access = useOpsReadOnlyState()
  const lock = access === 'readonly' ? OPS_READONLY_LOCK_REASON : undefined
  const [application, setApplication] = useState<OpsApplication | null>(null)
  const [loadedId, setLoadedId] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [busyKind, setBusyKind] = useState<'contact' | 'approve' | 'resend' | null>(null)
  const actionLockRef = useRef<object | null>(null)
  const inFlightIdsRef = useRef(new Set<string>())
  const currentIdRef = useRef(id)
  currentIdRef.current = id
  const loadRequestRef = useRef(0)
  const targetGeneration = useRef(0)
  useEffect(() => {
    targetGeneration.current += 1
    actionLockRef.current = null
    setBusyKind(null)
    setBusy(false)
    setConfirmOpen(false)
    setApplication(null)
    setNote('')
    setError('')
    setMessage('')
    setLoading(Boolean(id))
  }, [id])
  const [navigatingQuote, startQuoteTransition] = useTransition()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [conditions, setConditions] = useState<StoredMusuboPricingCondition[]>([])
  const [selectedConditionId, setSelectedConditionId] = useState('normal')
  const [conditionsReady, setConditionsReady] = useState(false)

  const load = useCallback(async () => {
    const targetId = id
    const requestId = ++loadRequestRef.current
    if (!targetId) {
      setApplication(null)
      setLoadedId('')
      setError('申込が指定されていません')
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const result = await api.ops.applications.get(targetId)
      if (requestId !== loadRequestRef.current || currentIdRef.current !== targetId) return
      if (!result.success || result.data.id !== targetId) {
        setApplication(null)
        setLoadedId(targetId)
        setError((!result.success && result.error) || '申込を読み込めませんでした')
        return
      }
      setApplication(result.data)
      setLoadedId(targetId)
      setNote(result.data.contact_note || '')
      setError('')
    } catch (caught) {
      if (requestId !== loadRequestRef.current || currentIdRef.current !== targetId) return
      setApplication(null)
      setLoadedId(targetId)
      setError(japaneseDetailOf(caught) || '申込を読み込めませんでした')
    } finally {
      if (requestId === loadRequestRef.current && currentIdRef.current === targetId) setLoading(false)
    }
  }, [id])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    let disposed = false
    void api.pricingConditions.list().then((result) => {
      if (disposed) return
      if (!result.success) throw new Error('conditions_unavailable')
      const active = result.data.filter((condition) => condition.status === 'active')
      setConditions(active)
      setSelectedConditionId(active.find((condition) => condition.conditionKey === 'normal')?.id ?? active[0]?.id ?? '')
      setConditionsReady(true)
    }).catch(() => {
      if (!disposed) { setConditionsReady(false); setError('利用条件を読み込めませんでした。再読み込みしてから承認してください') }
    })
    return () => { disposed = true }
  }, [])

  const activeApplication = application?.id === id ? application : null

  const contact = async () => {
    if (!activeApplication || activeApplication.id !== id || busy || actionLockRef.current || inFlightIdsRef.current.has(id) || !note.trim() || access !== 'writer') return
    const targetId = activeApplication.id
    const generation = targetGeneration.current
    const lockToken = {}
    actionLockRef.current = lockToken
    inFlightIdsRef.current.add(targetId)
    setBusyKind('contact')
    setBusy(true); setError(''); setMessage('')
    try {
      const result = await api.ops.applications.contact(targetId, note.trim())
      if (generation !== targetGeneration.current || currentIdRef.current !== targetId) return
      if (!result.success) { setError(result.error || '保存できませんでした'); return }
      setApplication(result.data); setMessage('連絡内容を保存しました')
      window.dispatchEvent(new Event(OPS_COUNTS_CHANGED))
    } catch (caught) {
      if (generation === targetGeneration.current && currentIdRef.current === targetId) setError(japaneseDetailOf(caught) || '保存できませんでした')
    } finally {
      inFlightIdsRef.current.delete(targetId)
      if (actionLockRef.current === lockToken) actionLockRef.current = null
      if (generation === targetGeneration.current && actionLockRef.current === null) { setBusyKind(null); setBusy(false) }
    }
  }

  const approve = async () => {
    if (!activeApplication || activeApplication.id !== id || busy || actionLockRef.current || inFlightIdsRef.current.has(id) || access !== 'writer' || !conditionsReady
      || !applicableConditions.some((condition) => condition.id === selectedConditionId)) return
    const targetId = activeApplication.id
    const generation = targetGeneration.current
    const lockToken = {}
    actionLockRef.current = lockToken
    inFlightIdsRef.current.add(targetId)
    setBusyKind('approve')
    setBusy(true); setError(''); setMessage('')
    try {
      const result = await api.ops.applications.approve(targetId, selectedConditionId)
      if (generation !== targetGeneration.current || currentIdRef.current !== targetId) return
      if (!result.success) { setError(result.error || '承認できませんでした'); return }
      setApplication(result.data.application)
      setConfirmOpen(false)
      window.dispatchEvent(new Event(OPS_COUNTS_CHANGED))
      setMessage(result.data.mailSent ? '承認し、招待メールを送りました' : '承認しました。招待メールの送信に失敗したため、再送してください')
    } catch (caught) {
      if (generation === targetGeneration.current && currentIdRef.current === targetId) setError(japaneseDetailOf(caught) || '承認できませんでした')
    } finally {
      inFlightIdsRef.current.delete(targetId)
      if (actionLockRef.current === lockToken) actionLockRef.current = null
      if (generation === targetGeneration.current && actionLockRef.current === null) { setBusyKind(null); setBusy(false) }
    }
  }

  const resend = async () => {
    if (!activeApplication || activeApplication.id !== id || busy || actionLockRef.current || inFlightIdsRef.current.has(id) || access !== 'writer') return
    const targetId = activeApplication.id
    const generation = targetGeneration.current
    const lockToken = {}
    actionLockRef.current = lockToken
    inFlightIdsRef.current.add(targetId)
    setBusyKind('resend')
    setBusy(true); setError(''); setMessage('')
    try {
      const result = await api.ops.applications.resendInvite(targetId)
      if (generation !== targetGeneration.current || currentIdRef.current !== targetId) return
      if (!result.success) { setError(result.error || '再送できませんでした'); return }
      setApplication(result.data); setMessage('招待メールを再送しました')
    } catch (caught) {
      if (generation === targetGeneration.current && currentIdRef.current === targetId) setError(japaneseDetailOf(caught) || '再送できませんでした')
    } finally {
      inFlightIdsRef.current.delete(targetId)
      if (actionLockRef.current === lockToken) actionLockRef.current = null
      if (generation === targetGeneration.current && actionLockRef.current === null) { setBusyKind(null); setBusy(false) }
    }
  }

  const canEdit = !!activeApplication && ['pending', 'contacted'].includes(activeApplication.status)
  const canApprove = activeApplication?.status === 'contacted' && !!activeApplication.contact_note && conditionsReady
  const companyKey = (value: string) => value.normalize('NFKC').replace(/[\s\u3000]/g, '').toLowerCase()
  const todayJst = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', year: 'numeric',
    month: '2-digit', day: '2-digit' }).format(new Date())
  const applicableConditions = conditions.filter((condition) =>
    (!condition.allowedCompanyName || companyKey(condition.allowedCompanyName) === companyKey(activeApplication?.company_name ?? ''))
    && (!condition.approvalUseUntil || condition.approvalUseUntil >= todayJst))
  const writer = access === 'writer'
  const unknown = access === 'unknown'

  if (!id) return <TargetMissing pageHeading kind="unspecified" title="申込が指定されていません"
    description="申込の一覧から選び直してください。" backHref="/ops/applications" backLabel="申込一覧へ戻る" />
  const pendingForTarget = loading || loadedId !== id
  if (pendingForTarget || !activeApplication) return <PagePending title="申込の詳細" failed={!pendingForTarget}
    loadingTitle="申込を読み込んでいます" errorTitle="申込を表示できませんでした"
    description={error && error !== '申込を読み込めませんでした' ? error : undefined} onRetry={() => load()} />

  return <PageFrame kind="detail" boardId="g6NuH" standalone>
    <article className={styles.panel}>
      {error ? <Notice tone="danger" className="mb-3" message={error} /> : null}
      {message ? <Notice tone={message.includes('失敗') ? 'warn' : 'success'} message={message} /> : null}
      <>
        <header className={styles.heading}>
          <div><h1>{activeApplication.company_name}</h1><p>受付日 {dateTime(activeApplication.created_at)}</p></div>
          <span className={styles.status} data-status={activeApplication.status}>{statusLabel[activeApplication.status]}</span>
        </header>
        <div className={styles.columns}>
          <section className={styles.details} aria-labelledby="application-details-heading">
            <h2 id="application-details-heading">申込内容</h2>
            <dl className={styles.fields}>
              <div><dt>会社名</dt><dd>{activeApplication.company_name}</dd></div>
              <div><dt>担当者名</dt><dd>{activeApplication.contact_name}</dd></div>
              <div><dt>メールアドレス</dt><dd>{activeApplication.email}</dd></div>
              <div><dt>電話番号</dt><dd>{activeApplication.phone}</dd></div>
              <div><dt>musuboを知ったきっかけ</dt><dd>{activeApplication.referral_source}</dd></div>
              {activeApplication.agency_name ? <div><dt>代理店</dt><dd>{activeApplication.agency_id ? <TextLink inline href={`/ops/agencies/detail?id=${encodeURIComponent(activeApplication.agency_id)}`}>{activeApplication.agency_name}</TextLink> : activeApplication.agency_name}</dd></div> : null}
            </dl>
          </section>
          <section className={styles.progress} aria-labelledby="application-progress-heading">
            <h2 id="application-progress-heading">対応状況</h2>
            <ol className={styles.steps}>
              <li data-done><strong>申込受付</strong><small>{shortDateTime(activeApplication.created_at)}</small></li>
              <li data-done={activeApplication.contacted_at ? '' : undefined}><strong>担当者から連絡</strong><small>{activeApplication.contacted_at ? shortDateTime(activeApplication.contacted_at) : 'まだ記録がありません'}</small></li>
              <li data-done={activeApplication.approved_at ? '' : undefined}><strong>承認・招待</strong><small>{activeApplication.invite_sent_at ? `メール送信 ${shortDateTime(activeApplication.invite_sent_at)}` : activeApplication.approved_at ? '招待メールの送信待ち' : '承認後にメールを送信'}</small></li>
            </ol>
            <div className={styles.memo}>
              <label htmlFor="application-contact-note">担当者からの連絡メモ</label>
              <TextArea id="application-contact-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={2000} placeholder="電話・メールで確認した内容を記録" readOnly={!canEdit || !writer} />
              {canEdit ? <Button variant="secondary" fullWidth lockedReason={lock} disabled={!note.trim() || busy || unknown} busy={busyKind === 'contact'} busyLabel="保存しています…" widthReserve="idle" onClick={() => contact()}>連絡済みとして保存</Button> : null}
            </div>
          </section>
        </div>
        <div className={styles.actionBand}>
          <p>担当者から連絡し、内容を確認してから承認してください。<br />連絡済みを保存すると、承認して招待できます。</p>
          {activeApplication.status === 'approved' ? <Button variant="primary" className={styles.approve} lockedReason={lock} disabled={busy || unknown} busy={busyKind === 'resend'} busyLabel="送信中…" widthReserve="idle" onClick={() => resend()}>{activeApplication.invite_sent_at ? '招待メールを再送' : '招待メールを送る'}</Button>
            : activeApplication.status === 'activated' ? <Button variant="primary" className={styles.approve} lockedReason={lock} disabled={busy || unknown || navigatingQuote} busy={navigatingQuote} busyLabel="移動中…" widthReserve="idle"
              onClick={() => withViewTransition(() => { startQuoteTransition(() => { router.push(`/ops/applications/quote?id=${encodeURIComponent(activeApplication.id)}`) }) })}>個別見積もりを作成・確認</Button>
              : <Button variant="primary" className={styles.approve} lockedReason={lock}
                disabled={!canApprove || applicableConditions.length === 0 || busy || unknown}
                onClick={() => {
                  if (!applicableConditions.some((condition) => condition.id === selectedConditionId)) {
                    setSelectedConditionId(applicableConditions[0]?.id ?? '')
                  }
                  setConfirmOpen(true)
                }}>承認して招待メールを送る</Button>}
        </div>
      </>
    </article>
    <ApprovalConfirm open={confirmOpen && activeApplication?.id === id} application={activeApplication} busy={busyKind === 'approve'}
      conditions={applicableConditions} selectedConditionId={selectedConditionId}
      onSelectCondition={setSelectedConditionId}
      onConfirm={() => approve()} onCancel={() => setConfirmOpen(false)} />
  </PageFrame>
}

function ApprovalConfirm({ open, application, busy, conditions, selectedConditionId,
  onSelectCondition, onConfirm, onCancel }: {
  open: boolean; application: OpsApplication | null; busy: boolean;
  conditions: StoredMusuboPricingCondition[]; selectedConditionId: string;
  onSelectCondition: (id: string) => void; onConfirm: () => void; onCancel: () => void;
}) {
  const ref = useOverlayFocus<HTMLDivElement>(open, onCancel, busy)
  const layer = useOverlayLayer(open)
  if (!open || !application || typeof document === 'undefined') return null
  return createPortal(<div className={styles.overlay} data-design-node="SVAtm" style={{ zIndex: layer }} onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onCancel() }}>
    <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="approval-title" className={styles.modal} tabIndex={-1}>
      <div className={styles.modalBody}>
        <h2 id="approval-title">この申込を承認しますか？</h2>
        <p>承認すると、申込者に利用開始のご案内を送ります。初期設定が完了するまではログインできません。</p>
        <dl className={styles.confirmFields}>
          <div><dt>会社名</dt><dd>{application.company_name}</dd></div>
          <div><dt>招待メール送信先</dt><dd>{application.email}</dd></div>
        </dl>
        <div className={styles.conditionChoice}>
          <Field label="適用する利用条件" htmlFor="approval-pricing-condition" optional={false}>
          <EntitySelect id="approval-pricing-condition" aria-label="適用する利用条件" size="full" value={selectedConditionId}
            onChange={onSelectCondition} options={conditions.map((condition) => ({
              value: condition.id,
              label: `${condition.internalName}・${condition.trialPeriod.value}${condition.trialPeriod.unit === 'months' ? 'か月' : '日'}無料${condition.lineBasicDiscountPercent ? `・LINE基本料金${condition.lineBasicDiscountPercent}%オフ` : ''}`,
            }))} />
          </Field>
          <small>選んだ条件は承認時に固定されます。あとから条件を変更しても、この会社の料金は変わりません。</small>
          <TextLink href="/ops/applications?tab=conditions">利用条件の設定を開く</TextLink>
        </div>
        <p className={styles.confirmNote}>申込内容と連絡記録を確認してから進めてください。</p>
      </div>
      <div className={styles.modalFooter}>
        <button type="button" onClick={onCancel} disabled={busy}>キャンセル</button>
        <button type="button" onClick={onConfirm} disabled={busy || !conditions.some((item) => item.id === selectedConditionId)}>{busy ? '承認しています…' : '承認して招待を送る'}</button>
      </div>
    </div>
  </div>, document.body)
}
