'use client'

import FavoriteFiltersMenu, { favoriteFilterChoices } from '@/components/shared/favorite-filters-menu'
import { ListToolbarEnd } from '@/components/shared/list-toolbar'
import { knownValue } from '@/lib/known-value'
import Card, { CardHeader } from '@/components/shared/card'
import TruncatedText from '@/components/shared/truncated-text'
import { PRIORITY_FILTER, SORT_OPTIONS } from './support-list-options'

import { useListUrlValue } from '@/components/shared/list-url-state'
import { notifySaved, notifyToast } from '@/components/shared/toast'
import { Building2, ChevronLeft, FileText, LogIn, Paperclip, Plus, Send } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, type OpsSupportDetail, type OpsSupportPriority, type OpsSupportStage, type OpsSupportSummary, type OpsSupportTicket, type OpsTenantRow } from '@/lib/api'
import { tenantDetailHref, opsCall, formatDateTime } from '@/components/ops/ops-ui'
import { elapsedLabel } from '@/v8/ops/support/format'
import { withHonorific } from '@line-crm/shared'
import Button from '@/components/shared/button'
import { DialogFormRow } from '@/components/shared/dialog-form-row'
import Dialog, { DialogActions, DialogColumns } from '@/components/shared/dialog'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { ListToolbarFrame, ListToolbarRow, ListToolbarSearchSlot, ListToolbarSort } from '@/components/shared/list-toolbar'
import ListState from '@/components/shared/list-state'
import SearchField from '@/components/shared/search-field'
import Select from '@/components/shared/select'
import StatusBadge, { type StatusBadgeTone } from '@/components/shared/status-badge'
import { TextArea, TextField } from '@/components/shared/text-field'
import { Tabs } from '@/components/shared/tabs'
import { ListPageStats } from '@/components/templates/list-page'
import { OPS_COUNTS_CHANGED } from './use-menu-counts'
import OpsSupportStats from './support-stats'
import { PageFrame, PageHeading, PageContent } from '@/components/templates/page-frame'
import { OPS_READONLY_LOCK_REASON, useOpsReadOnlyState } from './use-ops-read-only'
import { useFormErrors } from '@/lib/use-form-errors'
import { FieldError, Field } from '@/components/shared/form-controls'
import parts from './parts.module.css'
import styles from './support.module.css'
import { formatDate as polishFormatDate } from '@/lib/format'
import TextLink from '@/components/shared/text-link'
import { emptyValue } from '@/components/shared/empty-value'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'
import Notice from '@/components/shared/notice'
import ReplySignature from './reply-signature'
import { REPLY_MAX, useReplySignature, withSignature } from './use-reply-signature'
import SupportTemplatePicker from '@/components/shared/reply-template-picker'
import { RowMenu } from '@/components/shared/row-actions'
import StickyBar from '@/components/shared/sticky-bar'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'

/**
 * 運営のお問い合わせ。確定した Pen の一覧・返信・テンプレート引用に対応する。
 *
 * 動きは 管理画面（app/ops/support）と同じ口：一覧（段階・優先度・並び・検索）、内容と返信、
 * テンプレート引用、下書きの保存、返信の前の確認、
 * 解決・クローズ・対応中に戻す、チケット作成、`?id=` で1件を開く。
 * 閲覧のみの運営メンバーには、起票・返信・段階の変更を出さない（読むだけ）。
 */

const STAGE_CHIPS: Array<{ key: OpsSupportStage | 'all'; label: string }> = [
  { key: 'all', label: 'すべて' },
  { key: 'new', label: '未対応' },
  { key: 'in_progress', label: '対応中' },
  { key: 'waiting', label: '確認待ち' },
  { key: 'resolved', label: '解決' },
  { key: 'closed', label: 'クローズ' },
]

const STAGE_TONE: Record<OpsSupportStage, StatusBadgeTone> = {
  new: 'danger', in_progress: 'info', waiting: 'warning', resolved: 'success', closed: 'neutral',
}

export const supportStageTone = (stage: string) => knownValue(STAGE_TONE, stage, 'neutral')

function stageLabel(stage: OpsSupportStage, fallback: string): string {
  if (stage === 'new') return '未対応'
  if (stage === 'waiting') return '確認待ち'
  if (stage === 'resolved') return '解決'
  return fallback
}
const PRIORITY_OPTIONS = [
  { value: 'high', label: '高' },
  { value: 'medium', label: '中' },
  { value: 'low', label: '低' },
]
const KIND_OPTIONS = [
  { value: 'usage', label: '使い方について' },
  { value: 'bug', label: '不具合' },
  { value: 'billing', label: '料金・請求' },
  { value: 'feature', label: '要望' },
  { value: 'other', label: 'その他' },
]

/** 「9/30 11:00」の形。 */
function shortDateTime(value: string | null): string {
  return polishFormatDate(value, { style: 'list', fallback: '—' })
}

/** WEB218：チケットを1回に読む件数。 */
const TICKET_PAGE = 50

