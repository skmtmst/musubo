'use client'

import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { canEditFeature } from '@/lib/staff-capability'
import { scrollMotion } from '@/components/shared/overlay-utils'
import { flushListUrlState, useListUrlValue } from '@/components/shared/list-url-state';
import { SaveConflictBand, SaveConflictCompareDialog, useSaveConflict } from '@/components/shared/save-conflict';
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { notifySaved, notifyToast } from '@/components/shared/toast';
import { useSearchParams } from 'next/navigation';


import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Check, Gift, ImageIcon, Minus, Plus, QrCode, Stamp } from 'lucide-react';
import { VISIT_STAMP_DEFAULT_COLOR, VISIT_STAMP_TIERS, VISIT_STAMP_TIER_LABELS, visitStampDarkInk } from '@line-crm/shared';
import type { VisitStampCard, VisitStampEntryPage, VisitStampMultiplier, VisitStampReward, VisitStampSettings } from '@line-crm/shared';
import { PageFrame, PageHeading } from '@/components/templates/page-frame';
import { DetailColumns } from '@/components/templates/detail-columns';
import { StaffQr, StorefrontQr } from './qr'
import tpl from '@/components/templates/page-templates.module.css'
import Card from '@/components/shared/card'
import Button from '@/components/shared/button'
import MediaSlot from '@/components/shared/media-slot'
import ColorWell from '@/components/shared/color-well'
import Combobox from '@/components/shared/combobox'
import HelpTip from '@/components/shared/help-tip'
import { FieldError, Field } from '@/components/shared/form-controls';
import IconButton from '@/components/shared/icon-button'
import ListState, { ListEmptyMessage } from '@/components/shared/list-state'
import Pagination from '@/components/shared/pagination'
import { ListToolbarRow, ListToolbarEnd } from '@/components/shared/list-toolbar'
import Radio from '@/components/shared/radio'
import { RowActions } from '@/components/shared/row-actions';
import Select from '@/components/shared/select'
import StatusBadge from '@/components/shared/status-badge'
import StickyBar from '@/components/shared/sticky-bar'
import { FormSaveStatus } from '@/components/shared/form-save-status'
import { Tabs } from '@/components/shared/tabs';
import { DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table';
import { TextArea, TextField } from '@/components/shared/text-field';
import { usePageTitle } from '@/components/shell/page-chrome';
import { useAccount } from '@/contexts/account-context';
import { api, describeSaveFailure } from '@/lib/api';
import { canManageRole, useStaffRole } from '@/lib/staff-role';
import { canViewFeature } from '@/lib/staff-capability'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard';
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog';
import { visitStampMilestoneApi, visitStampsApi } from '@/lib/visit-stamps-api';
import { MANUAL_REASONS, STACKING_ORDERS, type ManualReason, defaultSettings, previewExpiry, friendLabel, friendNames, historyRows, pendingLegacyOperations, manualReasonText, multiplierDetail, multiplierName, previewSlots, rankDetail, rewardNote, settingsIssue, settingsRangeIssues, type StampSettingField, shortDateTime, slotCount, sortedRewards, stackedCap, withSlotCount } from './display';
import { BonusDialog, MultiplierDialog, PhotoDialog, RankDialog, ReasonDialog, RewardDialog } from './dialogs';
import { storeStampCard } from './store-card'
import { TierTabs, UpgradeAfterGoals, choosesNextTier, isTierCard, nextTierInput, tierChain } from './tiers'
import { StampPlaces } from './stamp-places'
import { CurrentCard } from './current-card'
import { HeldOperationNotice, MilestoneCurrentCard, pendingOperationId } from './milestone-current-card'
import { holdStampOperation, keyFor, readHeldStampOperations, releaseStampOperation, subscribeHeldStampOperations, type HeldStampOperation, type StampOperationKey } from './held-operation-memory'
import { withHonorific } from '@line-crm/shared'
import HistoryTable from './history-table'
import { LegacyCorrectionDialog } from './milestone-dialogs'
import type { HistoryRow } from './display'
import styles from './visit-stamps.module.css'
import { formatNumber as polishFormatNumber } from '@/lib/format';
import TruncatedText from '@/components/shared/truncated-text'
import { withPermissionFailure } from '@/components/shared/api-error-message';
import { emptyValue } from '@/components/shared/empty-value';
import NumberInput from '@/components/shared/number-field'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors';
import ImageFrame from '@/components/shared/image-frame'
import LinePreview from '@/components/shared/line-preview'
import { DelayedSkeleton, Skeleton } from '@/components/shared/skeleton'
import PreviewLauncher from '@/components/templates/preview-launcher'
import { PreviewAside } from '@/components/templates/preview-visibility'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select';
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import { cardCreateKey, classifyReply, forgetCardCreateKey, readUnsettledWrite, settleCardCreateKey, replyUnsettledWrite, startUnsettledWrite, subscribeUnsettledWrites, type UnsettledKind, type UnsettledWrite } from './unsettled-writes'
import { CardSaveNotice, UnsettledNotice, reloadPage, type CardSaveState } from './unsettled-notice'
import Toggle from '@/components/shared/toggle'

/*
 * ★V8 来店スタンプ（G-8a〜a3）。マイル（オンライン・特定の動き）とは別のスタンプカード。
 *
 * 共通のタブでカードの設定／紙のカードの移行／記録を切り替える。
 * 記録は左、店で手入力は右。設定の下書きはタブを切り替えても保持する。
 * ①② は下書きで、下の帯の［保存する］でまとめて保存する。③・店で手入力・④の取り消しは、その場で口を呼ぶ。
 * 呼ぶ口は visit-stamps-api だけ。動き・権限は BEHAVIOR.md。
 */

type PaperRow = { id: string; card_id?: string; line_account_id?: string | null; friend_id: string; photo_url: string; stamps: number; status: string; created_at?: string }
type FriendLite = { id: string; displayName?: string | null; metadata?: Record<string, unknown> | null }

const SLOT_OPTIONS = [5, 6, 8, 10, 12, 15, 20, 30].map((n) => ({ value: String(n), label: `${n} 個` }))
const EXPIRY_OPTIONS = Array.from({ length: 120 }, (_, i) => ({ value: String(i + 1), label: `${i + 1}か月` }))
const REMINDER_OPTIONS = [
  { value: 'day_before', label: '前日' }, { value: 'three_days_before', label: '3日前' }, { value: 'week_before', label: '1週間前' },
  { value: 'two_weeks_before', label: '2週間前' }, { value: 'month_before', label: '1か月前' }, { value: 'none', label: '知らせない' },
]
const CAP_OPTIONS = [1, 2, 3, 4, 5, 6, 8, 10, 20].map((n) => ({ value: String(n), label: `1回 ${n} 個まで` }))
const STAMP_TABS = [
  { key: 'settings', label: 'カードの設定', board: 'fpPlW' },
  { key: 'paper', label: '紙のカードの移行', board: 'byCFU' },
  { key: 'history', label: '押した・使った記録', board: 'NVN1Y' },
] as const

/* 口の日本語の理由があればそれ。英語の内部文（API error など）は出さず、運用者の言葉にする。 */
const message = (caught: unknown, fallback: string) => {
  const text = withPermissionFailure(caught, describeSaveFailure(caught), 'store')
  return /[ぁ-んァ-ヶ一-龠]/u.test(text) ? text : fallback
}

/** 紙のカードの写真の ID（非公開の置き場の URL の末尾）。公開の https の古い写真は null。 */
export function paperPhotoId(url: string): string | null {
  const hit = /\/paper-photos\/([^/?#]+)/.exec(url)
  return hit ? decodeURIComponent(hit[1]) : null
}

/** 写真を担当店舗の権限で読んで、画面で見られる URL にする（非公開の写真）。古い公開の URL はそのまま。 */
function usePhotoUrl(accountId: string | null, url: string | null | undefined): string | null {
  const [objectUrl, setObjectUrl] = useState<string | null>(null)
  const id = url ? paperPhotoId(url) : null
  useEffect(() => {
    if (!accountId || !id) { setObjectUrl(null); return }
    let live = true
    let made: string | null = null
    void visitStampsApi.paperPhoto(accountId, id)
      .then((blob) => { if (!live) return; made = URL.createObjectURL(blob); setObjectUrl(made) })
      .catch(() => { if (live) setObjectUrl(null) })
    return () => { live = false; if (made) URL.revokeObjectURL(made) }
  }, [accountId, id])
  if (!url) return null
  return id ? objectUrl : /^https:\/\//.test(url) ? url : null
}

function PaperThumb({ accountId, url }: { accountId: string | null; url: string }) {
  const src = usePhotoUrl(accountId, url)
  return src ? <img width={96} height={96} src={src} alt="" /> : <ImageIcon size={16} aria-hidden="true" />
}
const newRequestId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `req-${Date.now()}-${Math.random().toString(36).slice(2)}`)

function SectionTitle({ children, help, extra }: { children: string; help: string; extra?: React.ReactNode }) {
  return (
    <div className={styles.sectionHead}>
      <h3 className={styles.sectionTitle}>{children}</h3>
      <HelpTip label={`${children}の説明`}>{help}</HelpTip>
      {extra ? <><span className={styles.grow} aria-hidden="true" />{extra}</> : null}
    </div>
  )
}

function VisitStampsScreen() {
  const saveErrors = useSaveFormErrors()

  const router = useRouter()
  const params = useSearchParams()
  const rawTab = params.get('tab')
  const requestedTab = STAMP_TABS.find(t => t.key === rawTab)?.key ?? (params.get('friend') && !rawTab ? 'history' : 'settings')
  const selectTab = (key: typeof STAMP_TABS[number]['key']) => {
    flushListUrlState()
    const url = new URL(window.location.href)
    url.searchParams.set('tab', key)
    router.replace(`${url.pathname}${url.search}${url.hash}`, { scroll: false })
  }
  usePageTitle('来店スタンプ')
  const [qrOpen,setQrOpen]=useState(false)
  const { selectedAccountId, accounts } = useAccount()
  const role = useStaffRole()
  /* カードの設定は管理者、押印と承認はスタンプの編集権限。権限が無い人には理由つきの押せない形で残す。 */
  const canManage = canManageRole(role)
  const canStamp = canEditFeature('/visit-stamps', role)
  const stampLock = usePermissionLockReason(canStamp)
  /* 返却分を今のカードへ移すのはオーナーと管理者だけ（使うのは店員も可）。 */
  const transferLock = usePermissionLockReason(canManage, 'manager')
  const confirmScope = useRef({ selectedAccountId, role, epoch: 0 })
  if (confirmScope.current.selectedAccountId !== selectedAccountId || confirmScope.current.role !== role) confirmScope.current = { selectedAccountId, role, epoch: confirmScope.current.epoch + 1 }
  /*
   * 画面は店ごとに新しく作る（VisitStampsForStore の key）。前の店の画面は外れるので、遅い返事や続きの読み込みは今の店の画面の状態に書けない。
   * 画面の外へ出る物（知らせ・誤りの窓・記録とカードの読み込み）は、この共通の口を通す。送った時の画面・店・世代（replyScope）を操作の最初に固定し、
   * await の後の読み込みにも同じ物を渡す。今と同じ時だけ apply する。
   * 控え（受け付け中の操作）は店ごとの記録なので、返事が遅れても送った店の分として書く・消す（画面は変わった知らせで今の店の控えを読む）。
   */
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  type ReplyScope = { readonly epoch: number; readonly accountId: string | null }
  const replyScope = (): ReplyScope => ({ epoch: confirmScope.current.epoch, accountId: confirmScope.current.selectedAccountId ?? null })
  const inScope = (scope: ReplyScope) => mounted.current && scope.epoch === confirmScope.current.epoch && scope.accountId === (confirmScope.current.selectedAccountId ?? null)
  const applyInScope = (scope: ReplyScope, apply: () => void) => { if (inScope(scope)) apply() }

  const [cards, setCards] = useState<VisitStampCard[] | null>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  useEffect(()=>setQrOpen(false),[selectedAccountId])
  /* この店が「押せる店」に入っているカードだけを、この店のカードとして出す（お客さまの画面と同じ。無ければ未作成）。 */
  const card = useMemo(() => storeStampCard(cards ?? [], selectedAccountId), [cards, selectedAccountId])
  /* カードの種類（ノーマル・シルバー・ゴールド）。設定はタブで選んだ種類のカードを直す。 */
  const chain = useMemo(() => tierChain(cards ?? [], card), [cards, card])
  const [tierIndex, setTierIndex] = useState(0)
  useEffect(() => { setTierIndex(0) }, [selectedAccountId])
  const tierAt = Math.min(tierIndex, Math.max(chain.length - 1, 0))
  const editCard = chain[tierAt] ?? card

  const [name, setName] = useState('')
  const [settings, setSettings] = useState<VisitStampSettings>(defaultSettings)
  const [accountIds, setAccountIds] = useState<string[]>([])
  const [draftReady, setDraftReady] = useState(false)
  const [initialDraft, setInitialDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const draftAccess = useRef({ saving: false, canManage })
  draftAccess.current.canManage = canManage
  const allowDraftEdit = () => draftAccess.current.canManage && !draftAccess.current.saving
  const [slotConfirmation, setSlotConfirmation] = useState<string | null>(null)
  useEffect(() => { setSlotConfirmation(null) }, [selectedAccountId])
  const [imageBusy, setImageBusy] = useState(false)
  const [issue, setIssue] = useState<{ field: StampSettingField; message: string } | null>(null)
  const rangeIssues = settingsRangeIssues(settings)
  const fieldMessage = (field: StampSettingField) => field === 'receiptBonus' || field === 'intervalHours' ? rangeIssues[field] ?? (issue?.field === field ? issue.message : undefined) : issue?.field === field ? issue.message : undefined
  const fieldProps = (field: StampSettingField) => ({ id: `stamp-${field}`, invalid: Boolean(fieldMessage(field)), 'aria-describedby': fieldMessage(field) ? `stamp-${field}-error` : undefined })
  const fieldError = (field: StampSettingField) => <FieldError id={`stamp-${field}-error`}>{fieldMessage(field) ?? null}</FieldError>
  useEffect(() => {
    if (!issue) return
    const input = document.getElementById(`stamp-${issue.field}`)
    input?.focus()
    input?.scrollIntoView?.({ block: 'center', behavior: scrollMotion() })
  }, [issue])
  const uploadImage = async (file: File) => {
    if (!allowDraftEdit()) return
    if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 3 * 1024 * 1024 || !file.size) { notifyToast('背景画像はJPG・PNG、3MBまでです。', { tone: 'error' }); return }
    const scope = replyScope()
    setImageBusy(true)
    try { const res = await api.uploads.image(file); if (!res.success) throw new Error('背景画像を預けられませんでした。'); applyInScope(scope, () => { if (allowDraftEdit()) setSettings(s => ({ ...s, backgroundImageUrl: res.data.url })) }) }
    catch (e) {
      applyInScope(scope, () => { const fieldFailure = saveErrors.capture(e); if (!fieldFailure) notifyToast(message(e, '背景画像を預けられませんでした。'), { tone: 'error' }) }) }
    finally { setImageBusy(false) }
  }

  const resetDraft = useCallback((c: VisitStampCard | null) => {
    setIssue(null)
    const next = { name: c?.name ?? '来店スタンプカード', settings: c?.settings ?? defaultSettings(), accountIds: c?.accountIds ?? (selectedAccountId ? [selectedAccountId] : []) }
    setName(next.name)
    setSettings(next.settings)
    setAccountIds(next.accountIds)
    setInitialDraft(JSON.stringify(next))
    setDraftReady(true)
  }, [selectedAccountId])

  /*
   * カード一覧の読み込み。権限が決まると（role が変わると）必ずもう1回読む。権限を待つ間に届いた返事も捨てずに出し、
   * 同じ画面の読み込みどうしは番号で比べて、後から始めた読み込みの結果を古い返事で上書きしない。読み込み中のまま止まらない。
   */
  const cardsRequest = useRef(0)
  const cardsShown = useRef(0)
  const loadCards = useCallback(async (scope: ReplyScope = replyScope()): Promise<boolean> => {
    if (!inScope(scope)) return false
    const request = ++cardsRequest.current
    // 成功も失敗も番号で比べ、後から始めた読み込みの結果を、古い成功・古い失敗で消さない。
    const fresh = () => mounted.current && request > cardsShown.current
    try {
      const res = await visitStampsApi.cards()
      if (!Array.isArray(res.data)) throw new Error('カード一覧を読み込めませんでした。')
      // 一覧に新しいカードの鍵の id が載っていれば、作れたと分かったので鍵を捨てる。
      if (scope.accountId) settleCardCreateKey(scope.accountId, res.data.map(c => c.id))
      if (!fresh()) return true
      cardsShown.current = request
      setCards(res.data); setLoadError(null)
      return true
    } catch (caught) {
      if (!fresh()) return false
      cardsShown.current = request
      const fieldFailure = saveErrors.capture(caught)
      if (!fieldFailure) setLoadError(caught)
      return false
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- replyScope・inScope は ref だけを読む。role が変わったらもう1回読む
  }, [saveErrors, role])
  useEffect(() => { setDraftReady(false) }, [selectedAccountId])
  useEffect(() => { void loadCards() }, [loadCards])
  useEffect(() => { if (cards) resetDraft(editCard) }, [cards, editCard, resetDraft])

  const dirty = useMemo(() => {
    // 一覧の読込完了までは初期値が空で、比較対象のカードもまだ無い。読込中に
    // 「保存していない変更」を出さない。
    if (!cards || !draftReady) return false
    const base = editCard ? { name: editCard.name, settings: editCard.settings, accountIds: editCard.accountIds } : null
    return !base || JSON.stringify(base) !== JSON.stringify({ name, settings, accountIds })
  }, [cards, draftReady, editCard, name, settings, accountIds])

  const hasUnsavedChanges = !!cards && draftReady && initialDraft !== null && initialDraft !== JSON.stringify({ name, settings, accountIds })

  /* ①② の下書きを保存せずに離れるときは確かめる（保存できる人だけ。閲覧のみは変えられない）。 */
  const { leaveTarget, confirmLeave, cancelLeave } = useUnsavedGuard({
    dirty: canManage && hasUnsavedChanges,
    busy: saving,
    samePage: destination => destination.pathname === '/visit-stamps',
  })

  const saveConflict = useSaveConflict<VisitStampCard>({
    contextKey: JSON.stringify([selectedAccountId, editCard?.id]),
    fetchLatest: async () => {
      if (!editCard) return null
      const response = await visitStampsApi.cards()
      return response.data.find(next => next.id === editCard.id) ?? null
    },
    reload: async () => {
      const response = await visitStampsApi.cards()
      setCards(response.data)
      resetDraft(response.data.find(next => next.id === editCard?.id) ?? null)
      saveConflict.clear()
    },
  })

  /* カードの設定の保存の後の帯。unknown・unread＝［画面を読み直す］だけ（保存を止める）、created＝同じ鍵のカードがすでにあった。 */
  const [cardSave, setCardSave] = useState<CardSaveState | null>(null)

  const save = async () => {
    if (!allowDraftEdit() || imageBusy) return
    const problem = settingsIssue(name, settings) ?? (settings.completion === 'next_card' && !choosesNextTier(settings, nextTierId) && !nextCards.some(c => c.id === settings.nextCardId) ? { field: 'nextCardId' as const, message: '同じ店舗の有効な次のカードを選んでください。' } : null)
    if (problem) { setIssue(problem); return }
    setIssue(null)
    if (!accountIds.length) { notifyToast('③ 店で押すときで、押せる店を1つ以上選んでください。', { tone: 'error' }); return }
    if (!selectedAccountId) return
    setCardSave(null)
    /* 「次の種類にする」で次の種類のカードがまだ無ければ、今の設定を写して作り、つなぐ（サーバーが1回で両方を書く。元カードがあればその版を条件にする）。 */
    const upcoming = VISIT_STAMP_TIERS[tierAt + 1]
    const nextTier = upcoming && settings.tier && settings.completion === 'next_card' && !settings.nextCardId
      ? { ...nextTierInput(name, settings, upcoming), accountIds, active: true, expectedVersion: 0 } : null
    const scope = replyScope()
    const accountId = selectedAccountId
    draftAccess.current.saving = true
    setSaving(true)
    try {
      const body = { name: name.trim(), accountIds, settings, active: editCard?.active ?? true, expectedVersion: editCard?.version ?? 0 }
      let alreadyThere = false
      if (editCard && nextTier) {
        savedNextTier(await visitStampsApi.nextTier(editCard.id, { card: body, next: nextTier }), editCard.id)
      } else if (editCard) {
        savedCard(await visitStampsApi.save(editCard.id, body))
      } else {
        // 新しいカードは店ごとの送信の鍵を付ける。同じ鍵ならサーバーは作らずに今の内容を返す。
        const res = await visitStampsApi.create({ ...body, requestId: cardCreateKey(accountId, newRequestId), ...(nextTier ? { next: nextTier } : {}) })
        savedCard(res)
        alreadyThere = res.alreadyCreated === true && res.sameInput !== true
      }
      if (!inScope(scope)) return
      saveConflict.clear()
      if (!alreadyThere) notifySaved('来店スタンプの設定を保存しました。')
      // 一覧を読み終えるまで「保存中」のまま（保存を押せない）。読めなければ［画面を読み直す］だけ。
      const read = await loadCards(scope)
      applyInScope(scope, () => setCardSave(read ? (alreadyThere ? 'created' : null) : 'unread'))
    } catch (caught) {
      applyInScope(scope, () => {
        if (caught === SAVE_UNSETTLED || classifyReply(caught) === 'unknown') { setCardSave('unknown'); return }
        const fieldFailure = saveErrors.capture(caught)
        const conflict = (caught as { status?: number })?.status === 409
        if (conflict) saveConflict.mark()
        else if (!fieldFailure) notifyToast(message(caught, '保存できませんでした。'), { tone: 'error' })
      })
    } finally { draftAccess.current.saving = false; setSaving(false) }
  }

  /* ── 友だち・担当者の名前 ── */
  const [friends, setFriends] = useState<FriendLite[]>([])
  const [friendCache, setFriendCache] = useState<Record<string, FriendLite>>({})
  const [staff, setStaff] = useState<Array<{ id: string; name: string; role: string }>>([])
  useEffect(() => {
    if (!selectedAccountId) return
    let live = true
    void api.friends.list({ accountId: selectedAccountId, limit: 200, includeTags: false })
      .then((res) => { if (live && res.success) setFriends(res.data.items as FriendLite[]) })
      .catch(() => {})
    return () => { live = false }
  }, [selectedAccountId])
  useEffect(() => {
    let live = true
    void api.staff.list().then((res) => { if (live && res.success) setStaff(res.data.map((s) => ({ id: s.id, name: s.name, role: s.role }))) }).catch(() => {})
    return () => { live = false }
  }, [])
  const staffName = useCallback((id: string) => staff.find((s) => s.id === id)?.name, [staff])
  const friendById = useCallback((id: string): FriendLite | undefined => friends.find((f) => f.id === id) ?? friendCache[id], [friendCache, friends])

  /* ── ③ 紙のカードの申請 ── */
  const [paper, setPaper] = useState<PaperRow[] | null>(null)
  const [paperError, setPaperError] = useState<unknown>(null)
  /* 紙のカードはお客さまからの申請をやめ、店で手入力だけにした。確かめていない申請が残る店だけ、片付くまでタブを残す。 */
  const paperOpen = paper?.some(row => row.status === 'pending') ?? false
  const tab = requestedTab === 'paper' && paper !== null && !paperOpen ? 'settings' : requestedTab
  const paperRequest = useRef(0)
  const paperEpoch = useRef(-1)
  const loadPaper = useCallback(async (scope: ReplyScope = replyScope()) => {
    if (!inScope(scope)) return
    const request = ++paperRequest.current
    setPaper(null)
    setPaperError(null)
    if (!selectedAccountId) return
    const current = () => request === paperRequest.current && inScope(scope)
    try {
      const res = await visitStampsApi.paperRequests(selectedAccountId)
      if (!current()) return
      paperEpoch.current = scope.epoch
      setPaper(res.data as PaperRow[]); setPaperError(null)
    } catch (caught) {
      if (!current()) return
      const fieldFailure = saveErrors.capture(caught)
      if (!fieldFailure) setPaperError(caught)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- replyScope・inScope は ref だけを読む
  }, [selectedAccountId, role, saveErrors])
  useEffect(() => {
    void loadPaper();

    return () => { paperRequest.current++ }
  }, [loadPaper])
  /* 一覧に名前が無い友だちだけ、1人ずつ読む（申請は多くても 200 件）。 */
  /* ④ 店全体の押した・使った記録（期間・友だち・種類で絞れる口。ここは新しい順に全部）。 */
  const [log, setLog] = useState<VisitStampEntryPage | null>(null)
  const [logError, setLogError] = useState<unknown>(null)
  const [logPage, setLogPage] = useListUrlValue('logPage', 1)
  const [logPageSize, setLogPageSize] = useListUrlValue('logPageSize', 20)
  const logRequest = useRef(0)
  const logEpoch = useRef(-1)
  const loadLog = useCallback(async (scope: ReplyScope = replyScope()) => {
    if (!inScope(scope)) return
    const request = ++logRequest.current
    setLog(null)
    setLogError(null)
    if (!selectedAccountId) return
    const current = () => request === logRequest.current && inScope(scope)
    try {
      const res = await visitStampsApi.entries({ accountId: selectedAccountId, page: logPage, pageSize: logPageSize })
      if (!current()) return
      logEpoch.current = scope.epoch
      const lastPage = Math.max(1, Math.ceil(res.data.total / logPageSize))
      if (logPage > lastPage) { setLogPage(lastPage); return }
      setLog(res.data); setLogError(null)
    } catch (caught) {
      if (!current()) return
      const fieldFailure = saveErrors.capture(caught)
      if (!fieldFailure) setLogError(caught)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- replyScope・inScope は ref だけを読む
  }, [selectedAccountId, role, logPage, logPageSize, saveErrors])
  useEffect(() => { setLogPage(1) }, [selectedAccountId])
  useEffect(() => {
    void loadLog()
    return () => { logRequest.current++ }
  }, [loadLog])

  useEffect(() => {
    const missing = [...new Set([...(paper ?? []).map((p) => p.friend_id), ...(log?.items ?? []).map((e) => e.friendId)])].filter((id) => id && !friendById(id))
    if (!missing.length) return
    let live = true
    void Promise.allSettled(missing.slice(0, 50).map((id) => api.friends.get(id, { includeSubmissions: false }))).then((results) => {
      if (!live) return
      const add: Record<string, FriendLite> = {}
      results.forEach((r) => { if (r.status === 'fulfilled' && r.value.success) { const f = r.value.data as FriendLite; add[f.id] = f } })
      if (Object.keys(add).length) setFriendCache((prev) => ({ ...prev, ...add }))
    })
    return () => { live = false }
  }, [paper, log, friendById])

  const [busy, setBusy] = useState<{ id: string; kind: 'approve' | 'reject' | 'reverse' } | { kind: 'grant' } | null>(null)
  const busyLock = useRef(false)
  const [rejecting, setRejecting] = useState<{ row: PaperRow; epoch: number; accountId: string | null; friendName: string | null } | null>(null)
  const [dialogError, setDialogError] = useState('')
  const [photo, setPhoto] = useState<PaperRow | null>(null)
  const review = async (row: PaperRow, action: 'approve' | 'reject', reason: string) => {
    if (busy || busyLock.current) return
    busyLock.current = true
    const scope = replyScope()
    setBusy({ id: row.id, kind: action }); setDialogError('')
    try {
      await visitStampsApi.reviewPaper(row.id, action, reason)
      if (!inScope(scope)) return
      notifyToast(action === 'approve' ? `${row.stamps} 個をカードに足しました。お客さまに LINE でお知らせします。` : '申請を却下しました。')
      setRejecting(null)
      await loadPaper(scope)
      await loadLog(scope)
    } catch (caught) {
      if (!inScope(scope)) return
      const fieldFailure = saveErrors.capture(caught)
      const text = message(caught, action === 'approve' ? '承認できませんでした。' : '却下できませんでした。')
      if (action === 'reject') { if (!fieldFailure) setDialogError(text) } else notifyToast(text, { tone: 'error' })
      await loadPaper(scope)
    } finally { busyLock.current = false; setBusy(null) }
  }

  /* ── 店で手入力 ── */
  const [friendId, setFriendId] = useState('')
  const [count, setCount] = useState(1)
  const [reason, setReason] = useState<ManualReason>('paper')
  const [memo, setMemo] = useState('')
  const [manualExpanded, setManualExpanded] = useState(false)
  /* 友だちの詳細などから ?friend=<友だちID> で開くと、その人を選んだ状態で始める。 */
  useEffect(() => {
    const id = params.get('friend')
    if (id) setFriendId(id)
  }, [params])
  useEffect(() => {
    if (!friendId || friendById(friendId)) return
    let live = true
    void api.friends.get(friendId, { includeSubmissions: false }).then((res) => {
      if (live && res.success) setFriendCache((prev) => ({ ...prev, [friendId]: res.data as FriendLite }))
    }).catch(() => {})
    return () => { live = false }
  }, [friendId, friendById])
  /*
   * 操作が「受け付け中」で返ったときの控え（操作の番号・お客さま・店・カードの組）。店ごとにこのタブの間残し、再読み込みしても帯を出す。
   * 組がいま表示している今のカードと同じならそのカードの表に、違えば（旧カードの操作・別の人）記録の上の帯に出す。
   */
  const [heldList, setHeldList] = useState<readonly HeldStampOperation[]>([])
  /** 今の店の控えを読む（どの返事からでも、出すのは今の店の分だけ）。 */
  const syncHeld = () => { const now = confirmScope.current.selectedAccountId; setHeldList(now ? readHeldStampOperations(now) : []) }
  // 前の店の画面から書いた控えも、変わった知らせで読む（A→B→A で A に戻った後に A の受け付け中が届いても帯を出す）。
  useEffect(() => {
    syncHeld()
    return subscribeHeldStampOperations((accountId) => { if (accountId === confirmScope.current.selectedAccountId) syncHeld() })
    // 画面は店ごとに新しく作るので、作った時に1回だけつなぐ。
  }, [])
  /** 控えを書く。送った店の分として書く（画面は変わった知らせで今の店の控えを読む）。 */
  const hold = (next: HeldStampOperation) => { holdStampOperation(next) }
  /** 控えの操作が終わった。組が一致する控えだけを消し、記録とカードを読むのは送った時の店・世代のままの時だけ。 */
  const releaseHeld = (key: StampOperationKey, scope: ReplyScope) => {
    if (!releaseStampOperation(key)) return
    applyInScope(scope, () => { setWalletReload(n => n + 1); void loadLog(scope) })
  }
  // サーバーの記録で受け付け中の旧特典の移動（再読み込み・別の端末）も控えにする。同じ番号の控えは足さない。
  useEffect(() => {
    for (const key of pendingLegacyOperations(log?.items ?? [])) {
      if (readHeldStampOperations(key.accountId).some(h => h.key.operationId === key.operationId)) continue
      const friend = friendById(key.friendId)
      hold({ key, friendName: friend ? friendNames(friend).name : '友だち', what: '旧特典の移動' })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 記録を読んだときだけ見る
  }, [log])
  /*
   * 店で手入力の押印。送った組（カード・お客さま・個数・理由）と鍵（requestId）を、結果が分かるまで画面の外に控える。
   * 店を替えて戻っても控えを読み、結果が分かるまで新しい押印は送らない。結果が分からない時は［確かめる］で同じ組・同じ鍵を送る。
   */
  const sendGrant = async (payload: GrantPayload) => {
    if (!selectedAccountId || !canStamp || busy || busyLock.current) return
    const accountId = selectedAccountId
    const write = startUnsettledWrite(accountId, 'grant', payload, newRequestId)
    if (!write) return
    busyLock.current = true
    const scope = replyScope()
    setBusy({ kind: 'grant' })
    try {
      await visitStampsApi.grant(payload.cardId, { accountId, friendId: payload.friendId, count: payload.count, reason: payload.reason, requestId: write.requestId, source: payload.source })
      replyUnsettledWrite(write, null)
      if (!inScope(scope)) return
      notifyToast(`${polishFormatNumber(payload.count)} 個 押しました。`)
      setCount(1); setMemo('')
      await loadLog(scope)
    } catch (caught) {
      const pendingId = pendingOperationId(caught)
      // 処理中（operation_pending）も結果が分からない返事。控えは残し、帯で続ける・同じ鍵で確かめる。
      const unknown = replyUnsettledWrite(write, caught)
      if (pendingId) {
        const friend = friendById(payload.friendId)
        hold({ key: { operationId: pendingId, cardId: payload.cardId, accountId, friendId: payload.friendId }, friendName: friend ? friendNames(friend).name : '友だち', what: '手入力の押印' })
        return
      }
      // 結果が分からない時は帯だけにする（最初の1回が入ったか分からないので、失敗の知らせは出さない）。
      if (unknown) return
      applyInScope(scope, () => { const fieldFailure = saveErrors.capture(caught); if (!fieldFailure) notifyToast(message(caught, '押印を足せませんでした。'), { tone: 'error' }) })
    } finally { busyLock.current = false; setBusy(null) }
  }
  const grant = () => {
    if (!card || !friendId) return
    void sendGrant({ cardId: card.id, friendId, count, reason: manualReasonText(reason, memo), source: reason === 'paper' ? 'paper' : 'manual' })
  }
  const unsettled = <P,>(kind: UnsettledKind) => (selectedAccountId ? readUnsettledWrite<P>(selectedAccountId, kind) : null)
  const grantWrite = useSyncExternalStore(subscribeUnsettledWrites, () => unsettled<GrantPayload>('grant'), () => null)
  const legacyUseWrite = useSyncExternalStore(subscribeUnsettledWrites, () => unsettled<LegacyUsePayload>('legacy-use'), () => null)
  const grantWho = (write: UnsettledWrite<GrantPayload>) => { const friend = friendById(write.payload.friendId); return friend ? withHonorific(friendNames(friend).name) : 'お客さま' }

  // 描く時も今の店の控えだけ。
  const heldHere = heldList.filter(h => h.key.accountId === selectedAccountId)
  const heldOnCard = card?.rewardRule === 'milestone' && selectedAccountId && friendId ? heldHere.find(h => keyFor(h.key, card.id, selectedAccountId, friendId)) ?? null : null
  const heldElsewhere = heldHere.filter(h => h !== heldOnCard)
  const drawScope = replyScope()
  /* ── ④ の行（取り消しは元の行にまとめる） ── */
  const rows = useMemo(() => historyRows(log?.items ?? [], staffName), [log, staffName])
  const [reversing, setReversing] = useState<{ id: string; epoch: number; accountId: string | null; friendName: string | null } | null>(null)
  const reverse = async (entryId: string, why: string) => {
    if (busy || busyLock.current) return
    busyLock.current = true
    const scope = replyScope()
    setBusy({ id: entryId, kind: 'reverse' }); setDialogError('')
    try {
      await visitStampsApi.reverse(entryId, why)
      if (!inScope(scope)) return
      notifyToast('記録を取り消しました。')
      setReversing(null)
      await loadLog(scope)
    } catch (caught) {
      applyInScope(scope, () => { const fieldFailure = saveErrors.capture(caught); if (!fieldFailure) setDialogError(message(caught, '取り消せませんでした。')) }) } finally { busyLock.current = false; setBusy(null) }
  }

  /* ── 旧ルールの返却分（サーバーが返却の行に付けた印がある行だけ） ── */
  const [legacy, setLegacy] = useState<{ row: HistoryRow; epoch: number; accountId: string; friendName: string; requestId: string } | null>(null)
  const [legacyBusy, setLegacyBusy] = useState(false)
  const [walletReload, setWalletReload] = useState(0)
  /** 旧特典の窓に、結果が分からない使用の案内を出しているか（文は legacyUseText が控えから作る）。 */
  const [legacyUnsettledShown, setLegacyUnsettledShown] = useState(false)
  const openLegacy = (row: HistoryRow) => {
    const entry = log?.items.find(item => item.id === row.id)
    if (!entry || !row.legacyRefund || !canStamp || logEpoch.current !== confirmScope.current.epoch) return
    const friend = friendById(entry.friendId)
    setDialogError(''); setLegacyUnsettledShown(false)
    setLegacy({ row, epoch: confirmScope.current.epoch, accountId: entry.accountId, friendName: friend ? friendNames(friend).name : '友だち', requestId: crypto.randomUUID() })
  }
  const decideLegacy = async (input: { kind: 'transfer'; count: number; reason: string } | { kind: 'use'; rewardId: string; reason: string; pin: string }) => {
    const target = legacy
    const refund = target?.row.legacyRefund
    if (!target || !refund || legacyBusy || target.epoch !== confirmScope.current.epoch) return
    if (input.kind === 'transfer' && !canManage) return
    if (!canStamp) return
    // 旧特典の使用は鍵が違うと二重に使えるので、結果が分かるまで控える。結果が分からない時は同じ組なら同じ鍵で送る。
    const write = input.kind === 'use'
      ? startUnsettledWrite<LegacyUsePayload>(target.accountId, 'legacy-use', { cardId: refund.cardId, friendId: target.row.friendId, rewardId: input.rewardId, reason: input.reason }, () => target.requestId)
      : null
    if (input.kind === 'use' && !write) { setDialogError(''); setLegacyUnsettledShown(true); return }
    const scope = replyScope()
    setLegacyBusy(true); setDialogError(''); setLegacyUnsettledShown(false)
    try {
      // 扱う口の :id は旧カードの版の id。
      if (input.kind === 'transfer') {
        await visitStampMilestoneApi.transferLegacy(refund.cardId, { accountId: target.accountId, friendId: target.row.friendId, refundEntryId: refund.entryId, count: input.count, reason: input.reason })
      } else {
        await visitStampMilestoneApi.useLegacy(refund.cardId, { accountId: target.accountId, friendId: target.row.friendId, rewardId: input.rewardId, requestId: write!.requestId, reason: input.reason, pin: input.pin })
      }
      if (write) replyUnsettledWrite(write, null)
      // 別の返却の行の残りも変わるので、記録（残りの印）とカードの両方を読む。
      applyInScope(scope, () => {
        notifyToast(input.kind === 'transfer' ? `返った${input.count}個を今のカードへ移しました。` : '旧特典を使いました。')
        setLegacy(null)
        setWalletReload(n => n + 1)
        void loadLog(scope)
      })
    } catch (caught) {
      const pendingId = pendingOperationId(caught)
      const unknown = !!write && replyUnsettledWrite(write, caught)
      if (pendingId) {
        hold({ key: { operationId: pendingId, cardId: refund.cardId, accountId: target.accountId, friendId: target.row.friendId }, friendName: target.friendName, what: input.kind === 'transfer' ? '旧特典の移動' : '旧特典の使用' })
        applyInScope(scope, () => setLegacy(null))
        return
      }
      if (unknown) {
        // 窓の文は控えの状態から作る（再送が断られた後は、読み直して記録を見る案内）。
        applyInScope(scope, () => setLegacyUnsettledShown(true)); return
      }
      applyInScope(scope, () => { const fieldFailure = saveErrors.capture(caught); if (!fieldFailure) setDialogError(message(caught, '決められませんでした。')) })
    } finally { setLegacyBusy(false) }
  }

  /* ── 下書きを変える窓 ── */
  const [rewardEdit, setRewardEdit] = useState<VisitStampReward | 'new' | null>(null)
  const [multEdit, setMultEdit] = useState<number | 'new' | null>(null)
  const [bonusOpen, setBonusOpen] = useState(false)
  const [rankOpen, setRankOpen] = useState(false)
  const [pinBusy, setPinBusy] = useState(false)
  const [pinVersion, setPinVersion] = useState(0)
  const set = (patch: Partial<VisitStampSettings>) => { if (!allowDraftEdit()) return; setIssue(null); setSettings((s) => ({ ...s, ...patch })) }

  const savePin = async (staffId: string, pin: string): Promise<boolean> => {
    if (!selectedAccountId) return false
    const scope = replyScope()
    setPinBusy(true); setDialogError('')
    try {
      await visitStampsApi.setPin(staffId, selectedAccountId, pin)
      if (!inScope(scope)) return false
      notifySaved(`${staffName(staffId) ?? '店員'}さんの暗証番号を保存しました。`)
      setPinVersion(v => v + 1)
      return true
    } catch (caught) {
      applyInScope(scope, () => { const fieldFailure = saveErrors.capture(caught); if (!fieldFailure) setDialogError(message(caught, '暗証番号を保存できませんでした。')) })
      return false
    } finally { setPinBusy(false) }
  }

  const photoUrl = usePhotoUrl(selectedAccountId, photo?.photo_url)

  const stampTabs = <div className={tpl.tabs} data-template-region="tabs">
    <Tabs label="来店スタンプの表示" items={STAMP_TABS.filter(item => item.key !== 'paper' || paperOpen).map(item => ({
      id: `visit-stamp-tab-${item.key}`,
      controls: `visit-stamp-panel-${item.key}`,
      label: item.label,
      current: tab === item.key,
      count: item.key === 'paper' && paper !== null ? paper.filter(row => row.status === 'pending').length : undefined,
      countTone: item.key === 'paper' && paper?.some(row => row.status === 'pending') ? 'warning' as const : undefined,
      onClick: () => selectTab(item.key),
    }))} />
  </div>
  if (cards === null) {
    return <SaveErrorScope errors={saveErrors}><PageFrame kind="visit-stamps" boardId={STAMP_TABS.find(t => t.key === tab)?.board}>
      <PageHeading headingSize="regular" title="来店スタンプ" />
      {stampTabs}
      <StampsWaiting settings={tab === 'settings'} preview={!loadError} panel={{ role: 'tabpanel', id: `visit-stamp-panel-${tab}`, 'aria-labelledby': `visit-stamp-tab-${tab}` }}>{loadError ? <ListState kind="error" error={loadError} onRetry={() => loadCards()} /> : <ListState kind="loading" />}</StampsWaiting>
    </PageFrame></SaveErrorScope>
  }

  const ro = !canManage
  const draftLocked = ro || saving
  const filled = Math.min(3, slotCount(settings))
  const expiryBasis = settings.expiryBasis ?? (settings.expiryMonths === null ? 'none' : 'last_visit')
  const upcomingTier = VISIT_STAMP_TIERS[tierAt + 1]
  /* 次の種類のカード。つないだカードが無ければ、どこからもつながっていない同じ種類のカードを使い直す（無ければ保存で作る）。 */
  const nextTierId = chain[tierAt + 1]?.id ?? (upcomingTier ? (cards ?? []).find(c => c.settings.tier === upcomingTier && c.active && accountIds.every(a => c.accountIds.includes(a))
    && !(cards ?? []).some(other => other.settings.nextCardId === c.id))?.id ?? null : null)
  const tierMode = chain.length > 1 || choosesNextTier(settings, nextTierId)
  const nextCards = (cards ?? []).filter(c => c.id !== editCard?.id && c.active && !isTierCard(c) && accountIds.every(a => c.accountIds.includes(a)))
  const interval = settings.stampInterval ?? { mode: 'none' as const }
  const cardColor = settings.backgroundColor ?? VISIT_STAMP_DEFAULT_COLOR
  const logTotal = log?.total ?? 0
  const logPages = Math.max(1, Math.ceil(logTotal / logPageSize))
  const friendOptions = [...friends, ...Object.values(friendCache).filter((f) => !friends.some((x) => x.id === f.id))].map((f) => ({ value: f.id, label: friendLabel(f) }))
  const selectedFriend = friendById(friendId)
  const stampable = canStamp && !!card

  /* お客さまの見え方。右の列（スマホ枠）と、狭い板で開く窓の両方に出す。 */
  const customerLook = settings ? (
    <LinePreview title="お客さまの見え方" accountName={accounts.find(a => a.id === selectedAccountId)?.name}>
      <div className={styles.customerCard} style={{ backgroundColor: cardColor, color: visitStampDarkInk(cardColor) ? 'var(--color-ink)' : 'var(--color-canvas)' }}>
        {settings.backgroundImageUrl ? <img width={400} height={250} className={styles.cardImage} src={settings.backgroundImageUrl} alt="" /> : null}
        <div className={styles.customerCardContent}>
          <div className={styles.cardTitle} style={settings.backgroundImageUrl ? { backgroundColor: cardColor } : undefined}>
            <span ><TruncatedText value={String(name ?? '')} /></span>{tierMode && settings.tier ? <span className={styles.tierChip}>{VISIT_STAMP_TIER_LABELS[settings.tier]}</span> : null}<span>{`${filled} / ${slotCount(settings)}`}</span>
          </div>
          <div className={styles.slots}>
            {previewSlots(settings, filled).map(slot => <span key={slot.n} className={`${styles.slot} ${slot.state === 'done' ? styles.slotDone : ''}`} aria-label={slot.state === 'done' ? `${slot.n} 個目 済み` : slot.state === 'reward' ? `${slot.n} 個目 特典` : `${slot.n} 個目`}>
              {slot.state === 'done' ? <Check size={16} aria-hidden="true" /> : slot.state === 'reward' ? <Gift size={16} aria-hidden="true" /> : slot.n}
            </span>)}
          </div>
          {settings.instructions ? <p className={styles.cardInstructions} style={settings.backgroundImageUrl ? { backgroundColor: cardColor } : undefined}>{settings.instructions}</p> : null}
          <span className={styles.cardExpiry} style={settings.backgroundImageUrl ? { backgroundColor: cardColor } : undefined}>{previewExpiry(settings.expiryMonths, expiryBasis)}</span>
        </div>
      </div>
    </LinePreview>
  ) : null
  return (
    <SaveErrorScope errors={saveErrors}><PageFrame kind="visit-stamps" boardId={STAMP_TABS.find(t => t.key === tab)?.board} hasFooter={canManage && tab === 'settings'}>
      <PageHeading
        headingSize="regular"
        title="来店スタンプ"
        statusNote={canManage && tab === 'settings' ? <FormSaveStatus dirty={hasUnsavedChanges} /> : undefined}
        actions={<>{stampable&&selectedAccountId&&card?.accountIds.includes(selectedAccountId)?<Button variant="primary" onClick={()=>setQrOpen(true)}><QrCode size={16} aria-hidden="true"/>QR を出す</Button>:null}</>}
        help={`お店に来たお客さまへ押すスタンプカードです。マイル（オンラインでの動きにたまるもの）とは別に数えます。決まった数がたまると特典を使えます。特典はお客さまの LINE の画面を店員に見せ、店員が暗証番号を打つと使用済みになります。${canManage && tab === 'settings' ? '保存はページのいちばん下です。' : ''}`}
      />
      {stampTabs}
      {role === 'viewer' ? <div className={tpl.notice}><ReadOnlyNotice >閲覧のみで見ています。変える操作は管理者に頼んでください。</ReadOnlyNotice></div> : null}
      {tab === 'settings' ? <div className={tpl.asideToggle}><PreviewLauncher title="お客さまの見え方" label="プレビューを見る">{customerLook}</PreviewLauncher></div> : null}
      <div className={tpl.split} data-template-region="body" role="tabpanel" id={`visit-stamp-panel-${tab}`} aria-labelledby={`visit-stamp-tab-${tab}`}>
        <div className={styles.body}>
          {tab === 'settings' ? (
            <div className={styles.pair}>
              <div className={styles.settingsMain}>
              {cardSave ? <CardSaveNotice state={cardSave} canAct={canManage} onReload={reloadPage} /> : null}
              {/* ① カードの設定 */}
              <section className={styles.card} aria-label="① カードの設定">
                <SectionTitle help="カードの名前・マスの数・期限と、何個で何を渡すか（特典）を決めます。マスの数と特典の個数は別々に決めます（特典はマスの数以下）。特典を使うと、その個数だけスタンプが減ります。">① カードの設定</SectionTitle>
                {tierMode ? <TierTabs index={tierAt} available={chain.length} onSelect={(next) => {
                  if (next === tierAt) return
                  if (hasUnsavedChanges) { notifyToast('先に保存するか、キャンセルしてから種類を切り替えてください。', { tone: 'error' }); return }
                  setTierIndex(next)
                }} /> : null}
                <Field label="カードの名前"><SaveErrorField names={["name","issue"]}><TextField {...fieldProps('name')} value={name} onChange={(e) => { if (!allowDraftEdit()) return; setIssue(null); setName(e.target.value) }} readOnly={draftLocked} maxLength={100} /></SaveErrorField>
{fieldError('name')}</Field>
                <div className={styles.field}>
                  <span className={styles.label}>カードの見た目 <HelpTip label="カードの見た目の説明">画像があるときは画像を使います。色は文字の下地です。</HelpTip></span>
                  <div className={styles.appearance}>
                    <div className={styles.imageSlot}>
                      <span className={styles.subLabel}>画像</span>
                      <SaveErrorField names={["backgroundImageUrl","settings.backgroundImageUrl","background_image_url","settings.background_image_url"]}><ImageFrame
                        title="背景画像を追加"
                        previewAlt="背景画像"
                        value={settings.backgroundImageUrl || null}
                        accept="image/jpeg,image/png"
                        maxBytes={3 * 1024 * 1024}
                        busy={imageBusy}
                        readOnly={ro}
                        disabled={saving}
                        onFile={(file) => void uploadImage(file)}
                        onRemove={() => set({ backgroundImageUrl: null })}
                      /></SaveErrorField>
                    </div>
                    <div className={styles.colorField}>
                      <span className={styles.subLabel}>色</span>
                      {ro ? <span className={styles.colorSwatch} style={{ backgroundColor: cardColor }} aria-label={`カードの色 ${cardColor}`} /> : <ColorWell disabled={saving} value={cardColor} allowAlpha={false} allowClear={false} onChange={v => { if(v) set({ backgroundColor: v }) }} />}
                    </div>
                  </div>
                </div>
                <div className={styles.expiryRow}>
                  <div className={styles.field}>
                    <span className={styles.label}>マスの数</span>
                    <SaveErrorField names={["settings"]}><Select aria-label="マスの数" size="full" disabled={draftLocked} value={String(slotCount(settings))} onChange={(v) => { if (allowDraftEdit()) setSettings((s) => withSlotCount(s, Number(v))) }}
                      options={SLOT_OPTIONS.some((o) => o.value === String(slotCount(settings))) ? SLOT_OPTIONS : [...SLOT_OPTIONS, { value: String(slotCount(settings)), label: `${slotCount(settings)} 個` }]} /></SaveErrorField>
                  </div>
                  <div className={`${styles.field} ${styles.fieldGrow}`}>
                    <span className={styles.label}>有効期限</span>
                    <SaveErrorField names={["expiryBasis","expiry_basis"]}><Select aria-label="有効期限の起点" size="full" disabled={draftLocked} value={expiryBasis} onChange={v => set({ expiryBasis: v as VisitStampSettings['expiryBasis'], expiryMonths: v === 'none' ? null : settings.expiryMonths ?? 6 })}
                      options={[{ value: 'last_visit', label: '最後の来店から' }, { value: 'first_visit', label: '最初の来店から' }, { value: 'none', label: '設定しない' }]} /></SaveErrorField>
                  </div>
                  {expiryBasis !== 'none' ? <div className={styles.expiryLength}><SaveErrorField names={["expiryMonths","settings.expiryMonths","expiry_months","settings.expiry_months"]}><Select aria-label="有効期限の長さ" size="full" disabled={draftLocked} value={String(settings.expiryMonths)} onChange={v => set({ expiryMonths: Number(v) })} options={EXPIRY_OPTIONS} /></SaveErrorField></div> : null}
                </div>
                <div className={styles.row2}>
                  <div className={styles.field}>
                    <span className={styles.label}>期限の前に知らせる <HelpTip label="期限のお知らせの説明">同じ期限のお知らせは1回だけLINEで送ります。</HelpTip></span>
                    {expiryBasis === 'none' ? <span className={styles.sub}>期限を設定すると選べます</span> : <SaveErrorField names={["expiryReminder","settings.expiryReminder","expiry_reminder","settings.expiry_reminder"]}><Select aria-label="期限の前に知らせる" size="full" disabled={draftLocked} value={settings.expiryReminder ?? 'none'} onChange={v => set({ expiryReminder: v as VisitStampSettings['expiryReminder'] })} options={REMINDER_OPTIONS} /></SaveErrorField>}
                  </div>
                  <div className={styles.field}>
                    <span className={styles.label}>ゴールしたら <HelpTip label="ゴールしたらの説明">ゴールの特典を使うと、次のカードを受け取れます。選んだカードの名前が欄に出ます（絵 fpPlW）。</HelpTip></span>
                    <SaveErrorField names={["nextCardId","settings.nextCardId","next_card_id","settings.next_card_id"]}><EntitySelect id="stamp-nextCardId" error={issue?.field === 'nextCardId' ? issue.message : undefined} aria-label="ゴールしたら" size="full" disabled={draftLocked} value={choosesNextTier(settings, nextTierId) ? 'next_tier' : settings.completion === 'next_card' ? settings.nextCardId ?? 'repeat' : 'repeat'}
                      onChange={v => v === 'next_tier' ? set({ tier: VISIT_STAMP_TIERS[tierAt], completion: 'next_card', nextCardId: nextTierId, upgradeAfterGoals: settings.upgradeAfterGoals ?? 1 }) : set({ completion: v === 'repeat' ? 'repeat' : 'next_card', nextCardId: v === 'repeat' ? null : v })}
                      options={[{ value: 'repeat', label: '同じカードをもう一度' }, ...(upcomingTier ? [{ value: 'next_tier', label: `次の種類（${VISIT_STAMP_TIER_LABELS[upcomingTier]}）にする` }] : []), ...nextCards.map(c => ({ ...entityOptionMetadata(c), value: c.id, label: c.name })), ...(settings.completion === 'next_card' && settings.nextCardId && !nextCards.some(c => c.id === settings.nextCardId) ? [{ value: settings.nextCardId, label: '次のカードを選び直してください', disabled: true }] : [])]} /></SaveErrorField>
                  </div>
                </div>
                {choosesNextTier(settings, nextTierId) ? <UpgradeAfterGoals tier={VISIT_STAMP_TIERS[tierAt]} value={settings.upgradeAfterGoals ?? 1} disabled={draftLocked} onChange={n => set({ upgradeAfterGoals: n })} /> : null}
                <span className={styles.label}>特典</span>
                <div id="stamp-rewards" tabIndex={-1} className={styles.rewards}>
                  {sortedRewards(settings.rewards).map((reward) => (
                    <div key={reward.id} className={styles.reward}>
                      <span className={styles.count}>{reward.stamps} 個</span>
                      <span className={styles.texts}>
                        <span className={styles.name} ><TruncatedText value={String(reward.name ?? '')} /></span>
                        <span className={styles.sub}>{rewardNote(reward, settings)}</span>
                      </span>
                      {ro ? null : (
                        <RowActions menuButtonProps={{ disabled: saving }} subjectName={reward.name} menuItems={[{ id: 'edit', label: '特典を変更する', disabled: saving, onSelect: () => { if (!allowDraftEdit()) return; setRewardEdit(reward) } }]}
                          destructiveItem={settings.rewards.length > 1 ? { id: 'delete', label: '特典を削除する', onSelect: () => set({ rewards: settings.rewards.filter((r) => r.id !== reward.id) }) } : undefined} />
                      )}
                    </div>
                  ))}
                </div>
                {fieldError('rewards')}
                {ro || settings.rewards.length >= 20 ? null : (
                  <span className={styles.addLine}><Button variant="text" disabled={saving} onClick={() => { if (!allowDraftEdit()) return; setRewardEdit('new') }}><Plus size={16} aria-hidden="true" />特典を足す</Button></span>
                )}
                <Field label="使い方の説明（お客さまに見える）"><SaveErrorField names={["instructions","settings.instructions"]}><TextArea {...fieldProps('instructions')} compact aria-label="使い方の説明" rows={2} readOnly={draftLocked} value={settings.instructions ?? ''} onChange={e => { if([...e.target.value].length <= 500) set({ instructions: e.target.value }) }} /></SaveErrorField>
{fieldError('instructions')}
<span className={styles.counter}>{`${[...(settings.instructions ?? '')].length} / 500`}</span></Field>
              </section>

              {/* ② たまる決まり */}
              <section className={`${styles.card} ${styles.cardRules}`} aria-label="② たまる決まり">
                <SectionTitle help="来店1回ごとか、会計の金額ごとかを選びます。倍率は 曜日・時間・期間 で決め、いくつも当たるときはかけ合わせます。会員ランクは当たる中でいちばん高い倍率だけを使います。1回の上限は倍率の前、重ねたときの上限は倍率と初回ボーナスを重ねたあとにかかります。止めた倍率は使いません。">② たまる決まり</SectionTitle>
                <div className={styles.radio} role="radiogroup" aria-label="たまり方">
                  <SaveErrorField names={["stamp-mode","mode","settings.mode"]}><Radio name="stamp-mode" checked={settings.mode === 'visit'} disabled={draftLocked} onChange={() => set({ mode: 'visit' })}>来店 1回で 1個</Radio></SaveErrorField>
                  <SaveErrorField names={["stamp-mode","mode","settings.mode"]}><Radio name="stamp-mode" checked={settings.mode === 'amount'} disabled={draftLocked} onChange={() => set({ mode: 'amount' })}>会計の金額で</Radio></SaveErrorField>
                </div>
                {settings.mode === 'amount' ? (
                  <div className={`${styles.row2} ${styles.amount}`}>
                    <Field label="何円ごとに 1個"><NumberInput numericText {...fieldProps('amountUnit')} unit="円" value={polishFormatNumber(settings.amountUnit)} readOnly={draftLocked} inputMode="numeric"
                        onChange={(e) => { const n = Number(e.target.value.replace(/[^\d]/g, '')); set({ amountUnit: Number.isFinite(n) ? n : 0 }) }} />
{fieldError('amountUnit')}</Field>
                    <Field label="1回の上限"><NumberInput numericText {...fieldProps('maxPerVisit')} unit="個" value={settings.maxPerVisit} readOnly={draftLocked} inputMode="numeric"
                        onChange={(e) => { const n = Number(e.target.value.replace(/[^\d]/g, '')); set({ maxPerVisit: Number.isFinite(n) ? n : 0 }) }} />
{fieldError('maxPerVisit')}</Field>
                  </div>
                ) : null}
                <div className={styles.field}>
                  <span className={styles.label}>たまる間隔の制限 <HelpTip label="たまる間隔の制限の説明">台帳の来店と手入力にはカードの制限がかかります。店頭のQRは同じ日に1回までです。店員のQR・紙からの移行と取り消しにはかかりません。</HelpTip></span>
                  <div className={styles.radio} role="radiogroup" aria-label="たまる間隔の制限">
                    <SaveErrorField names={["stamp-interval","mode","interval.mode"]}><Radio name="stamp-interval" checked={interval.mode === 'same_day'} disabled={draftLocked} onChange={() => set({ stampInterval: { mode: 'same_day' } })}>同じ日は1回まで（0時で戻る）</Radio></SaveErrorField>
                    <div className={styles.hoursRow}>
                      <SaveErrorField names={["stamp-interval","mode","interval.mode"]}><Radio name="stamp-interval" checked={interval.mode === 'hours'} disabled={draftLocked} onChange={() => set({ stampInterval: { mode: 'hours', hours: interval.hours ?? 3 } })}>前の押印から</Radio></SaveErrorField>
                      <SaveErrorField names={["hours","interval.hours"]}><NumberInput {...fieldProps('intervalHours')} note={false} aria-label="押印をあける時間" type="number" min={1} max={23} value={interval.hours ?? 3} readOnly={draftLocked} onChange={e => set({ stampInterval: { mode: 'hours', hours: Number(e.target.value) } })} /></SaveErrorField>
                      <span className={styles.plain}>時間あける（1〜23）</span>
                    </div>
                    {fieldError('intervalHours')}
                    <SaveErrorField names={["stamp-interval","mode","interval.mode"]}><Radio name="stamp-interval" checked={interval.mode === 'none'} disabled={draftLocked} onChange={() => set({ stampInterval: { mode: 'none' } })}>制限しない</Radio></SaveErrorField>
                  </div>
                </div>
                <span className={styles.label}>倍率・ボーナス</span>
                {settings.multipliers.map((m, i) => (
                  <div key={i} className={styles.switchRow}>
                    {/* 切る＝止める（消さない）。消すのは「…」から。 */}
                    <SaveErrorField names={[`multipliers.${i}.active`,"active","m.active"]}><Toggle checked={m.active !== false} label={`${multiplierName(m)}を使う`} disabled={draftLocked} onChange={draftLocked ? () => {} : (on) => set({ multipliers: settings.multipliers.map((x, k) => (k === i ? { ...x, active: on } : x)) })} /></SaveErrorField>
                    <span className={styles.texts}>
                      <span className={styles.name}>{multiplierName(m)}</span>
                      <span className={styles.sub} title={multiplierDetail(m)}>{m.active === false ? `止めています・${multiplierDetail(m)}` : multiplierDetail(m)}</span>
                    </span>
                    {ro ? null : <RowActions menuButtonProps={{ disabled: saving }} subjectName={multiplierName(m)} menuItems={[{ id: 'edit', label: '倍率を変更する', disabled: saving, onSelect: () => { if (!allowDraftEdit()) return; setMultEdit(i) } }]}
                      destructiveItem={{ id: 'delete', label: '倍率を削除する', onSelect: () => set({ multipliers: settings.multipliers.filter((_, k) => k !== i) }) }} />}
                  </div>
                ))}
                <div className={styles.switchRow}>
                  <SaveErrorField names={["firstVisitBonus","settings.firstVisitBonus","first_visit_bonus","settings.first_visit_bonus"]}><Toggle checked={settings.firstVisitBonus > 0} label="初回来店ボーナスを使う" disabled={draftLocked} onChange={draftLocked ? () => {} : (on) => set({ firstVisitBonus: on ? 1 : 0 })} /></SaveErrorField>
                  <span className={styles.texts}>
                    <span className={styles.name}>初回来店ボーナス</span>
                    <span className={styles.sub}>{settings.firstVisitBonus > 0 ? `はじめての来店で +${settings.firstVisitBonus} 個` : 'はじめての来店で多めに押します'}</span>
                  </span>
                  {ro ? null : <RowActions menuButtonProps={{ disabled: saving }} subjectName="初回来店ボーナス" menuItems={[{ id: 'edit', label: '個数を変更する', disabled: saving, onSelect: () => { if (!allowDraftEdit()) return; setBonusOpen(true) } }]} />}
                </div>
                <div className={styles.switchRow}>
                  <SaveErrorField names={["length","settings.rankMultipliers.length","rankMultipliers.length","rankOpen","settings.rank_multipliers.length","rank_multipliers.length","rank_open"]}><Toggle checked={settings.rankMultipliers.length > 0} label="会員ランクの倍率を使う" disabled={draftLocked} onChange={draftLocked ? () => {} : (on) => { if (!allowDraftEdit()) return; if (on) setRankOpen(true); else set({ rankMultipliers: [] }) }} /></SaveErrorField>
                  <span className={styles.texts}>
                    <span className={styles.name}>会員ランクの倍率</span>
                    <span className={styles.sub} title={rankDetail(settings)}>{rankDetail(settings)}</span>
                  </span>
                  {ro ? null : <RowActions menuButtonProps={{ disabled: saving }} subjectName="会員ランクの倍率" menuItems={[{ id: 'edit', label: 'ランクと倍率を変更する', disabled: saving, onSelect: () => { if (!allowDraftEdit()) return; setRankOpen(true) } }]} />}
                </div>
                <div className={styles.receiptRow}>
                  <span className={styles.texts}>
                    <span className={styles.name}>カードを受け取った時のボーナス</span>
                    <span className={styles.sub} title="友だちがカードを受け取った時に押す数（0〜50）">友だちがカードを受け取った時に押す数（0〜50）</span>
                  </span>
                  <SaveErrorField names={["receiptBonus","settings.receiptBonus","receipt_bonus","settings.receipt_bonus"]}><NumberInput leadingAdornment={<Plus size={16} aria-hidden="true" />} unit="個" note={false} {...fieldProps('receiptBonus')} aria-label="カードを受け取った時のボーナス" type="number" min={0} max={50} readOnly={draftLocked} value={settings.receiptBonus ?? 0} onChange={e => set({ receiptBonus: Number(e.target.value) })} /></SaveErrorField>
                </div>
                {fieldError('receiptBonus')}
                <div className={`${styles.row2} ${styles.stacking}`}>
                  <div className={styles.field}>
                    <span className={styles.label}>重ねたときの順番</span>
                    {/* 初回ボーナスを倍率の前に足すか後に足すか（口の stackingOrder）。倍率どうしはかけ合わせ、ランクはいちばん高い倍率だけ。 */}
                    <SaveErrorField names={["stackingOrder","settings.stackingOrder","stacking_order","settings.stacking_order"]}><Select aria-label="重ねたときの順番" size="full" disabled={draftLocked} value={settings.stackingOrder ?? 'bonus_then_multipliers'}
                      onChange={(v) => set({ stackingOrder: v as VisitStampSettings['stackingOrder'] })} options={STACKING_ORDERS.map((o) => ({ value: o.value, label: o.label }))} /></SaveErrorField>
                  </div>
                  <div className={styles.field}>
                    <span className={styles.label}>重ねたときの上限</span>
                    <SaveErrorField names={["settings"]}><Select aria-label="重ねたときの上限" size="full" disabled={draftLocked} value={String(stackedCap(settings))} onChange={(v) => set({ maxStackedStamps: Number(v) })}
                      options={CAP_OPTIONS.some((o) => o.value === String(stackedCap(settings))) ? CAP_OPTIONS : [...CAP_OPTIONS, { value: String(stackedCap(settings)), label: `1回 ${stackedCap(settings)} 個まで` }]} /></SaveErrorField>
                  </div>
                </div>
                {ro || settings.multipliers.length >= 20 ? null : (
                  <span className={styles.addLine}><Button variant="text" disabled={saving} onClick={() => { if (!allowDraftEdit()) return; setMultEdit('new') }}><Plus size={16} aria-hidden="true" />倍率を足す</Button></span>
                )}
                  {card&&selectedAccountId&&card.accountIds.includes(selectedAccountId)?<StorefrontQr key={card.id+":"+card.version+":"+selectedAccountId} card={card} accountId={selectedAccountId} shop={accounts.find(a=>a.id===selectedAccountId)?.displayName??card.name} canManage={canManage}/>:null}
              </section>
              <StampPlaces accounts={accounts.map((a) => ({ id: a.id, name: a.displayName || a.name }))} accountIds={accountIds} readOnly={draftLocked}
                onAccountIdsChange={(ids) => { if (allowDraftEdit()) setAccountIds(ids) }} accountId={selectedAccountId} staff={staff} canManage={canManage}
                busy={pinBusy} error={dialogError || undefined} onSavePin={savePin} pinVersion={pinVersion} />
              </div>
              <PreviewAside className={styles.look} contentClassName={styles.lookContent} aria-label="お客さまの見え方" data-template-region="preview" data-preview-narrow="hidden">{customerLook}</PreviewAside>
            </div>

          ) : null}
          {tab === 'paper' ? (
            <Card as="section" variant="form" className={styles.section} aria-label="紙のカードからの移行の申請">
              <SectionTitle help="お客さまが LINE から送った紙のスタンプカードの写真です。写真の押印数を確かめて［承認］すると、その数をカードに足します。承認は1回だけで、同じ申請を2回は足しません。">紙のカードからの移行の申請</SectionTitle>
              {paperError && paper === null ? <ListState kind="error" error={paperError} onRetry={() => loadPaper()} />
                : paper === null ? <ListState kind="loading" />
                  : paper.length === 0 ? <p className={styles.empty}>まだ申請はありません。お客さまが LINE の来店スタンプから［紙のカードを移す］を押すと、ここに出ます。</p>
                    : (
                      <DataTable className={styles.table} data-design="visit-stamp-paper" columnSizing="controls">
                        <thead>
                          <TableHeadRow className={styles.headRow}>
                            <Th className={styles.colPhoto}>写真</Th>
                            <Th grow>お客さま</Th>
                            <Th className={styles.colStamps}>押印数</Th>
                            <Th className={styles.colDate}>申請日</Th>
                            <Th className={styles.colState}>状態・操作</Th>
                          </TableHeadRow>
                        </thead>
                        <tbody>
                          {paper.map((row) => {
                            const f = friendById(row.friend_id)
                            const names = f ? friendNames(f) : { name: '友だち', line: null }
                            return (
                              <Tr key={row.id} className={`${styles.row} ${styles.paperLine}`} data-row-id={row.id}>
                                <Td className={styles.colPhoto}>
                                  <button type="button" className={styles.thumb} onClick={() => setPhoto(row)} aria-label={`${withHonorific(names.name)}の写真を大きく見る`}>
                                    <PaperThumb accountId={selectedAccountId} url={row.photo_url} />
                                  </button>
                                </Td>
                                <Td grow>
                                  <span className={styles.texts}>
                                    <span className={styles.name} ><TruncatedText value={String(names.name ?? '')} /></span>
                                    {names.line ? <span className={styles.sub}>{`LINE：${names.line}`}</span> : null}
                                  </span>
                                </Td>
                                <Td className={styles.colStamps}><span className={styles.strong}>{row.stamps} 個</span></Td>
                                <Td className={styles.colDate}><span className={styles.muted}>{row.created_at ? shortDateTime(row.created_at) : emptyValue('unknown')}</span></Td>
                                <Td className={styles.colState}>
                                  <span className={styles.actions}>
                                    <StatusBadge tone={row.status === 'approved' ? 'success' : row.status === 'rejected' ? 'neutral' : 'warning'}>
                                      {row.status === 'approved' ? '承認済み' : row.status === 'rejected' ? '却下' : '確認待ち'}
                                    </StatusBadge>
                                    <span className={styles.grow} aria-hidden="true" />
                                    {row.status === 'pending' ? (
                                      <>
                                        {/* 109: 承認は主（右）、却下は危険副ボタン。並びは［却下］［承認］。 */}
                                        <Button size="compact" variant="danger-outline" disabled={busy !== null || !canStamp} lockedReason={stampLock} onClick={() => { if (!canStamp || paperEpoch.current !== confirmScope.current.epoch) return; setDialogError(''); const friend = friendById(row.friend_id); setRejecting({ row, epoch: confirmScope.current.epoch, accountId: row.line_account_id ?? null, friendName: friend ? friendLabel(friend) : null }) }}>却下</Button>
                                        <Button size="compact" variant="primary" disabled={busy !== null || !canStamp} lockedReason={stampLock} onClick={() => { if (canStamp) void review(row, 'approve', '紙のカードの写真を確認しました') }} aria-label={`${withHonorific(names.name)}の ${row.stamps}個を承認`} busy={busy?.kind === 'approve' && busy.id === row.id} busyLabel="処理中…" widthReserve="idle"><Check size={16} aria-hidden="true" />承認</Button>
                                      </>
                                    ) : null}
                                    <RowActions subjectName={`${withHonorific(names.name)}の申請`} menuItems={[
                                      { id: 'photo', label: '写真を大きく見る', onSelect: () => setPhoto(row) },
                                      { id: 'friend', label: '友だちの詳細を開く', external: false, href: `/friends/detail?id=${encodeURIComponent(row.friend_id)}`, onSelect: () => { router.push(`/friends/detail?id=${encodeURIComponent(row.friend_id)}`) } },
                                    ]} />
                                  </span>
                                </Td>
                              </Tr>
                            )
                          })}
                        </tbody>
                      </DataTable>
                    )}
            </Card>

          ) : null}
          {tab === 'history' ? (
            <HistoryColumns expanded={manualExpanded} onExpandedChange={setManualExpanded}>
              <>
              {grantWrite ? <UnsettledNotice write={grantWrite} what={`前の押印（${grantWho(grantWrite)}・${polishFormatNumber(grantWrite.payload.count)} 個）`} canAct={canStamp}
                busy={busy?.kind === 'grant'} onRetry={() => void sendGrant(grantWrite.payload)} onReload={reloadPage} /> : null}
              {legacyUseWrite ? <UnsettledNotice write={legacyUseWrite} what="前の旧特典の使用" canAct={canStamp} onReload={reloadPage} /> : null}
              {heldElsewhere.map(h => <HeldOperationNotice key={h.key.operationId} held={h} onDone={(key) => releaseHeld(key, drawScope)} />)}
              {/* 案Aのカードは、店で手入力で選んだ友だちの今のカードを記録の上に表で出す */}
              {card?.rewardRule === 'milestone' && selectedAccountId && friendId ? (
                <Card as="section" variant="form" className={styles.section} aria-label="今のカード">
                  <SectionTitle help="店で手入力で選んだ友だちの今のカードです。特典を使ってもスタンプは減りません。失効は「…」から1枚ずつ選びます。">今のカード</SectionTitle>
                  <MilestoneCurrentCard cardId={card.id} accountId={selectedAccountId} friendId={friendId} friendName={selectedFriend ? friendNames(selectedFriend).name : '友だち'} canManage={canManage} reloadKey={`${log?.total ?? 0}:${walletReload}`} held={heldOnCard} onHeldDone={(key) => releaseHeld(key, drawScope)} onRevoked={() => void loadLog()} />
                </Card>
              ) : null}
              {/* 押した・使った記録 */}
              <Card as="section" variant="form" className={styles.section} aria-label="押した・使った記録">
                <SectionTitle
                  help="この店で押した・使った記録です（共通のカードでも、この店で押した・使ったものだけ）。来店・会計で自動で押したもの、店で足したもの、紙のカードから移したもの、特典で使ったものが新しい順に並びます。まちがいは「…」から取り消せます（取り消しも記録に残ります）。"
                >押した・使った記録</SectionTitle>
                {log ? (
                  <ListToolbarRow>
                    <ListToolbarEnd>
                      <SaveErrorField names={["logPageSize","pageSize","log_page_size"]}><Select aria-label="記録の表示件数" value={String(logPageSize)} onChange={v => { setLogPageSize(Number(v)); setLogPage(1) }}
                      options={[10, 20, 50].map(n => ({ value: String(n), label: `${n} 件ずつ` }))} /></SaveErrorField>
                    </ListToolbarEnd>
                  </ListToolbarRow>
                ) : null}
                {logError && log === null ? <ListState kind="error" error={logError} onRetry={() => loadLog()} />
                  : log === null ? <ListState kind="loading" />
                    : rows.length === 0 ? <ListEmptyMessage>この店の記録はまだありません。来店・会計で押したり、店で手入力したりすると、ここに出ます。</ListEmptyMessage>
                        : (
                          <HistoryTable rows={rows} canManage={canManage} canLegacy={canStamp} onLegacy={openLegacy} canViewFriends={canViewFeature('/friends', role)}
                            friendName={id => { const friend = friendById(id); return friend ? friendNames(friend).name : undefined }}
                            onOpenFriend={id => router.push(`/friends/detail?id=${encodeURIComponent(id)}`)}
                            onReverse={id => { const entry = log?.items.find(item => item.id === id); if (!entry || logEpoch.current !== confirmScope.current.epoch) return; const friend = friendById(entry.friendId); setDialogError(''); setReversing({ id: entry.id, epoch: confirmScope.current.epoch, accountId: entry.accountId ?? null, friendName: friend ? friendLabel(friend) : null }) }} />
                        )}
                {log ? (
                  <Pagination page={logPage} pageCount={logPages} onPageChange={setLogPage} ariaLabel="記録のページ送り"
                    range={{ total: log.total, first: logTotal ? (logPage - 1) * logPageSize + 1 : 0, last: Math.min(logPage * logPageSize, logTotal) }} />
                ) : null}
              </Card>
              </>
              {!canStamp ? (
                <section className={styles.side} aria-label="店で手入力">
                  <h3 className={styles.sectionTitle}>店で手入力</h3>
                  <span className={styles.addLine}><Button disabled lockedReason={stampLock}><Stamp size={16} aria-hidden="true" />押印を足す</Button></span>
                </section>
              ) : (
                <section className={styles.side} aria-label="店で手入力">
                  <h3 className={styles.sectionTitle}>店で手入力</h3>
                  {!card ? <p className={styles.sub}>カードを保存すると、店で押せるようになります。</p> : null}
                  <div className={styles.field}>
                    <span className={styles.label}>友だち</span>
                    <SaveErrorField names={["friendId","friend_id"]} key={selectedFriend ? `f-${friendId}` : 'none'}><EntitySelect clearable size="full" key={selectedFriend ? `f-${friendId}` : 'none'} aria-label="友だちを探す" placeholder="名前で探す" value={friendId} onChange={(v) => { setFriendId(v) }} options={friendOptions}
                      disabled={!card} noun="友だち" /></SaveErrorField>
                  </div>
                  {card && card.rewardRule !== 'milestone' && selectedAccountId && friendId ? <CurrentCard cardId={card.id} accountId={selectedAccountId} friendId={friendId} friendName={selectedFriend ? friendNames(selectedFriend).name : '友だち'} canManage={canManage} reloadKey={log?.total ?? 0} onRevoked={() => void loadLog()} /> : null}
                  {stampable ? (
                    <>
                      <div className={styles.field}>
                        <span className={styles.label}>押印数</span>
                        <span className={styles.stepper}>
                          <IconButton aria-label="1個へらす" disabled={count <= 1} onClick={() => setCount((c) => Math.max(1, c - 1))}><Minus size={16} aria-hidden="true" /></IconButton>
                          <span className={styles.stepValue} aria-live="polite">{`＋${polishFormatNumber(count)} 個`}</span>
                          <IconButton aria-label="1個ふやす" disabled={count >= 100} onClick={() => setCount((c) => Math.min(100, c + 1))}><Plus size={16} aria-hidden="true" /></IconButton>
                        </span>
                      </div>
                      <div className={styles.field}>
                        <span className={styles.label}>理由</span>
                        <SaveErrorField names={["reason"]}><Select aria-label="理由" size="full" value={reason} onChange={(v) => setReason(v as ManualReason)} options={MANUAL_REASONS.map((r) => ({ value: r.value, label: r.label }))} /></SaveErrorField>
                      </div>
                      <Field label="メモ"><SaveErrorField names={["memo"]}><TextField value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={200} placeholder={reason === 'paper' ? '例：紙のカードを確かめて回収済み' : '例：レシートを確認済み'} /></SaveErrorField></Field>
                      <span className={styles.addLine}>
                        <Button disabled={!friendId || busy?.kind === 'grant' || !!grantWrite} onClick={() => void grant()} title={grantWrite ? '前の押印の結果を確かめています' : friendId ? undefined : '先に友だちを選んでください'} busy={busy?.kind === 'grant'} busyLabel="処理中…"><Stamp size={16} aria-hidden="true" />押印を足す</Button>
                      </span>
                    </>
              ) : null}
            </section>
              )}
            </HistoryColumns>
          ) : null}
        </div>
      </div>
      {canManage && tab === 'settings' ? (
        <div className={tpl.footer} data-template-region="footer">
          <StickyBar
            status={(
              <>
                {hasUnsavedChanges ? <><span data-status-line>保存していない変更があります</span>{' ・ '}</> : cards !== null && draftReady && !card ? <><span data-status-line>まだ公開していません</span>{' ・ '}</> : null}
                <span data-status-line>保存するとお客さまのカードにすぐ反映されます</span>
              </>
            )}
            actions={(
              <>
                <Button disabled={saving || imageBusy} disabledReason={saving ? '保存しています' : imageBusy ? '画像を登録しています' : undefined} onClick={() => { if (!allowDraftEdit() || imageBusy) return; if (!editCard && selectedAccountId) forgetCardCreateKey(selectedAccountId); resetDraft(card) }}>キャンセル</Button>
                <Button variant="primary" disabled={!dirty || saving || imageBusy || (!!cardSave && cardSave !== 'created')} disabledReason={cardSave === 'unknown' || cardSave === 'unread' ? '画面を読み直してください' : imageBusy ? '画像を登録しています' : !dirty ? '変更していません' : undefined} onClick={() => {
                  if (card?.active && slotCount(card.settings) !== slotCount(settings)) setSlotConfirmation(JSON.stringify([selectedAccountId, card.id, card.version, name, settings, accountIds]))
                  else void save()
                }} busy={Boolean(saving)} busyLabel="処理中…"><Check size={16} aria-hidden="true" />保存する</Button>
              </>
            )}
          />
        </div>
      ) : null}

      {qrOpen&&card&&selectedAccountId?<StaffQr key={card.id+":"+card.version} card={card} accountId={selectedAccountId} shop={accounts.find(a=>a.id===selectedAccountId)?.displayName??card.name} onClose={()=>setQrOpen(false)}/>:null}
      <RewardDialog open={rewardEdit !== null} reward={rewardEdit === 'new' ? null : rewardEdit} onClose={() => setRewardEdit(null)}
        onSave={(reward) => { set({ rewards: rewardEdit === 'new' ? [...settings.rewards, reward] : settings.rewards.map((r) => (r.id === reward.id ? reward : r)) }); setRewardEdit(null) }} />
      <MultiplierDialog open={multEdit !== null} multiplier={typeof multEdit === 'number' ? settings.multipliers[multEdit] ?? null : null} onClose={() => setMultEdit(null)}
        onSave={(m: VisitStampMultiplier) => { set({ multipliers: multEdit === 'new' ? [...settings.multipliers, m] : settings.multipliers.map((x, k) => (k === multEdit ? m : x)) }); setMultEdit(null) }} />
      <BonusDialog open={bonusOpen} value={settings.firstVisitBonus} onClose={() => setBonusOpen(false)} onSave={(n) => { set({ firstVisitBonus: n }); setBonusOpen(false) }} />
      <RankDialog open={rankOpen} settings={settings} onClose={() => setRankOpen(false)} onSave={(rankMultipliers) => { set({ rankMultipliers }); setRankOpen(false) }} />
      <ReasonDialog open={!!rejecting && rejecting.epoch === confirmScope.current.epoch && canStamp} target={rejecting ? { accountId: rejecting.accountId, accountName: accounts.find(a => a.id === rejecting.accountId)?.name, friendName: rejecting.friendName } : undefined} title="申請を却下する" description="却下するとカードには足しません。お客さまはもう一度申請できます。" confirmLabel="却下する" busy={Boolean(rejecting && busy?.kind === 'reject' && busy.id === rejecting.row.id)} error={dialogError || undefined}
        onClose={() => setRejecting(null)} onConfirm={(why) => { if (rejecting && rejecting.epoch === confirmScope.current.epoch && canStamp) void review(rejecting.row, 'reject', why) }} />
      <LegacyCorrectionDialog open={!!legacy && legacy.epoch === confirmScope.current.epoch && canStamp} friendName={legacy?.friendName ?? '友だち'}
        count={legacy?.row.legacyRefund ? (legacy.row.legacyRefund.expired ? legacy.row.legacyRefund.refunded : legacy.row.legacyRefund.available) : 0} transferable={legacy?.row.legacyRefund?.transferable ?? 0} expiresAt={legacy?.row.legacyRefund?.expiresAt ?? null} expired={legacy?.row.legacyRefund?.expired ?? false} rewards={legacy?.row.legacyRefund?.rewards ?? []}
        transferLock={transferLock} busy={legacyBusy} error={legacy ? (legacyUnsettledShown && legacyUseWrite ? legacyUseText(legacyUseWrite) : dialogError) || undefined : undefined}
        onCancel={() => setLegacy(null)}
        onTransfer={({ count, reason }) => void decideLegacy({ kind: 'transfer', count, reason })}
        onUse={({ rewardId, reason, pin }) => void decideLegacy({ kind: 'use', rewardId, reason, pin })} />
      <ReasonDialog open={!!reversing && reversing.epoch === confirmScope.current.epoch && canManage} target={reversing ? { accountId: reversing.accountId, accountName: accounts.find(a => a.id === reversing.accountId)?.name, friendName: reversing.friendName } : undefined} title="記録を取り消す" description="スタンプの数を元に戻します。取り消したことも記録に残ります。" confirmLabel="取り消す" busy={Boolean(reversing && busy?.kind === 'reverse' && busy.id === reversing.id)} error={dialogError || undefined}
        onClose={() => setReversing(null)} onConfirm={(why) => { if (reversing && reversing.epoch === confirmScope.current.epoch && canManage) void reverse(reversing.id, why) }} />
      {saveConflict.conflict ? <SaveConflictBand title="ほかの人が来店スタンプを先に保存しました" compareBusy={saveConflict.compareBusy} onCompare={saveConflict.compare} onReload={saveConflict.reloadLatest} /> : null}
      <SaveConflictCompareDialog open={saveConflict.compareOpen} busy={saveConflict.compareBusy} error={saveConflict.compareError} onCancel={saveConflict.closeCompare} onReload={saveConflict.reloadLatest} lines={saveConflict.latest ? [{ text: `名前：入力 ${name} ／ 最新 ${saveConflict.latest.name}` }, { text: `設定：入力 ${JSON.stringify(settings)} ／ 最新 ${JSON.stringify(saveConflict.latest.settings)}` }, { text: `店舗：入力 ${accountIds.join('・')} ／ 最新 ${saveConflict.latest.accountIds.join('・')}` }] : null} />
      <UnsavedLeaveDialog busy={saving} open={leaveTarget !== null} subject="保存していないカードの設定" onConfirm={confirmLeave} onCancel={cancelLeave} />
      <ConfirmDialog open={slotConfirmation !== null && !!card && card.active && slotConfirmation === JSON.stringify([selectedAccountId, card.id, card.version, name, settings, accountIds])} title="マスの数を変更しますか？" description="お客さまのカードのマス表示が変わります。マスより多い個数を必要とする特典は、新しいマスの数に合わせて変わります。" warning confirmLabel="変更して保存する" busy={saving} busyLabel="保存しています…" confirmDisabled={!canManage || saving || imageBusy} onCancel={() => { if (!saving) setSlotConfirmation(null) }} onConfirm={() => {
        if (!canManage || saving || imageBusy || !card || slotConfirmation !== JSON.stringify([selectedAccountId, card.id, card.version, name, settings, accountIds])) return
        setSlotConfirmation(null)
        return save()
      }} />
      <PhotoDialog url={photoUrl} name={photo ? friendNames(friendById(photo.friend_id) ?? { displayName: '友だち' }).name : ''} onClose={() => setPhoto(null)} />
    </PageFrame></SaveErrorScope>
  )
}

/*
 * 読み込み中・失敗の本文。読み込み後と同じ入れ物（狭い板の［プレビューを見る］の段・本文の余白・左のカードと右の見本）に置き、
 * 出来上がりに入れ替わっても位置と幅が動かないようにする。
 */
function StampsWaiting({ settings, preview, panel, children }: { settings: boolean; preview: boolean; panel?: React.HTMLAttributes<HTMLDivElement>; children: React.ReactNode }) {
  const look = settings && preview ? <LinePreview title="お客さまの見え方"><DelayedSkeleton loading skeleton={<Skeleton className={styles.customerCardSkeleton} />} /></LinePreview> : null
  return <>
    {look ? <div className={tpl.asideToggle}><PreviewLauncher title="お客さまの見え方" label="プレビューを見る">{look}</PreviewLauncher></div> : null}
    <div className={tpl.split} data-template-region="body" {...panel}>
      <div className={styles.body}>
        {settings ? <div className={styles.pair}>
          <div className={styles.settingsMain}>{look ? <div className={styles.card}>{children}</div> : children}</div>
          {look ? <PreviewAside className={styles.look} contentClassName={styles.lookContent} aria-hidden="true" data-template-region="preview" data-preview-narrow="hidden">{look}</PreviewAside> : null}
        </div> : children}
      </div>
    </div>
  </>
}

function HistoryColumns({ expanded, onExpandedChange, children }: {
  expanded: boolean; onExpandedChange: (expanded: boolean) => void; children: [React.ReactNode, React.ReactNode]
}) {
  return <DetailColumns presentation="card" asideLabel="店で手入力" expanded={expanded} onExpandedChange={onExpandedChange} aside={children[1]}>{children[0]}</DetailColumns>
}

type GrantPayload = { cardId: string; friendId: string; count: number; reason: string; source: 'paper' | 'manual' }
type LegacyUsePayload = { cardId: string; friendId: string; rewardId: string; reason: string }
/** 保存の返事の形が違う時（成功の印・ID が無い）。結果が分からない扱いにする。 */
const SAVE_UNSETTLED = new Error('card-save-unsettled')
const idOf = (card: { id?: unknown } | null | undefined) => (typeof card?.id === 'string' && card.id ? card.id : null)
/** 作成・保存の返事に成功の印とカードの ID があるか。無ければ結果が分からない扱い。 */
function savedCard(response: { success?: unknown; data?: { id?: unknown } } | null | undefined): void {
  if (response?.success !== true || !idOf(response.data)) throw SAVE_UNSETTLED
}
/** 次の種類の口の返事に、成功の印・元カードの ID・作った次のカードの ID があるか。 */
function savedNextTier(response: { success?: unknown; data?: { card?: { id?: unknown }; nextCard?: { id?: unknown } } } | null | undefined, parentId: string): void {
  if (response?.success !== true || idOf(response.data?.card) !== parentId || !idOf(response.data?.nextCard)) throw SAVE_UNSETTLED
}
const LEGACY_USE_UNSETTLED = '前の旧特典の使用の結果を確かめています。同じ特典と理由で決めると確かめます'
/** 旧特典の窓の文。控えの今の状態から作る（窓を開いた後に返事が届いても、帯と食い違わない）。 */
const legacyUseText = (write: UnsettledWrite) => write.phase !== 'unknown' ? LEGACY_USE_UNSETTLED : write.refused ? LEGACY_USE_REFUSED : LEGACY_USE_UNKNOWN
const LEGACY_USE_UNKNOWN = '結果が分かりませんでした。同じ特典と理由で［決める］を押すと、二重に使わずに確かめます。'
const LEGACY_USE_REFUSED = '結果が分かりませんでした。画面を読み直して、記録に出ているか見てください。'

/** 店ごとに画面の中身を新しく作る。前の店の画面は外れるので、遅い返事も続きの読み込みも今の店の画面の状態に書けない。 */
function VisitStampsForStore() {
  const { selectedAccountId } = useAccount()
  return <VisitStampsScreen key={selectedAccountId ?? ''} />
}

export default function VisitStampsV8() {
  return <Suspense fallback={<PageFrame kind="visit-stamps"><PageHeading headingSize="regular" title="来店スタンプ" /><div className={tpl.tabs} data-template-region="tabs"><Tabs label="来店スタンプの表示" items={STAMP_TABS.filter(item => item.key !== 'paper').map(item => ({ label: item.label, current: item.key === 'settings', onClick: () => { const url = new URL(window.location.href); url.searchParams.set('tab', item.key); window.location.assign(url.toString()) } }))} /></div><StampsWaiting settings preview><ListState kind="loading" /></StampsWaiting></PageFrame>}><VisitStampsForStore /></Suspense>
}