export default function OpsSupportV8() {
  const access = useOpsReadOnlyState()
  const lock = access === 'readonly' ? OPS_READONLY_LOCK_REASON : undefined
  const unknown = access === 'unknown'
  const [summary, setSummary] = useState<OpsSupportSummary | null>(null)
  const [summaryLoading, setSummaryLoading] = useState(true)
  const [summaryFailed, setSummaryFailed] = useState(false)
  const [summaryError, setSummaryError] = useState('')
  const [tickets, setTickets] = useState<OpsSupportTicket[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [stage, setStage] = useState<OpsSupportStage | 'all'>('all')
  const [priority, setPriority] = useState<'' | OpsSupportPriority>('')
  const [sort, setSort] = useListUrlValue<'newest' | 'oldest' | 'priority'>('sort', 'priority')
  const [q, setQ] = useState('')
  /** 契約者（管理画面から届く）と、契約前の方（公式サイトのフォームとメールで届く）。 */
  const [audience, setAudience] = useListUrlValue<'tenant' | 'lead' | 'spam'>('audience', 'tenant')
  /** 迷惑の疑いは「新規のお客さま」の中の、分けて置く場所。 */
  const spam = audience === 'spam'
  const lead = audience === 'lead' || spam
  const [searchRevision, setSearchRevision] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<OpsSupportDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [creating, setCreating] = useState(false)
  const [tenants, setTenants] = useState<OpsTenantRow[]>([])
  const [tenantsLoading, setTenantsLoading] = useState(false)
  const [tenantsError, setTenantsError] = useState('')
  const [form, setForm] = useState({ tenantId: '', subject: '', body: '', kind: 'usage', priority: 'medium' as OpsSupportPriority })
  const [busy, setBusy] = useState(false)
  const [reply, setReply] = useState('')
  const [savedReply, setSavedReply] = useState('')
  const [mobile, setMobile] = useState(false)
  const [replyStage, setReplyStage] = useState<OpsSupportStage>('new')
  const [draftSaving, setDraftSaving] = useState(false)
  const [templateOpen, setTemplateOpen] = useState(false)
  const [stageOpen, setStageOpen] = useState(false)
  const signature = useReplySignature(lead)
  const [signed, setSigned] = useState(true)
  const replyRef = useRef<HTMLTextAreaElement>(null)
  const insertAt = useRef(0)
  const replyCaretKnown = useRef(false)
  const detailRequest = useRef(0)
  const detailLoadingRef = useRef(false)
  const currentSelectedIdRef = useRef(selectedId)
  currentSelectedIdRef.current = selectedId
  const inFlightTicketOpsRef = useRef(new Set<string>())
  const createInFlightRef = useRef(false)
  const listRequest = useRef(0)
  const listLoadingRef = useRef(false)
  const selectionProtectedRef = useRef<string | null>(null)
  const summaryRequest = useRef(0)
  const summaryLoadingRef = useRef(false)
  const tenantsRequest = useRef(0)
  const tenantsLoadingRef = useRef(false)
  const deepLink = useRef<string | null>(null)
  const [listFailed, setListFailed] = useState(false)
  const [listError, setListError] = useState('')
  const [detailFailed, setDetailFailed] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [confirmReply, setConfirmReply] = useState(false)
  const [createError, setCreateError] = useState('')

  useEffect(() => {
    deepLink.current = new URLSearchParams(window.location.search).get('id')
    if (deepLink.current) setSelectedId(deepLink.current)
    return () => {
      detailRequest.current += 1
      listRequest.current += 1
      summaryRequest.current += 1
      tenantsRequest.current += 1
    }
  }, [])

  useEffect(() => {
    document.body.toggleAttribute('data-ops-support-detail', Boolean(selectedId))
    return () => document.body.removeAttribute('data-ops-support-detail')
  }, [selectedId])

  useEffect(() => {
    const query = window.matchMedia?.('(max-width: 640px)')
    if (!query) return
    const update = () => setMobile(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  const loadSummary = useCallback(async () => {
    const sequence = ++summaryRequest.current
    summaryLoadingRef.current = true
    setSummaryLoading(true)
    setSummaryFailed(false)
    setSummaryError('')
    const res = await opsCall(api.ops.support.summary(audience))
    if (sequence !== summaryRequest.current) return
    summaryLoadingRef.current = false
    setSummaryLoading(false)
    if (!res.success) {
      setSummaryFailed(true)
      setSummaryError(res.error || '')
      return
    }
    setSummary(res.data)
  }, [audience])

  const retrySummary = useCallback(() => {
    if (summaryLoadingRef.current) return
    void loadSummary()
  }, [loadSummary])

  /*
   * WEB218：チケットは50件ずつ読む。50件ちょうど返ったときは続きがあるかもしれないので、
   * 「続きを読み込む」で足す（絞り込みや直接のリンクでしか51件目へ行けない、をなくす）。
   */
  const [mayHaveMore, setMayHaveMore] = useState(false)
  const [moreBusy, setMoreBusy] = useState(false)
  const loadMore = async () => {
    if (moreBusy) return
    const sequence = listRequest.current
    setMoreBusy(true)
    const res = await opsCall(api.ops.support.tickets({ audience, stage, priority: priority || undefined, q: q.trim() || undefined, sort, limit: TICKET_PAGE, offset: tickets.length }))
    setMoreBusy(false)
    if (sequence !== listRequest.current) return
    if (!res.success) { setError(res.error || '続きを読み込めませんでした'); return }
    setTickets((current) => [...current, ...res.data.filter((item) => !current.some((known) => known.id === item.id))])
    if (typeof res.total === 'number') setTotal(res.total)
    setMayHaveMore(res.data.length >= TICKET_PAGE)
  }

  const loadList = useCallback(async () => {
    const sequence = ++listRequest.current
    listLoadingRef.current = true
    setLoading(true)
    setListFailed(false)
    setListError('')
    const res = await opsCall(api.ops.support.tickets({ audience, stage, priority: priority || undefined, q: q.trim() || undefined, sort, limit: TICKET_PAGE }))
    if (sequence !== listRequest.current) return
    listLoadingRef.current = false
    setLoading(false)
    if (!res.success) {
      const msg = res.error || '読み込めませんでした'
      setListError(msg)
      setError(msg)
      setListFailed(true)
      return
    }
    setError('')
    setTickets(res.data)
    setTotal(typeof res.total === 'number' ? res.total : null)
    setMayHaveMore(res.data.length >= TICKET_PAGE)
    setSelectedId((current) => current && current === selectionProtectedRef.current
      ? current
      : deepLink.current || (current && res.data.some((t) => t.id === current) ? current : res.data[0]?.id ?? null))
  }, [audience, stage, priority, q, sort])

  const retryList = useCallback(() => {
    if (listLoadingRef.current) return
    void loadList()
  }, [loadList])

  /*
   * WEB219：同じチケットを読み直すとき（優先度を変えたあとなど）は、書きかけの返信を
   * サーバーの下書きで置き換えない。返信の欄を入れ直すのは、チケットを開いたときだけ。
   */
  const loadDetail = useCallback(async (id: string, options?: { keepReply?: boolean }) => {
    const sequence = ++detailRequest.current
    detailLoadingRef.current = true
    setDetailLoading(true)
    setDetailFailed(false)
    setDetailError('')
    const res = await opsCall(api.ops.support.ticket(id))
    if (sequence !== detailRequest.current || currentSelectedIdRef.current !== id) return
    detailLoadingRef.current = false
    setDetailLoading(false)
    if (!res.success || res.data.ticket.id !== id) {
      const msg = (!res.success && res.error) || '内容を読み込めませんでした'
      setDetailError(msg)
      setError(msg)
      setDetailFailed(true)
      return
    }
    setDetail(res.data)
    if (options?.keepReply) return
    // 契約前の方への返信は、送ると相手の返事待ちになるのがふつう。
    // 返信したら「未対応」のまま残さない。左のメニューの札が消えなくなる。
    setSigned(true)
    setReplyStage(res.data.ticket.stage === 'new' || (res.data.ticket.lead && res.data.ticket.stage === 'in_progress') ? 'waiting' : res.data.ticket.stage)
    replyCaretKnown.current = false
    const nextDraft = res.data.draft?.body ?? ''
    setReply(nextDraft)
    setSavedReply(nextDraft)
  }, [])

  const retryDetail = useCallback(() => {
    if (detailLoadingRef.current || !selectedId) return
    void loadDetail(selectedId)
  }, [loadDetail, selectedId])

  const loadTenants = useCallback(async () => {
    const sequence = ++tenantsRequest.current
    tenantsLoadingRef.current = true
    setTenantsLoading(true)
    setTenantsError('')
    const res = await opsCall(api.ops.tenants())
    if (sequence !== tenantsRequest.current) return
    tenantsLoadingRef.current = false
    setTenantsLoading(false)
    if (!res.success) {
      setTenantsError(res.error || '契約先の一覧を読み込めませんでした。')
      return
    }
    setTenants(res.data.filter((t) => t.status !== 'archived'))
  }, [])

  const retryTenants = useCallback(() => {
    if (tenantsLoadingRef.current) return
    void loadTenants()
  }, [loadTenants])

  useEffect(() => { void loadSummary() }, [loadSummary])
  // 件数を読んだら、左のメニューの札も一緒に読み直す。
  useEffect(() => { if (summary) window.dispatchEvent(new Event(OPS_COUNTS_CHANGED)) }, [summary])
  useEffect(() => { void loadList() }, [loadList])
  const ticketGeneration = useRef(0)
  useEffect(() => {
    ticketGeneration.current += 1
    stageLock.current = null
    replyActionLock.current = null
    setReplyActionBusy(null)
    setBusy(false)
    setConfirmReply(false)
    setReply(''); setSavedReply(''); setTemplateOpen(false); setStageOpen(false)
    detailRequest.current += 1
    detailLoadingRef.current = false
    setDetail(null)
    setDetailFailed(false)
    setDetailError('')
    if (!selectedId) return
    void loadDetail(selectedId)
  }, [selectedId, loadDetail])

  useEffect(() => {
    if (!creating || tenants.length > 0) return
    void loadTenants()
  }, [creating, tenants.length, loadTenants])

  const refreshAll = useCallback(async () => {
    await Promise.all([loadSummary(), loadList()])
    if (selectedId) await loadDetail(selectedId)
  }, [loadSummary, loadList, loadDetail, selectedId])

  const activeDetail = detail && detail.ticket.id === selectedId ? detail : null

  const stageLock = useRef<object | null>(null)
  const changeStage = async (next: OpsSupportStage) => {
    if (!activeDetail || activeDetail.ticket.id !== selectedId || access !== 'writer' || stageLock.current) return
    const targetId = activeDetail.ticket.id
    const lockKey = `stage:${targetId}`
    if (inFlightTicketOpsRef.current.has(lockKey)) return
    const generation = ticketGeneration.current
    const lockToken = {}
    stageLock.current = lockToken
    inFlightTicketOpsRef.current.add(lockKey)
    setBusy(true)
    setError('')
    try {
      const res = await opsCall(api.ops.support.update(targetId, { stage: next }))
      if (generation !== ticketGeneration.current || currentSelectedIdRef.current !== targetId) return
      if (!res.success) { setError(res.error || '変更できませんでした。時間をおいて、もう一度お試しください。'); return }
      setNotice(`${res.data.ticketLabel} を「${res.data.stageLabel}」にしました`)
      deepLink.current = res.data.id
      setStage(next)
      await Promise.all([loadSummary(), loadDetail(res.data.id)])
    } finally {
      inFlightTicketOpsRef.current.delete(lockKey)
      if (stageLock.current === lockToken) stageLock.current = null
      if (generation === ticketGeneration.current && stageLock.current === null && replyActionLock.current === null) {
        setBusy(false)
      }
    }
  }

  const changePriority = async (next: OpsSupportPriority) => {
    if (!activeDetail || activeDetail.ticket.id !== selectedId || access !== 'writer') return
    const targetId = activeDetail.ticket.id
    const lockKey = `priority:${targetId}`
    if (inFlightTicketOpsRef.current.has(lockKey)) return
    const generation = ticketGeneration.current
    inFlightTicketOpsRef.current.add(lockKey)
    try {
      const res = await opsCall(api.ops.support.update(targetId, { priority: next }))
      if (generation !== ticketGeneration.current || currentSelectedIdRef.current !== targetId) return
      if (!res.success) { setError(res.error || '変更できませんでした。時間をおいて、もう一度お試しください。'); return }
      await Promise.all([loadSummary(), loadList()])
      if (currentSelectedIdRef.current === targetId) await loadDetail(targetId, { keepReply: true })
    } finally {
      inFlightTicketOpsRef.current.delete(lockKey)
    }
  }

  const saveDraft = async () => {
    if (!activeDetail || activeDetail.ticket.id !== selectedId || draftSaving || access !== 'writer') return
    const targetId = activeDetail.ticket.id
    const lockKey = `draft:${targetId}`
    if (inFlightTicketOpsRef.current.has(lockKey)) return
    const generation = ticketGeneration.current
    const draftBody = reply
    inFlightTicketOpsRef.current.add(lockKey)
    setDraftSaving(true)
    setError('')
    try {
      const res = await opsCall(api.ops.support.saveDraft(targetId, draftBody))
      if (generation !== ticketGeneration.current || currentSelectedIdRef.current !== targetId) return
      if (!res.success) { setError(res.error || '下書きを保存できませんでした。時間をおいて、もう一度お試しください。'); return }
      setSavedReply(draftBody)
      notifySaved(res.data ? '下書きを保存しました' : '下書きを削除しました')
    } finally {
      inFlightTicketOpsRef.current.delete(lockKey)
      if (generation === ticketGeneration.current && currentSelectedIdRef.current === targetId) setDraftSaving(false)
    }
  }

  const [replyActionBusy, setReplyActionBusy] = useState<'send' | 'clear' | null>(null)
  const replyActionLock = useRef<object | null>(null)

  const clearDraftFromConfirm = async () => {
    if (!activeDetail || activeDetail.ticket.id !== selectedId || busy || replyActionLock.current || access !== 'writer') return
    const targetId = activeDetail.ticket.id
    const lockKey = `reply:${targetId}`
    if (inFlightTicketOpsRef.current.has(lockKey)) return
    const generation = ticketGeneration.current
    const lockToken = {}
    replyActionLock.current = lockToken
    inFlightTicketOpsRef.current.add(lockKey)
    setReplyActionBusy('clear')
    setBusy(true)
    try {
      const res = await opsCall(api.ops.support.deleteDraft(targetId))
      if (generation !== ticketGeneration.current || currentSelectedIdRef.current !== targetId) return
      if (!res.success) { setError(res.error || '下書きを削除できませんでした'); return }
      setReply('')
      setSavedReply('')
      setConfirmReply(false)
    } finally {
      inFlightTicketOpsRef.current.delete(lockKey)
      if (replyActionLock.current === lockToken) replyActionLock.current = null
      if (generation === ticketGeneration.current && replyActionLock.current === null) {
        setReplyActionBusy(null)
        if (stageLock.current === null) setBusy(false)
      }
    }
  }

  // 通信が切れて押し直しても、同じ文が2通届かないように、同じ返信には同じ番号を付ける。
  const lastRequest = useRef({ key: '', id: '' })
  const replyRequest = (ticketId: string, body: string) => {
    const key = `${ticketId}\n${body}`
    if (lastRequest.current.key !== key) lastRequest.current = { key, id: crypto.randomUUID() }
    return lastRequest.current.id
  }

  const send = async () => {
    if (!activeDetail || activeDetail.ticket.id !== selectedId || !reply.trim() || busy || replyActionLock.current || access !== 'writer') return
    const targetId = activeDetail.ticket.id
    const lockKey = `reply:${targetId}`
    if (inFlightTicketOpsRef.current.has(lockKey)) return
    const generation = ticketGeneration.current
    const lockToken = {}
    replyActionLock.current = lockToken
    inFlightTicketOpsRef.current.add(lockKey)
    setReplyActionBusy('send')
    setBusy(true)
    setError('')
    try {
      // WEB217：送信時に選んだ状態へ進める。既定は開いたときの状態。
      const res = await opsCall(api.ops.support.reply(targetId, { body: outgoing, nextStage: replyStage, requestId: replyRequest(targetId, outgoing) }))
      if (generation !== ticketGeneration.current || currentSelectedIdRef.current !== targetId) return
      if (!res.success) { setError(res.error || '返信できませんでした。時間をおいて、もう一度お試しください。'); return }
      lastRequest.current = { key: '', id: '' }
      setReply('')
      setSavedReply('')
      setConfirmReply(false)
      const leadEmail = ticket?.lead?.email
      if (!leadEmail || res.data.mailSent) setNotice(leadEmail
        ? `${leadEmail} に返信を送りました`
        : res.data.mailSent
        ? `${res.data.ticket.ticketLabel} に返信しました。登録メールにも送りました`
        : res.data.mailSkippedReason === 'no_email'
          ? `${res.data.ticket.ticketLabel} に返信しました。起票者のメールが未登録のため、管理画面の履歴だけに載ります`
          : `${res.data.ticket.ticketLabel} に返信しました。メールは送れなかったので、管理画面の履歴で伝わります`)
      await refreshAll()
      // 読み直しが前の注意を消すので、送れなかった知らせは最後に出す。
      if (leadEmail && !res.data.mailSent && generation === ticketGeneration.current) setError(`${leadEmail} に送れませんでした。相手には届いていません。「もう一度送る」を押してください`)
    } finally {
      inFlightTicketOpsRef.current.delete(lockKey)
      if (replyActionLock.current === lockToken) replyActionLock.current = null
      if (generation === ticketGeneration.current && replyActionLock.current === null) {
        setReplyActionBusy(null)
        if (stageLock.current === null) setBusy(false)
      }
    }
  }

  /* 起票の窓で落ちた欄は、その欄の真下に理由を出して移る。 */
  const createFields = useFormErrors()
  createFields.define('tenant', '契約先', () => (form.tenantId ? null : '契約先を選んでください'), { required: true })
  createFields.define('subject', '件名', () => (form.subject.trim() ? null : '件名を入れてください'), { required: true })
  createFields.define('body', '内容', () => (form.body.trim() ? null : '内容を入れてください'), { required: true })

  const create = async () => {
    if (busy || createInFlightRef.current || access !== 'writer') return
    if (createFields.submit().length > 0) { setCreateError(''); return }
    createInFlightRef.current = true
    setBusy(true)
    setCreateError('')
    try {
      const res = await opsCall(api.ops.support.create({ tenantId: form.tenantId, subject: form.subject.trim(), body: form.body.trim(), kind: form.kind, priority: form.priority }))
      if (!res.success) { setCreateError(res.error || '作れませんでした'); return }
      setCreating(false)
      setForm({ tenantId: '', subject: '', body: '', kind: 'usage', priority: 'medium' })
      setNotice(`${res.data.ticketLabel} を作りました`)
      setStage('new')
      setSelectedId(res.data.id)
      await refreshAll()
    } finally {
      createInFlightRef.current = false
      setBusy(false)
    }
  }
  const ticket = activeDetail?.ticket ?? null
  const closed = ticket?.stage === 'closed'
  /** 新規のお客さまへ送る文。確認の窓に見せた物を、そのまま送る。 */
  const outgoing = ticket?.lead && signed ? withSignature(reply, signature.text) : reply
  // 署名も本文のうち。送る時に断られないよう、入力できる長さから引く。
  const replyMax = REPLY_MAX - (outgoing === reply ? 0 : outgoing.length - reply.trimEnd().length)
  const signatureWaiting = Boolean(ticket?.lead) && !signature.value && !signature.failed
  const replyDirty = Boolean(ticket && !closed && access === 'writer' && reply !== savedReply)
  // 取得を始めた後に書き始める場合も、遅い一覧応答で返信の相手を変えない。
  selectionProtectedRef.current = ticket && (replyDirty || busy || draftSaving) ? ticket.id : null
  const leaveGuard = useUnsavedGuard({
    dirty: replyDirty,
    busy: busy || draftSaving,
    subject: '書きかけの返信',
    onDiscard: () => { setReply(savedReply) },
  })
  const changeListFilter = (current: string, next: string, change: () => void) => {
    if (current !== next) leaveGuard.guarded(change)
  }
  const cancelLeave = () => {
    leaveGuard.cancelLeave()
    // 共通検索欄の未確定入力も、適用済みの検索条件へ戻す。
    setSearchRevision((current) => current + 1)
  }
  const pick = (id: string) => {
    if (id === selectedId) return
    leaveGuard.guarded(() => { deepLink.current = null; setSelectedId(id) })
  }
  /** 続きかもしれない前のやり取りへ移る。 */
  const openFollowed = (id: string | undefined) => {
    if (id) leaveGuard.guarded(() => { deepLink.current = null; setSelectedId(id) })
  }
  const openTemplates = () => { insertAt.current = replyCaretKnown.current ? replyRef.current?.selectionStart ?? insertAt.current : reply.length; setTemplateOpen(true) }
  const insertTemplate = (body: string): boolean => {
    const point = Math.min(insertAt.current, reply.length)
    const before = reply.slice(0, point)
    const after = reply.slice(point)
    const leading = point === reply.length && before && !before.endsWith('\n') && !body.startsWith('\n') ? '\n\n' : ''
    const trailing = point === 0 && after && !after.startsWith('\n') && !body.endsWith('\n') ? '\n\n' : ''
    const next = `${before}${leading}${body}${trailing}${after}`
    if (next.length > replyMax) return false
    setReply(next)
    const nextPoint = before.length + leading.length + body.length
    insertAt.current = nextPoint
    replyCaretKnown.current = true
    requestAnimationFrame(() => { replyRef.current?.focus(); replyRef.current?.setSelectionRange(nextPoint, nextPoint) })
    return true
  }
  const proxyMenuItems = ticket?.lead ? [
    ticket.lead.spamReason
      ? { id: 'not-spam', label: '迷惑メールではない', disabled: busy || unknown, lockedReason: lock, onSelect: () => { void moveSpam() } }
      : { id: 'spam', label: '迷惑メールにする', tone: 'danger' as const, disabled: busy || unknown, lockedReason: lock, onSelect: () => { void moveSpam() } },
  ] : ticket ? [{ id: 'proxy-login', label: '代理ログイン', icon: <LogIn aria-hidden="true" />, disabled: busy || unknown, lockedReason: lock, onSelect: () => { if (access === 'writer') void impersonate(ticket.tenantId, setBusy, setError) } }] : []

  /** 迷惑の疑いへ移す・戻す。押した後に、元に戻せる。 */
  const markSpam = async (target: { id: string; ticketLabel: string }, spam: boolean, undo = false) => {
    if (busy || access !== 'writer') return
    setBusy(true)
    setError('')
    const res = await opsCall(api.ops.support.markSpam(target.id, spam))
    setBusy(false)
    if (!res.success) { setError(res.error || '移せませんでした。時間をおいて、もう一度お試しください。'); return }
    deepLink.current = null
    setSelectedId(null)
    await Promise.all([loadSummary(), loadList()])
    if (undo) return
    notifyToast(spam ? `${target.ticketLabel} を迷惑の疑いへ移しました` : `${target.ticketLabel} をお問い合わせに戻しました`,
      spam ? { actionLabel: '元に戻す', onAction: () => { void markSpam(target, false, true) } } : undefined)
  }
  const moveSpam = () => {
    if (!ticket?.lead) return
    const { id, ticketLabel, lead: { spamReason } } = ticket
    leaveGuard.guarded(() => { void markSpam({ id, ticketLabel }, !spamReason) })
  }
  /** 相手に届かなかった返信を、もう一度送る。書きかけの返信はそのまま残す。 */
  const resend = async (messageId: string) => {
    if (!ticket?.lead || busy || access !== 'writer') return
    const { id, lead: { email } } = ticket
    const generation = ticketGeneration.current
    setBusy(true)
    setError('')
    const res = await opsCall(api.ops.support.resend(id, messageId))
    if (generation !== ticketGeneration.current) return
    setBusy(false)
    await Promise.all([loadSummary(), loadList(), loadDetail(id, { keepReply: true })])
    if (generation !== ticketGeneration.current) return
    if (!res.success) setError(res.error || '送れませんでした。時間をおいて、もう一度お試しください。')
    else if (res.data.mailSent) setNotice(`${email} に返信を送りました`)
    else setError(`${email} に送れませんでした。相手には届いていません。時間をおいて、もう一度お試しください。`)
  }
  const showAudience = (key: typeof audience) => {
    if (audience !== key) leaveGuard.guarded(() => { deepLink.current = null; setSelectedId(null); setTickets([]); setStage('all'); setAudience(key) })
  }
  const spamCount = summary?.openByAudience?.spam ?? 0

  return (
    <PageFrame kind="list" boardId="P0jhqO" standalone={mobile} skeleton>
      <div className={selectedId ? styles.overviewSelected : styles.overview}>
      <PageHeading
        title="お問い合わせ"
        help="チケットを選び、返信や状態の変更を行います。"
        actions={lead ? undefined : (
          <Button variant="primary" lockedReason={lock} disabled={unknown} onClick={() => { setCreateError(''); createFields.reset(); setCreating(true) }}><Plus aria-hidden="true" />チケット作成</Button>
        )}
      />
      <div className={styles.audience} data-spam={spam ? '' : undefined}><Tabs label="お問い合わせの相手" items={([['tenant', '契約者'], ['lead', '新規のお客さま']] as const).map(([key, label]) => ({
        label, count: summary?.openByAudience?.[key], current: key === 'lead' ? lead : !lead,
        onClick: () => showAudience(key),
      }))} /></div>
      <div className={styles.band} hidden={spam}><ListPageStats><OpsSupportStats summary={summary} loading={summaryLoading && summary === null} /></ListPageStats></div>
      </div>
      {notice || summaryFailed || (error && !listFailed && !detailFailed) ? <div className={styles.notice}><PageContent layout="stats">
        {notice ? <Notice role="status" tone="success">{notice}</Notice> : null}
        {summaryFailed ? <Notice tone="danger" action={<Button onClick={retrySummary} disabled={summaryLoading} busy={summaryLoading} busyLabel="読み込んでいます…" widthReserve="idle">もう一度読み込む</Button>}>
          {summaryError ? `件数の集計を読み込めませんでした（${summaryError}）。` : '件数の集計を読み込めませんでした。通信を確認して、もう一度読み込んでください。'}
        </Notice> : null}
        {error && !listFailed && !detailFailed ? <Notice tone="danger">{error}</Notice> : null}
      </PageContent></div> : null}

      <div data-ops-support-detail={selectedId ? '' : undefined} className={`${styles.columns} ${selectedId ? styles.columnsSelected : ''}`}>
        <section aria-label="チケットの一覧" className={styles.list}>
          {spam ? <Notice tone="info" action={<Button onClick={() => showAudience('lead')}>お問い合わせに戻る</Button>}>迷惑の疑いで分けた物です。30日で自動で消えます。迷惑メールにしたアドレスから次に届いた物も、ここに入ります。</Notice> : null}
          <ListToolbarFrame layout="stacked">
            <ListToolbarSearchSlot flexible><SearchField key={searchRevision} value={q} disabled={busy || draftSaving} onChange={value => changeListFilter(q, value, () => setQ(value))} onClear={() => changeListFilter(q, '', () => setQ(''))} placeholder="チケットを探す" aria-label="チケットを探す" /></ListToolbarSearchSlot>
            <ListToolbarRow>
              <ListToolbarEnd>
                <FavoriteFiltersMenu groups={[
                  favoriteFilterChoices({ disabled: busy || draftSaving, id: 'stage', label: '状態', defaultValue: 'all', value: stage,
                    onChange: value => changeListFilter(stage, value, () => setStage(value as typeof stage)),
                    options: STAGE_CHIPS.map(c => ({ value: c.key, label: c.label, count: summary?.byStage[c.key] })),
                  }),
                  favoriteFilterChoices({ disabled: busy || draftSaving, id: 'priority', label: '優先度', defaultValue: '', value: priority,
                    onChange: value => changeListFilter(priority, value, () => setPriority(value as '' | OpsSupportPriority)), options: PRIORITY_FILTER,
                  }),
                ]} />
                <SaveErrorField names={["sort"]}><ListToolbarSort options={SORT_OPTIONS} value={sort} disabled={busy || draftSaving} onChange={value => changeListFilter(sort, value, () => setSort(value as typeof sort))} /></SaveErrorField>
              </ListToolbarEnd>
            </ListToolbarRow>
          </ListToolbarFrame>
          {listFailed && tickets.length > 0 ? (
            <Notice tone="danger" action={<Button onClick={retryList} disabled={loading} busy={loading} busyLabel="読み込んでいます…" widthReserve="idle">もう一度読み込む</Button>}>
              {listError ? `チケットの一覧を更新できませんでした（${listError}）。以前の一覧を表示しています。` : 'チケットの一覧を更新できませんでした。以前の一覧を表示しています。'}
            </Notice>
          ) : null}
          {loading && tickets.length === 0 ? (
            <ListState permissionScope="hq" kind="loading" title="チケットを読み込んでいます" />
          ) : listFailed && tickets.length === 0 ? (
            <ListState permissionScope="hq" kind="error" title="チケットを読み込めませんでした" description={listError || '通信が切れたか、サーバが応えませんでした。'} onRetry={retryList} retrying={loading} />
          ) : tickets.length === 0 ? (
            <ListState permissionScope="hq" kind="empty" title="チケットがありません" description={spam ? '迷惑の疑いで分けた物は、ここに並びます。' : lead ? '公式サイトのお問い合わせから届くと、ここに並びます。' : '契約先が管理画面の「お問い合わせ」から送ると、ここに並びます。'} />
          ) : (
            <ul className={styles.tickets} title={total === null ? undefined : `${total}件中 ${tickets.length === 0 ? 0 : 1}〜${tickets.length}件を表示`}>
              {tickets.map((t) => (
                <li key={t.id}>
                  <Card as="button" aria-current={t.id === selectedId ? 'true' : undefined} onClick={() => pick(t.id)} selected={t.id === selectedId} padding="default" layout="vertical" gap="tight">
                    <span className={styles.ticketTop}>
                      <span className={styles.ticketNo}>{t.ticketLabel}</span>
                      <span className={styles.badges}><StatusBadge tone={supportStageTone(t.stage)}>{stageLabel(t.stage, t.stageLabel)}</StatusBadge><StatusBadge tone={t.priority === 'high' ? 'danger' : t.priority === 'medium' ? 'warning' : 'info'}>{t.priorityLabel}</StatusBadge></span>
                    </span>
                    <span className={styles.ticketSubject}>{t.subject}</span>
                    <span className={styles.ticketMeta} title={`${t.staffName || emptyValue('unknown')}・${t.channelLabel}・最終のやり取り ${formatDateTime(t.lastMessageAt)}（${elapsedLabel(t.lastMessageAt)}）`}>{t.lead ? [t.lead.company, t.staffName].filter(Boolean).join('　') : t.tenantName}</span>
                    {t.lead?.unverified ? <StatusBadge tone="warning">差出人は未確認</StatusBadge> : null}
                  </Card>
                </li>
              ))}
            </ul>
          )}
          {lead && !spam && spamCount > 0 ? <Button variant="text" onClick={() => showAudience('spam')}>{`迷惑の疑いを見る（${spamCount}件）`}</Button> : null}
          {mayHaveMore && !loading ? (
            <Button onClick={() => loadMore()} disabled={moreBusy} busy={moreBusy} busyLabel="読み込んでいます…" widthReserve="idle">続きを読み込む</Button>
          ) : null}
        </section>

        <Card aria-label="内容と返信" className={styles.detail} padding="default" layout="vertical" gap="normal">
          {!ticket ? (
            (detailLoading || Boolean(selectedId && !detailFailed)) ? <ListState permissionScope="hq" kind="loading" title="内容を読み込んでいます" /> : detailFailed ? (
              <ListState permissionScope="hq" kind="error" title="内容を読み込めませんでした" description={detailError || '通信が切れたか、サーバが応えませんでした。'} onRetry={selectedId ? retryDetail : undefined} retrying={detailLoading} />
            ) : <ListState permissionScope="hq" kind="empty" title="チケットを選んでください" description="左の一覧から開きます。" />
          ) : (
            <>
              {detailFailed ? (
                <Notice tone="danger" action={selectedId ? <Button onClick={() => { if (!detailLoadingRef.current) return loadDetail(selectedId, { keepReply: true }) }} disabled={detailLoading} busy={detailLoading} busyLabel="読み込んでいます…" widthReserve="idle">もう一度読み込む</Button> : undefined}>
                  {detailError ? `最新の内容を読み込めませんでした（${detailError}）。` : '最新の内容を読み込めませんでした。'}
                </Notice>
              ) : null}
              <div className={styles.mobileTop}><Button variant="text" textTone="ink" className={styles.mobileBack} onClick={() => leaveGuard.guarded(() => setSelectedId(null))}><ChevronLeft aria-hidden="true" />お問い合わせ</Button><RowMenu label="その他の操作" appearance="outlined" className={styles.outlinedMore} items={proxyMenuItems} /></div>
              <div className={styles.detailTitleRow}><CardHeader size="content" title={<TruncatedText value={`${ticket.ticketLabel} ${ticket.subject}`} />} /></div>
              <div className={styles.detailControls}>
                <div className={styles.statusWrap}><Button variant="text" data-stage={ticket.stage} className={styles.statusButton} aria-label="状態を変更" aria-expanded={stageOpen} disabled={busy || unknown || access !== 'writer'} title={lock} onClick={() => setStageOpen((value) => !value)}><StatusBadge tone={supportStageTone(ticket.stage)}>{stageLabel(ticket.stage, ticket.stageLabel)}</StatusBadge><span aria-hidden="true">⌄</span></Button>
                  {stageOpen ? <div className={styles.actionMenu}>{(ticket.stage === 'resolved' || ticket.stage === 'closed' ? [{ value: 'in_progress' as const, label: '対応中に戻す' }] : [{ value: 'resolved' as const, label: '解決する' }, { value: 'closed' as const, label: 'クローズする' }]).map((item) => <Button variant="text" textTone="ink" key={item.value} disabled={busy} onClick={() => { setStageOpen(false); return changeStage(item.value) }}>{item.label}</Button>)}</div> : null}
                </div>
                <span className={styles.prioritySelect}>
                  <SaveErrorField names={["priority","ticket.priority"]}><Select size="page-size" aria-label="優先度を変える" lockedReason={lock} disabled={unknown} value={ticket.priority} onChange={(value) => void changePriority(value as OpsSupportPriority)} options={PRIORITY_OPTIONS} /></SaveErrorField>
                </span>
                {ticket.lead ? null : <Button variant="secondary" className={styles.contractLink} href={tenantDetailHref(ticket.tenantId)}><Building2 aria-hidden="true" />契約先を開く</Button>}
                <div className={styles.moreWrap}><RowMenu label="その他の操作" appearance="outlined" className={styles.outlinedMore} items={proxyMenuItems} /></div>
              </div>
              {ticket.lead?.spamReason ? <Notice tone="warn" action={<Button lockedReason={lock} disabled={busy || unknown} onClick={() => moveSpam()}>迷惑メールではない</Button>}>{`迷惑の疑いで分けました。理由：${ticket.lead.spamReason}。${ticket.replyCount ? '' : '相手には何も送っていません。'}返信するには［迷惑メールではない］を押してください。${ticket.lead.unverified ? 'お問い合わせに戻します。' : 'お問い合わせに戻し、受け付けのメールを送ります。'}`}</Notice> : null}
              {ticket.lead?.unverified && !ticket.lead.spamReason ? <Notice tone="warn" action={ticket.lead.follows ? <Button onClick={() => openFollowed(ticket.lead?.follows?.id)}>前のやり取りを開く</Button> : undefined}>{`${ticket.lead.follows ? `${ticket.lead.follows.ticketLabel} の続きかもしれません。` : ''}差出人が本物か確かめられないメールです。契約の内容や個人の情報は、本人と確かめてから答えてください。${ticket.replyCount ? '' : '受け付けのメールは送っていません。'}`}</Notice> : null}
              {ticket.lead ? <dl className={styles.leadFacts}>
                {([['会社名・店名', ticket.lead.company], ['お名前', ticket.staffName], ['メール', ticket.lead.email], ['内容', ticket.kindLabel], ['きっかけ', ticket.lead.source]] as const)
                  .map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || '—'}</dd></div>)}
              </dl> : null}
              <ol className={styles.messages} aria-label="やり取り">
                <Message mine={false} at={ticket.createdAt} author={`${ticket.staffName || ticket.tenantName}${ticket.lead ? `・${ticket.channelLabel}` : ''}（${shortDateTime(ticket.createdAt)}）`} body={ticket.body} attachments={ticket.attachments} />
                {activeDetail?.messages.map((m) => (
                  <Message
                    key={m.id}
                    mine={m.authorKind === 'ops'}
                    at={m.createdAt}
                    author={`${m.authorKind === 'ops' ? `運営 ${m.authorName}` : m.authorName}（${shortDateTime(m.createdAt)}）`}
                    body={m.body}
                    attachments={m.attachments}
                    from={ticket.lead ? 'お客さまから' : undefined}
                    failed={m.failed ? <Notice tone="danger" action={<Button lockedReason={lock} disabled={busy || unknown} onClick={() => { void resend(m.id) }}>もう一度送る</Button>}>{m.unconfirmed ? 'この返信が届いたか、確かめられませんでした。もう一度送ると、2通届くことがあります。' : 'この返信は、相手に届いていません。'}</Notice> : undefined}
                  />
                ))}
              </ol>

              {ticket.lead?.spamReason ? null : (
                <>
                  <div className={styles.draft}>
                    <div className={styles.replyHeading}><strong>{ticket.lead ? `返信（${ticket.lead.replyFrom} から ${ticket.lead.email} へ）` : '返信'}</strong><Button variant="secondary" lockedReason={lock} disabled={busy || unknown || closed} onClick={openTemplates}><FileText aria-hidden="true" />テンプレート引用</Button></div>
                    <SaveErrorField names={["reply","body"]}><TextArea
                      ref={replyRef}
                      className={styles.replyBox}
                      rows={10}
                      value={reply}
                      onChange={(e) => { setReply(e.target.value); insertAt.current = e.currentTarget.selectionStart; replyCaretKnown.current = true }}
                      onSelect={(e) => { insertAt.current = e.currentTarget.selectionStart; replyCaretKnown.current = true }}
                      placeholder={mobile ? '返信文を入力してください。' : '返信文を入力してください。引用した内容はここで編集できます。'}
                      aria-label="返信"
                      disabled={closed || access !== 'writer'}
                      maxLength={replyMax}
                    /></SaveErrorField>
                    {ticket.lead && !closed ? <ReplySignature signature={signature} attached={signed} onAttachedChange={setSigned} disabled={busy || unknown || Boolean(lock)} lockedReason={lock} /> : null}
                  </div>
                  <StickyBar presentation="support-reply" actions={<>
                    <Button variant="text" textTone="quiet" lockedReason={lock} onClick={() => saveDraft()} disabled={busy || unknown || draftSaving || closed} busy={draftSaving}>下書き保存</Button>
                    <SaveErrorField names={["replyStage","nextStage","reply_stage"]}><Select aria-label="送信後の状態" label="送信後" size="content" lockedReason={lock} value={replyStage} onChange={value => setReplyStage(value as OpsSupportStage)} disabled={busy || unknown || closed} options={STAGE_CHIPS.filter(item => item.key !== 'all').map(item => ({ value: item.key, label: item.label }))} /></SaveErrorField>
                    <span className={styles.sendSurface}><Button variant={busy || unknown || closed || signatureWaiting || !reply.trim() ? 'secondary' : 'primary'} fullWidth lockedReason={lock} onClick={() => { setError(''); setConfirmReply(true) }} disabled={busy || unknown || closed || signatureWaiting || !reply.trim()}><Send aria-hidden="true" />返信する</Button></span>
                  </>} />
                </>
              )}
            </>
          )}
        </Card>
      </div>

      <Dialog
        open={creating}
        contentLayout="form"
        designWidth={960}
        designTop={160}
        title="チケット作成"
        confirmLabel="作成する"
        cancelLabel="キャンセル"
        confirmIcon={<Plus size={16} aria-hidden="true" />}
        busy={busy}
        error={createError || undefined}
        designNode="Izau1"
        onConfirm={() => create()}
        onCancel={() => { if (!busy) setCreating(false) }}
      >
        <DialogColumns summary={<DialogFormRow>
          {tenantsError ? (
            <Notice tone="danger" action={<Button onClick={retryTenants} disabled={tenantsLoading} busy={tenantsLoading} busyLabel="読み込んでいます…" widthReserve="idle">もう一度読み込む</Button>}>
              {tenantsError.includes('契約先') ? tenantsError : `契約先の一覧を読み込めませんでした（${tenantsError}）`}
            </Notice>
          ) : null}
          <div className={styles.field}>
            <span className={styles.smallLabel}>契約先</span>
            <div className={styles.fullSelect} {...createFields.bind('tenant')}>
              <SaveErrorField names={["tenantId", "form.tenantId", "tenant_id", "form.tenant_id"]}><EntitySelect size="full" aria-label="契約先" error={createFields.error('tenant') ?? undefined} value={form.tenantId} onChange={(value) => setForm((f) => ({ ...f, tenantId: value }))} options={[{ value: '', label: '契約先を選ぶ' }, ...tenants.map((t) => ({ ...entityOptionMetadata(t), value: t.id, label: t.name }))]} /></SaveErrorField>
            </div>
            <FieldError id="sup-tenant-error">{createFields.error('tenant')}</FieldError>
          </div>
          <div className={styles.pair}>
            <div className={styles.field}>
              <span className={styles.smallLabel}>種類</span>
              <div className={styles.fullSelect}>
                <SaveErrorField names={["kind", "form.kind"]}><Select size="full" aria-label="種類" value={form.kind} onChange={(value) => setForm((f) => ({ ...f, kind: value }))} options={KIND_OPTIONS} /></SaveErrorField>
              </div>
            </div>
            <div className={styles.field}>
              <span className={styles.smallLabel}>優先度</span>
              <div className={styles.fullSelect}>
                <SaveErrorField names={["priority", "form.priority"]}><Select size="full" aria-label="優先度" value={form.priority} onChange={(value) => setForm((f) => ({ ...f, priority: value as OpsSupportPriority }))} options={PRIORITY_OPTIONS} /></SaveErrorField>
              </div>
            </div>
          </div>
          <div className={styles.field}><Field label="件名" htmlFor="sup-subject" requirement={createFields.requirement('subject')}><SaveErrorField names={["subject", "form.subject"]}><TextField {...createFields.bind('subject')} id="sup-subject" invalid={createFields.invalid('subject')} aria-describedby={createFields.invalid('subject') ? 'sup-subject-error' : undefined} value={form.subject} onChange={(e) => setForm((f) => ({ ...f, subject: e.target.value }))} placeholder="例：電話で受けた配信の相談" maxLength={120} aria-label="件名" /></SaveErrorField>
            <FieldError id="sup-subject-error">{createFields.error('subject')}</FieldError></Field></div>
          <Notice tone="info">電話や LINE で受けた相談をチケットとして登録します。相手にはメールは届きません。</Notice>
        </DialogFormRow>}>
          <DialogFormRow>
            <div className={styles.field}><Field label="内容" htmlFor="sup-body" requirement={createFields.requirement('body')}><SaveErrorField names={["body", "form.body"]}><TextArea {...createFields.bind('body')} id="sup-body" invalid={createFields.invalid('body')} aria-describedby={createFields.invalid('body') ? 'sup-body-error' : undefined} className={styles.createBody} value={form.body} onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))} placeholder="相手から聞いた内容をそのまま書きます" maxLength={4000} aria-label="内容" /></SaveErrorField>
              <FieldError id="sup-body-error">{createFields.error('body')}</FieldError></Field></div>
          </DialogFormRow>
        </DialogColumns>
      </Dialog>

      {ticket ? (
        <Dialog
          open={confirmReply}
          title="この返事を送りますか？"
          busy={Boolean(replyActionBusy)}
          error={error || undefined}
          designNode="GgP2d"
          /* 絵 ：幅 600・窓の上 202（本文の長さで上下しない）。 */
          designWidth={600}
          designTop={202}
          onCancel={() => { if (!busy) setConfirmReply(false) }}
          footer={(
            <DialogActions leadingAction={ticket.lead ? undefined : <Button variant="danger" onClick={() => clearDraftFromConfirm()} disabled={busy} busy={replyActionBusy === 'clear'} busyLabel="削除しています…" widthReserve="idle">下書きを削除する</Button>}>
              <Button onClick={() => { if (!busy) setConfirmReply(false) }} disabled={busy}>戻って直す</Button>
              <Button variant="primary" onClick={() => send()} disabled={busy} busy={replyActionBusy === 'send'} busyLabel="送信中…" widthReserve="idle"><Send aria-hidden="true" />送信する</Button>
            </DialogActions>
          )}
        >
          <div className={parts.dialogBody}>
            <OperationTargetSummary accounts={[]} />
            <dl className={styles.facts}>
              <div className={styles.fact}><dt>宛先</dt><dd>{ticket.lead ? `${withHonorific([ticket.lead.company, ticket.staffName].filter(Boolean).join(' '), '様')}（${ticket.lead.email}）` : `${ticket.tenantName}（担当：${ticket.staffName || emptyValue('unknown')}）・${ticket.channelLabel}`}</dd></div>
              {ticket.lead ? <div className={styles.fact}><dt>差出人</dt><dd>{`musubo（${ticket.lead.replyFrom}）`}</dd></div> : null}
              <div className={styles.fact}><dt>状態</dt><dd>{`${stageLabel(ticket.stage, ticket.stageLabel)} → ${STAGE_CHIPS.find(item => item.key === replyStage)?.label ?? replyStage}（送ったあと）`}</dd></div>
              <div className={styles.fact}><dt>優先度</dt><dd>{ticket.priorityLabel}</dd></div>
            </dl>
            <p className={styles.confirmBody}>{outgoing}</p>
          </div>
        </Dialog>
      ) : null}
      <SupportTemplatePicker open={templateOpen} onClose={() => setTemplateOpen(false)} onInsert={insertTemplate} writable={access === 'writer'} />
      <UnsavedLeaveDialog open={leaveGuard.leaveTarget !== null} subject="書きかけの返信" busy={busy || draftSaving} onConfirm={leaveGuard.confirmLeave} onCancel={cancelLeave} />
    </PageFrame>
  )
}

async function impersonate(tenantId: string, setBusy: (v: boolean) => void, setError: (v: string) => void) {
  setBusy(true)
  const res = await opsCall(api.ops.impersonation.start(tenantId))
  setBusy(false)
  if (!res.success) { setError(res.error || '代理ログインを始められませんでした'); return }
  window.location.assign('/hq')
}

function Message({ mine, author, body, attachments, at, from = '契約先から', failed }: { from?: string; failed?: ReactNode; mine: boolean; author: string; body: string; at: string; attachments: Array<{ key: string; url: string; name: string }> }) {
  return (
    <li className={`${styles.message} ${mine ? styles.messageMine : ''}`}>
      <span className={styles.messageAuthor} title={formatDateTime(at)}>{author}</span>
      <p className={styles.messageBody}>{body}</p>
      {attachments.length > 0 ? (
        <span className={styles.attachments}>
          {attachments.map((a) => (
            <TextLink external key={a.key} href={a.url}   className={parts.textLink}>
              <Paperclip aria-hidden="true" />{`${a.name}（${mine ? '運営から' : from}）`}
            </TextLink>
          ))}
        </span>
      ) : null}
      {failed}
    </li>
  )
}
