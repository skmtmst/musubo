'use client'

import OperationTargetSummary from '@/components/shared/operation-target-summary'


import Toggle from '@/components/shared/toggle';
import { FolderDotName } from '@/components/shared/folder-dot'
import { notifySaved } from '@/components/shared/toast'
import CopyTextButton from '@/components/shared/copy-text-button'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Link2, MessageCircle, Plus } from 'lucide-react'
import { SettingsPage } from '@/components/templates'
import { CONNECTION_CRUMBS } from '@/components/layout/connection-crumbs'
import SettingsInnerNav from '@/components/layout/settings-inner-nav'
import Card from '@/components/shared/card'
import Button from '@/components/shared/button'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import Dialog from '@/components/shared/dialog'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import SectionHeader from '@/components/shared/section-header'
import Select from '@/components/shared/select'
import StatusBadge, { type StatusBadgeTone } from '@/components/shared/status-badge'
import Checkbox from '@/components/shared/checkbox'
import Radio, { RadioGroup } from '@/components/shared/radio'
import { Field } from '@/components/shared/form-controls'
import { TextField } from '@/components/shared/text-field'
import { RowActions } from '@/components/shared/row-actions'
import { DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { notifyToast } from '@/components/shared/toast'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { useAccount } from '@/contexts/account-context'
import { ApiError, describeSaveFailure, fetchApi } from '@/lib/api'
import { restaurantTestApi, type RestaurantMembership } from '@/lib/restaurant-test-api'
import type { RestaurantCloseNotificationSettings } from '@line-crm/shared'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import styles from './screen.module.css'
import TruncatedText from '@/components/shared/truncated-text'
import { isSaveConflict, withPermissionFailure } from '@/components/shared/api-error-message'
import TextLink from '@/components/shared/text-link'
import { EmptyCell } from '@/components/shared/empty-value'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'
import { formatNumber } from '@/lib/format'
import { useBookingMediaStoreSelection } from './use-store-selection'
import { channelStatus, MailForwardDialog, MEDIA_ORDER, type IntakeAddressState, type RestaurantChannel } from '@/v8/restaurant/inventory/public/channels/index'
import { formatAt } from '@/v8/restaurant/inventory/public/format/index'
import { Status } from '@/v8/restaurant/booking-kit/public/shell/index'
import MailUnavailableNotice from '@/v8/line-notifications/public/mail-unavailable-notice/index'

/*
 * ★V8 予約サイト・グルメ媒体（提案 E-4 `aSmph`。設定の中の1画面）。
 *
 * 店ごと×媒体ごとに「店舗ページの URL」「管理画面（ログイン）の URL」（https だけ）を持ち、
 * 他のサイトの空きを閉じるお知らせを出す媒体（closeOnBooking）を選ぶ。予約を受けないグルメ媒体も足せる。
 * LINE 予約を他のサイトに貼る URL と貼り付け用のコードは、口が `available:false` を返すあいだ
 * 「まだ使えません」の案内だけを出し、コピーしない（決まりで「準備中」とは書かない）。
 * 保存した URL は「今日のお店」の右の列と「空きを閉じるお知らせ」の［管理画面を開く ↗］に使われる。
 * 動きは BEHAVIOR.md。
 */

export type MediaRow = {
  code: string
  name: string
  acceptsReservations: boolean
  emailImportSupported?: boolean
  pageUrl: string | null
  loginUrl: string | null
  closeOnBooking: boolean
  version: number
}

export type ChannelState = {
  code: string
  status?: RestaurantChannel['status']
  verification?: RestaurantChannel['verification']
  storeCode?: string | null
  todayCount?: number | null
  lastReceivedAt?: string | null
  daysWithoutReceipt?: number | null
  receiveMethod?: RestaurantChannel['receiveMethod']
  emailImportSupported?: boolean
  emailImportEnabled?: boolean
  emailImportVersion?: number
  heldCount?: number
  expiringHeldCount?: number
  nearestHeldExpiresAt?: string | null
  daysUntilNearestHeldExpiry?: number | null
  overdueCount?: number
  upcomingExpiringCount?: number
  daysUntilNearestUpcomingHeldExpiry?: number | null
}

type ResumingTarget = {
  code: string
  name: string
  expectedVersion: number
  heldCount: number
  overdueCount: number
  upcomingExpiringCount: number
  daysUntilNearestUpcomingHeldExpiry: number | null
  alreadyEnabled: boolean
}

/** Google の予約は専用の画面で扱う。 */
const isGoogleMedium = (code: string) => code === 'google' || code === 'google_reservation'

/** 予約メールの取り込みを店舗×媒体ごとに止める・再開できる媒体か。 */
export function isEmailImportTarget(
  row: Pick<MediaRow, 'acceptsReservations' | 'code' | 'emailImportSupported'>,
  channel: ChannelState | undefined,
): boolean {
  if (!row.acceptsReservations || isGoogleMedium(row.code)) return false
  if (typeof row.emailImportSupported === 'boolean') return row.emailImportSupported
  if (typeof channel?.emailImportSupported === 'boolean') return channel.emailImportSupported
  return false
}

/** https だけ。ID・パスワード入りの URL は断る（口と同じ条件）。空は「消す」。 */
export function checkHttpsUrl(value: string): { ok: true; value: string | null } | { ok: false; message: string } {
  const text = value.trim()
  if (!text) return { ok: true, value: null }
  try {
    const url = new URL(text)
    if (url.protocol !== 'https:') return { ok: false, message: 'https:// で始まる URL を入れてください' }
    if (url.username || url.password) return { ok: false, message: 'ID やパスワードの入った URL は保存できません' }
    return { ok: true, value: url.href }
  } catch {
    return { ok: false, message: 'URL の形を確かめてください（https:// から）' }
  }
}

/** 表に出す URL（https:// と末尾を省き、↗ を付ける）。 */
export function shortUrl(url: string): string {
  return url.replace(/^https:\/\//, '')
}

/** 候補に無い媒体を、名前を入れて足す時の値。 */
const OTHER_MEDIUM = 'other-medium'
const NEW_MEDIUM_NOTE = '予約を受けないグルメ媒体（口コミ・紹介のサイトなど）を足します。予約メールは取り込みません。予約サイトは、予約メールを取り込むと自動で現れます。足したら行の「…」から URL を入れます。'

/** グルメ媒体のコード（gourmet_ で始まる英小文字・数字）。名前からは作れないので時刻から作る。 */
export function gourmetCode(now = Date.now()): string {
  return `gourmet_${now.toString(36)}`
}

type NoticeSettings = Pick<RestaurantCloseNotificationSettings, 'notifyReopen' | 'recipientMode' | 'membershipIds' | 'version'>

/** 知らせる相手の見え方。選んだスタッフは名前を「・」でつなぎ人数を添える。 */
export function recipientText(settings: Pick<NoticeSettings, 'recipientMode' | 'membershipIds'>, members: Array<Pick<RestaurantMembership, 'id' | 'staff_name'>>): string {
  if (settings.recipientMode === 'manager') return '店長'
  if (settings.recipientMode === 'selected') {
    const names = settings.membershipIds.map((id) => members.find((m) => m.id === id)?.staff_name).filter((name): name is string => !!name)
    return names.length > 0 ? `${names.join('・')}（${formatNumber(names.length)} 人）` : `選んだスタッフ（${formatNumber(settings.membershipIds.length)} 人）`
  }
  return '当日の責任者（いなければ店長）'
}

/** 知らせる相手になり得る人。当日の責任者は日によって変わるので、この店の全員から見る。 */
function noticeMembers(settings: Pick<NoticeSettings, 'recipientMode' | 'membershipIds'> | null, members: RestaurantMembership[]): RestaurantMembership[] {
  if (!settings) return []
  if (settings.recipientMode === 'manager') return members.filter((m) => m.role === 'store_manager')
  if (settings.recipientMode === 'selected') return members.filter((m) => settings.membershipIds.includes(m.id))
  return members
}

function sameNotice(a: NoticeSettings, b: NoticeSettings): boolean {
  return a.notifyReopen === b.notifyReopen && a.recipientMode === b.recipientMode && a.membershipIds.join(',') === b.membershipIds.join(',')
}

function sameRow(a: MediaRow, b: MediaRow): boolean {
  return a.pageUrl === b.pageUrl && a.loginUrl === b.loginUrl && a.closeOnBooking === b.closeOnBooking
}

/**
 * WEB005：再取得した行に、まだ保存していない入力を重ねる。入力中の行は
 * 自分の入力と（読み込んだときの）版を残し、ほかの行はサーバーの値にする。
 */
export function mergeReloadedRows(server: MediaRow[], current: MediaRow[], saved: MediaRow[] | null): MediaRow[] {
  return server.map((row) => {
    const mine = current.find((item) => item.code === row.code)
    const before = saved?.find((item) => item.code === row.code)
    return mine && before && !sameRow(before, mine) ? mine : row
  })
}

/** WEB004：1行の保存が通ったら、その行の版だけ進める（入力は残す）。 */
export function withSavedVersion(list: MediaRow[], code: string, version: number): MediaRow[] {
  return list.map((item) => (item.code === code ? { ...item, version } : item))
}

function MediaName({ name }: { name: string }) {
  return <FolderDotName>
    <span className={styles.nameCell}>
      <span className={styles.mark} aria-hidden="true">{name.slice(0, 1)}</span>
      <span className={styles.name}><TruncatedText value={String(name ?? '')} /></span>
    </span>
  </FolderDotName>
}

function UrlCell({ url, label }: { url: string | null; label: string }) {
  if (!url) return <EmptyCell />
  return (
    <TextLink external truncate className={styles.url} href={url} title={url}>
      {label}
    </TextLink>
  )
}

function isStoreMismatch(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 400 || error.status === 404) && error.code === 'restaurant_store_mismatch'
}

export default function BookingMediaPage() {
  const { selectedAccountId } = useAccount()
  const storeSelection = useBookingMediaStoreSelection(selectedAccountId)
  return <BookingMediaBody key={JSON.stringify([selectedAccountId, storeSelection.id])} storeSelection={storeSelection} />
}

function BookingMediaBody({ storeSelection }: { storeSelection: ReturnType<typeof useBookingMediaStoreSelection> }) {
  const saveErrors = useSaveFormErrors()
  usePageTitle('予約サイト・グルメ媒体')
  usePageCrumbs(CONNECTION_CRUMBS)
  /* 設定の中のメニューは型の SettingsPage が白い板の中に置く（ほかの設定の画面と同じ）。 */
  const { selectedAccountId } = useAccount()
  const role = useStaffRole()
  const canManage = canManageRole(role)
  const lockReason = usePermissionLockReason(canManage, 'manager')
  /* 表示中の店舗を変えるのも書き込みなので、閲覧のみの人には理由を出す。 */
  const storeLock = usePermissionLockReason(role !== 'viewer')
  const readOnlyNotice = role === 'viewer' ? <ReadOnlyNotice /> : undefined

  const { stores, storeId } = storeSelection
  const setStoreId = storeSelection.choose
  const mounted = useRef(true)
  const loadedMedia = useRef(false)
  const loadedNotice = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [saved, setSaved] = useState<MediaRow[] | null>(null)
  const savedRef = useRef<MediaRow[] | null>(null)
  savedRef.current = saved
  /* WEB005：保存していない変更があるまま店舗を変えるときは確かめる。 */
  const [pendingStoreId, setPendingStoreId] = useState<string | null>(null)
  const [rows, setRows] = useState<MediaRow[]>([])
  const [channels, setChannels] = useState<ChannelState[]>([])
  const [loadError, setLoadError] = useState<unknown>(null)
  const [link, setLink] = useState<{ url: string; html: string; available: boolean } | null>(null)
  const [linkError, setLinkError] = useState('')
  const [linkSetupRequired, setLinkSetupRequired] = useState(false)
  const [linkAsked, setLinkAsked] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [editing, setEditing] = useState<MediaRow | null>(null)
  const [editPage, setEditPage] = useState('')
  const [editLogin, setEditLogin] = useState('')
  const [editErrors, setEditErrors] = useState<{ page?: string; login?: string }>({})
  const [adding, setAdding] = useState(false)
  const [addName, setAddName] = useState('')
  const [addCode, setAddCode] = useState('')
  const [addError, setAddError] = useState('')
  const [addNameError, setAddNameError] = useState('')
  const [addBusy, setAddBusy] = useState(false)
  /* キャンセルで席が空いたときの「もう開けてよい」と、知らせる相手（店ごと）。 */
  const [noticeSaved, setNoticeSaved] = useState<NoticeSettings | null>(null)
  const [notice, setNotice] = useState<NoticeSettings | null>(null)
  const [membersError,setMembersError]=useState(false)
  const [membersRetry,setMembersRetry]=useState(0)
  const [members, setMembers] = useState<RestaurantMembership[]>([])
  const [picking, setPicking] = useState<Pick<NoticeSettings, 'recipientMode' | 'membershipIds'> | null>(null)
  const [pickError, setPickError] = useState('')
  const [resuming, setResuming] = useState<ResumingTarget | null>(null)
  const [stopping, setStopping] = useState<MediaRow | null>(null)
  const [resumeHeldAction, setResumeHeldAction] = useState<'import' | 'archive'>('import')
  const [resumeError, setResumeError] = useState('')
  const [togglingCode, setTogglingCode] = useState<string | null>(null)
  /* 一休をつなぐ窓（店のメールからの自動転送）。 */
  const [forwarding, setForwarding] = useState(false)
  const [intake, setIntake] = useState<IntakeAddressState>({ status: 'loading' })
  const [issuing, setIssuing] = useState(false)

  /*
   * WEB005：読み直し（媒体を足したあとなど）は、まだ保存していない行の入力を消さない。
   * 入力中の行は自分の入力と版を残し、ほかの行だけサーバーの値にする。
   * 窓を開いている間の読み直し（background）は、失敗や競合の表示に触れない。遅れて届いた古い答えは捨てる。
   */
  const loadSeq = useRef(0)
  const load = useCallback(async (options?: { keepEdits?: boolean; background?: boolean }) => {
    if (!selectedAccountId || !storeId) return
    const seq = ++loadSeq.current
    try {
      const [links, channelRows] = await Promise.all([
        restaurantTestApi.mediaLinks(selectedAccountId, storeId),
        fetchApi<{ success: true; data: ChannelState[] }>(`/api/restaurant-test/channels?account_id=${encodeURIComponent(selectedAccountId)}&storeId=${encodeURIComponent(storeId)}`)
          .then((res) => res.data),
      ])
      if (!mounted.current || seq !== loadSeq.current) return
      const next = links.data.map((row) => ({
        code: row.code,
        name: row.name,
        acceptsReservations: !!row.acceptsReservations,
        ...(row.emailImportSupported !== undefined ? { emailImportSupported: !!row.emailImportSupported } : {}),
        pageUrl: row.pageUrl,
        loginUrl: row.loginUrl,
        closeOnBooking: !!row.closeOnBooking,
        version: row.version,
      }))
      if (options?.keepEdits) {
        setRows((current) => mergeReloadedRows(next, current, savedRef.current))
      } else {
        setRows(next)
      }
      loadedMedia.current = true
      setSaved(next); setChannels(channelRows); setLoadError(null)
      if (!options?.background) setConflict(false)
    } catch (caught) {
      if (!mounted.current || options?.background || seq !== loadSeq.current) return
      if (isStoreMismatch(caught)) await storeSelection.recheckContext()
      if (!mounted.current) return
      const fieldFailure = saveErrors.capture(caught)

      { if (!fieldFailure)
      setLoadError(caught) }
    }
  }, [selectedAccountId, storeId, saveErrors, storeSelection.recheckContext])
  useEffect(() => { if (!loadedMedia.current) void load() }, [load]);


  const loadNotice = useCallback(async () => {
    if (!selectedAccountId || !storeId) return
    try {
      const res = await restaurantTestApi.closeNotificationSettings(selectedAccountId, storeId)
      if (!mounted.current) return
      loadedNotice.current = true
      const next = { notifyReopen: res.data.notifyReopen, recipientMode: res.data.recipientMode, membershipIds: res.data.membershipIds, version: res.data.version }
      setNoticeSaved(next); setNotice(next)
    } catch (saveFailure) {
      if (!mounted.current) return
      if (isStoreMismatch(saveFailure)) { await storeSelection.recheckContext(); return }
      const fieldFailure = saveErrors.capture(saveFailure)
      setNoticeSaved(null); { if (!fieldFailure) setNotice(null) }
    }
  }, [selectedAccountId, storeId, saveErrors, storeSelection.recheckContext])
  useEffect(() => { if (!loadedNotice.current) void loadNotice() }, [loadNotice])

  /* 選べるスタッフ：この店の担当（店を決めていない人を含む）で、有効な人。 */
  useEffect(() => {
    let current = true
    if (!selectedAccountId || !storeId) return
    void restaurantTestApi.snapshot(selectedAccountId, { limit: 1, offset: 0 })
      .then((res) => { if (current) {setMembersError(false);setMembers(res.data.memberships.filter((m) => m.status === 'active' && (m.store_id === null || m.store_id === storeId)));} })
      .catch(() => { if (current) setMembersError(true) })
    return () => { current = false }
  }, [selectedAccountId, storeId,membersRetry])

  /* 貼り付け用の URL は管理者だけが出せる口（POST）。担当者には案内だけ。 */
  useEffect(() => {
    let current = true
    if (!selectedAccountId || !storeId || role === null || !canManageRole(role)) return
    void restaurantTestApi.reservationLink(selectedAccountId, storeId)
      .then((res) => { if (current) { setLink(res.data); setLinkError(''); setLinkSetupRequired(false) } })
      .catch((caught) => {
        if (!current) return
        setLink(null)
        setLinkSetupRequired(caught instanceof ApiError && caught.status === 503)
        setLinkError(caught instanceof ApiError && caught.status === 503 ? 'お客さま向けの予約ページの設定がまだ無いため、URL を出せません。' : '予約ページの URL を読み込めませんでした。')
      })
    return () => { current = false }
  }, [selectedAccountId, storeId, role])

  const dirty = useMemo(() => {
    if (!saved) return [] as MediaRow[]
    return rows.filter((row) => {
      const before = saved.find((s) => s.code === row.code)
      return !before || !sameRow(before, row)
    })
  }, [rows, saved])

  const noticeDirty = !!notice && !!noticeSaved && !sameNotice(notice, noticeSaved)
  const changes = dirty.length + (noticeDirty ? 1 : 0)

  /* 保存していない変更があるまま離れるときは確かめる。 */
  const { leaveTarget, confirmLeave, cancelLeave } = useUnsavedGuard({ dirty: changes > 0, busy: saving })

  const ikyu = channels.find((item) => item.code === 'ikyu')
  const ikyuConnected = ikyu?.verification?.status === 'connected' || Boolean(ikyu?.lastReceivedAt)
  /* お知らせの対象は、この画面に出ている予約サイトだけ（使っていないサイトの分まで知らせない）。止める時は、出ていない分もまとめて止める。 */
  const listed = rows.filter((row) => row.acceptsReservations && ((isEmailImportTarget(row, channels.find((item) => item.code === row.code)) && (row.code !== 'ikyu' || ikyuConnected)) || row.pageUrl || row.loginUrl))
  const bookable = listed.length ? listed : rows.filter((row) => row.acceptsReservations)
  const closeOn = rows.some((row) => row.acceptsReservations && row.closeOnBooking)
  const setRow = (code: string, patch: Partial<MediaRow>) => setRows((list) => list.map((row) => (row.code === code ? { ...row, ...patch } : row)))
  const setAllClose = (on: boolean) => setRows((list) => list.map((row) => (row.acceptsReservations && (!on || bookable.some((item) => item.code === row.code)) ? { ...row, closeOnBooking: on } : row)))

  const openEdit = (row: MediaRow) => {
    setEditing(row); setEditPage(row.pageUrl ?? ''); setEditLogin(row.loginUrl ?? ''); setEditErrors({})
  }
  const applyEdit = () => {
    if (!editing) return
    const page = checkHttpsUrl(editPage)
    const login = checkHttpsUrl(editLogin)
    /* 候補から選んだ媒体は、どちらかの URL が入って初めて一覧に並ぶ。空のまま閉じて何も起きないのを防ぐ。 */
    const nothingToAdd = page.ok && login.ok && !page.value && !login.value && addableRows.some((row) => row.code === editing.code)
    const errors = { page: !page.ok ? page.message : nothingToAdd ? 'どちらかの URL を入れてください' : undefined, login: !login.ok ? login.message : undefined }
    setEditErrors(errors)
    if (!page.ok || !login.ok || nothingToAdd) {
      const field = document.getElementById(!page.ok || nothingToAdd ? 'media-page-url' : 'media-login-url')
      field?.focus(); field?.scrollIntoView({ block: 'center' })
      return
    }
    setRow(editing.code, { pageUrl: page.value, loginUrl: login.value })
    setEditing(null)
  }

  const addMedium = async () => {
    const name = addName.trim()
    if (!name) {
      setAddNameError('媒体の名前を入れてください')
      const field = document.getElementById('media-name')
      field?.focus(); field?.scrollIntoView({ block: 'center' })
      return
    }
    setAddNameError('')
    if (!selectedAccountId) return
    setAddBusy(true); setAddError('')
    try {
      await restaurantTestApi.addGourmetMedia(selectedAccountId, { code: gourmetCode(), name })
      setAdding(false); setAddName('')
      notifyToast(`グルメ媒体「${name}」を足しました。URL は行の「…」から入れます`)
      await load({ keepEdits: true })
    } catch (caught) {
      const fieldFailure = saveErrors.capture(caught)

      { if (!fieldFailure)
      setAddError(caught instanceof ApiError && caught.status === 409 ? '同じ媒体が登録済みです' : '媒体を足せませんでした。もう一度お試しください') }
    } finally {
      setAddBusy(false)
    }
  }

  const save = async () => {
    if (!selectedAccountId || !storeId || changes === 0) return
    setSaving(true); setSaveError('')
    loadSeq.current += 1
    try {
      for (const row of dirty) {
        const res = await restaurantTestApi.saveMediaLink(selectedAccountId, row.code, {
          storeId, pageUrl: row.pageUrl, loginUrl: row.loginUrl, closeOnBooking: row.acceptsReservations && row.closeOnBooking, expectedVersion: row.version,
        })
        if (!mounted.current) return
        /*
         * WEB004：1行ずつ保存できた分は、その場で新しい版と保存済みの値にする。
         * 途中の行で失敗して再試行したとき、保存できた行を古い版で再送して 409 にしない。
         * 入力（rows）は消さず、版だけ進める。
         */
        const version = res.data?.version
        if (typeof version === 'number') {
          const savedRow = { ...row, version }
          setRows((list) => withSavedVersion(list, row.code, version))
          setSaved((list) => list ? list.map((item) => (item.code === row.code ? savedRow : item)) : list)
        }
      }
      if (notice && noticeDirty) {
        const res = await restaurantTestApi.saveCloseNotificationSettings(selectedAccountId, {
          storeId, notifyReopen: notice.notifyReopen, recipientMode: notice.recipientMode,
          membershipIds: notice.recipientMode === 'selected' ? notice.membershipIds : [], expectedVersion: notice.version,
        })
        if (!mounted.current) return
        const version = (res as { data?: { version?: number } } | undefined)?.data?.version
        if (typeof version === 'number') {
          const next = { ...notice, version }
          setNotice(next); setNoticeSaved(next)
        }
      }
      notifySaved('予約サイト・グルメ媒体の設定を保存しました')
      await Promise.all([load(), loadNotice()])
    } catch (caught) {
      if (!mounted.current) return
      if (isStoreMismatch(caught)) {
        await storeSelection.recheckContext()
        if (mounted.current) setSaveError('別の画面で表示中の店舗が変わった可能性があります。入力は残しています。店舗を確認してから、もう一度保存してください。')
        return
      }
      const fieldFailure = saveErrors.capture(caught);

      if (caught instanceof ApiError && caught.status === 409) setConflict(true)
      else { if (!fieldFailure) setSaveError(caught instanceof ApiError && caught.status === 400 ? 'URL は https:// で始まるものだけ保存できます。行の「…」から直してください。' : withPermissionFailure(caught, describeSaveFailure(caught), 'store')) }
      /* 途中まで保存できた行があるので、版を読み直す（入力は残す）。 */
    } finally {
      setSaving(false)
    }
  }

  const refreshForward = useCallback(() => { void load({ keepEdits: true, background: true }) }, [load])
  const startForward = (verificationId: string) => {
    if (!canManage || !selectedAccountId || !storeId) return
    void fetchApi(`/api/restaurant-test/media-verifications/${encodeURIComponent(verificationId)}/start?account_id=${encodeURIComponent(selectedAccountId)}`, { method: 'POST', body: JSON.stringify({ storeId }) })
      .finally(() => { if (mounted.current) void load({ keepEdits: true, background: true }) }).catch(() => undefined)
  }

  const askLink = () => setLinkAsked(true)

  const openResumeDialog = (row: MediaRow, channel: ChannelState | undefined) => {
    if (!canManage) return
    setResuming({
      code: row.code,
      name: row.name,
      expectedVersion: channel?.emailImportVersion ?? 0,
      heldCount: channel?.heldCount ?? 0,
      overdueCount: channel?.overdueCount ?? (channel?.daysUntilNearestHeldExpiry === 0 ? channel?.expiringHeldCount ?? 0 : 0),
      upcomingExpiringCount: channel?.upcomingExpiringCount ?? (channel?.daysUntilNearestHeldExpiry ? channel.expiringHeldCount ?? 0 : 0),
      daysUntilNearestUpcomingHeldExpiry: channel?.daysUntilNearestUpcomingHeldExpiry ?? (channel?.daysUntilNearestHeldExpiry || null),
      alreadyEnabled: channel?.emailImportEnabled !== false,
    })
    setResumeHeldAction('import')
    setResumeError('')
  }

  const stopEmailImport = async (row: MediaRow, channel: ChannelState | undefined) => {
    if (!canManage || !selectedAccountId || !storeId || togglingCode !== null) return
    setTogglingCode(row.code)
    setSaveError('')
    try {
      await fetchApi<{
        success: true
        data: {
          emailImportEnabled: boolean
          emailImportVersion: number
          heldCount: number
        }
      }>(`/api/restaurant-test/media-email-import/${encodeURIComponent(row.code)}?account_id=${encodeURIComponent(selectedAccountId)}`, {
        method: 'PUT',
        body: JSON.stringify({
          storeId,
          enabled: false,
          expectedVersion: channel?.emailImportVersion ?? 0,
        }),
      })
      if (!mounted.current) return
      notifySaved(`「${row.name}」の接続を解除しました。解除中に届いた予約メールは最長30日保管します`)
      await load({ keepEdits: true })
    } catch (caught) {
      if (!mounted.current) return
      if (isStoreMismatch(caught)) {
        await storeSelection.recheckContext()
        if (mounted.current) setSaveError('別の画面で表示中の店舗が変わった可能性があります。店舗を確認してから、もう一度操作してください。')
        return
      }
      if (isSaveConflict(caught)) {
        setConflict(true)
        return
      }
      setSaveError(withPermissionFailure(caught, describeSaveFailure(caught), 'store'))
    } finally {
      if (mounted.current) setTogglingCode(null)
    }
  }

  const confirmResume = async () => {
    if (!resuming || !selectedAccountId || !storeId || togglingCode !== null) return
    const target = resuming
    setTogglingCode(target.code)
    setResumeError('')
    setSaveError('')
    try {
      const res = await fetchApi<{
        success: true
        data: {
          importedCount: number
          archivedCount: number
          failedHeldCount: number
        }
      }>(`/api/restaurant-test/media-email-import/${encodeURIComponent(target.code)}?account_id=${encodeURIComponent(selectedAccountId)}`, {
        method: 'PUT',
        body: JSON.stringify({
          storeId,
          enabled: true,
          expectedVersion: target.expectedVersion,
          heldAction: resumeHeldAction,
        }),
      })
      if (!mounted.current) return
      setResuming(null)
      if ((res.data?.failedHeldCount ?? 0) > 0) {
        setSaveError(`「${target.name}」はつなぎ直しましたが、保留中のメールのうち ${formatNumber(res.data.failedHeldCount)} 通を処理できませんでした。時間をおいて「…」の［保留を取り込む］からやり直してください。`)
      } else if (resumeHeldAction === 'import') {
        notifySaved(
          (res.data?.importedCount ?? 0) > 0
            ? `「${target.name}」をつなぎ直し、保留分 ${formatNumber(res.data.importedCount)} 通を取り込みました`
            : `「${target.name}」の予約メールをつなぎ直しました`,
        )
      } else {
        notifySaved(
          (res.data?.archivedCount ?? 0) > 0
            ? `「${target.name}」をつなぎ直しました（保留分 ${formatNumber(res.data.archivedCount)} 通は取り込まず保管のみにしました）`
            : `「${target.name}」の予約メールをつなぎ直しました`,
        )
      }
      await load({ keepEdits: true })
    } catch (caught) {
      if (!mounted.current) return
      if (isStoreMismatch(caught)) {
        setResuming(null)
        await storeSelection.recheckContext()
        if (mounted.current) setSaveError('別の画面で表示中の店舗が変わった可能性があります。店舗を確認してから、もう一度操作してください。')
        return
      }
      if (isSaveConflict(caught)) {
        setResuming(null)
        setConflict(true)
        return
      }
      setResumeError(withPermissionFailure(caught, describeSaveFailure(caught), 'store'))
    } finally {
      if (mounted.current) setTogglingCode(null)
    }
  }


  const navigationLeaveDialog = (<UnsavedLeaveDialog
        open={leaveTarget !== null}
        subject="予約サイト・グルメ媒体の変更"
        busy={saving}
        onCancel={() => { if (!saving) cancelLeave() }}
        onConfirm={() => { confirmLeave() }}
      />)
  const storeLeaveDialog = (<UnsavedLeaveDialog
        open={pendingStoreId !== null}
        subject="予約サイト・グルメ媒体の変更"
        action="switch"
        busy={saving}
        onCancel={() => setPendingStoreId(null)}
        onConfirm={() => { if (pendingStoreId) setStoreId(pendingStoreId); setPendingStoreId(null) }}
      />)
  const storePicker = stores.length > 1 || (!storeSelection.id && stores.length > 0) ? (
    <EntitySelect aria-label="店舗" noun="店舗" placeholder="店舗を選んでください" valuePrefix="店舗：" hideSelectedMeta size="content" value={storeSelection.id} disabled={storeSelection.switching || role === null} lockedReason={storeLock} onChange={(value) => { if (storeLock || value === storeSelection.id) return; if (changes > 0) setPendingStoreId(value); else setStoreId(value) }} options={[...stores.map(store => ({ ...entityOptionMetadata(store), value: store.id, label: store.name, hint: `${store.status === 'paused' ? '一時停止' : '現役'} · ID: ${store.id}` }))]} />
  ) : null
  if (!storeId) {
    const desired = stores.find(store => store.id === storeSelection.id)
    return <><SettingsPage layout="narrow-nav" boardId="aSmph" title="予約サイト・グルメ媒体" notice={readOnlyNotice} actions={storePicker} navigation={<SettingsInnerNav inline />}>
      {storeSelection.status === 'loading' ? <ListState kind="loading" title="店舗を確認しています" />
        : storeSelection.status === 'error' ? <ListState kind="error" title="店舗を読み込めませんでした" error={storeSelection.error} onRetry={storeSelection.refresh} />
        : <>
          {storeSelection.error ? <ListState kind="error" title="表示店舗を確認できませんでした" error={storeSelection.error} onRetry={() => storeSelection.recheckContext()} /> : null}
          {desired && storeSelection.requiresSwitch ? <Notice tone="warn" action={<Button widthReserve="idle" disabled={role === null} lockedReason={storeLock} onClick={() => { if (!storeLock) storeSelection.switchContext() }} busy={storeSelection.switching}>この店舗に切り替えて表示する</Button>}>
            {storeSelection.changedElsewhere ? '別の画面で表示中の店舗が変わりました。' : 'ログイン中の表示店舗と、このアカウントの店舗が違います。'}「{desired.name}」を表示すると、管理画面全体の表示店舗も切り替わります。保存していない入力は残しています。
          </Notice> : !desired ? <ListState kind="empty" title={stores.length ? '店舗を選んでください' : 'このアカウントに関連する店舗がありません'} description={stores.length ? '保管済みを除いた、このアカウントの店舗から選べます。' : '店舗の設定で、現在のLINE公式アカウントとの関連付けを確認してください。'} /> : null}
        </>}
    </SettingsPage>{navigationLeaveDialog}{storeLeaveDialog}</>
  }

  const expiringWarnings = rows.flatMap((row) => {
    const channel = channels.find((item) => item.code === row.code)
    if (!isEmailImportTarget(row, channel)) return []
    const expiringHeldCount = channel?.expiringHeldCount ?? 0
    const daysUntilNearestHeldExpiry = channel?.daysUntilNearestHeldExpiry ?? null
    const overdueCount = channel?.overdueCount ?? (daysUntilNearestHeldExpiry === 0 ? expiringHeldCount : 0)
    const upcomingCount = channel?.upcomingExpiringCount ?? (daysUntilNearestHeldExpiry ? expiringHeldCount : 0)
    const upcomingDays = channel?.daysUntilNearestUpcomingHeldExpiry ?? (daysUntilNearestHeldExpiry || null)
    const common = { code: row.code, row, channel, enabled: channel?.emailImportEnabled !== false }
    return [
      ...(overdueCount > 0 ? [{ ...common, kind: 'overdue' as const, count: overdueCount, days: 0 }] : []),
      ...(upcomingCount > 0 && upcomingDays !== null ? [{ ...common, kind: 'upcoming' as const, count: upcomingCount, days: upcomingDays }] : []),
    ]
  })

  /* つなげる予約サイトだけを表に出す。ほかは、リンクを持つものとお店が足したものだけ下の欄に出す。 */
  const mediaOrder = (code: string) => { const at = (MEDIA_ORDER as readonly string[]).indexOf(code); return at < 0 ? MEDIA_ORDER.length : at }
  const connectedRows = rows.filter((row) => isEmailImportTarget(row, channels.find((item) => item.code === row.code)))
    .sort((a, b) => mediaOrder(a.code) - mediaOrder(b.code))
  const otherRows = rows.filter((row) => !connectedRows.includes(row) && (row.code.startsWith('gourmet_') || row.pageUrl || row.loginUrl || dirty.some((item) => item.code === row.code)))

  /* まだリンクが無い媒体は「媒体を足す」の候補にする。Google は専用の画面があるので出さない。 */
  const addableRows = rows.filter((row) => !isGoogleMedium(row.code) && !connectedRows.includes(row) && !otherRows.includes(row))
  const addingRow = addableRows.find((row) => row.code === addCode)
  const addsOther = !addingRow
  const confirmAdd = () => {
    if (!addingRow) return addMedium()
    setAdding(false)
    openEdit(addingRow)
  }

  const openForward = () => {
    if (!canManage || !selectedAccountId || !storeId) return
    setForwarding(true)
    setIntake({ status: 'loading' })
    void restaurantTestApi.listIntakeAddresses(selectedAccountId, storeId)
      .then((res) => { if (mounted.current) setIntake(res.data?.[0] ? { status: 'ready', address: res.data[0].address } : { status: 'none' }) })
      .catch(() => { if (mounted.current) setIntake({ status: 'error' }) })
  }
  const issueAddress = () => {
    if (!canManage || !selectedAccountId || !storeId || issuing) return
    setIssuing(true)
    void restaurantTestApi.issueIntakeAddress(selectedAccountId, storeId)
      .then((res) => { if (mounted.current && res.data?.address) setIntake({ status: 'ready', address: res.data.address }) })
      .catch((caught: unknown) => { if (mounted.current) { setForwarding(false); setSaveError(withPermissionFailure(caught, '取り込みアドレスを発行できませんでした。', 'store')) } })
      .finally(() => { if (mounted.current) setIssuing(false) })
  }

  let table
  if (loadError && !saved) table = <ListState kind="error" title="媒体を読み込めませんでした" error={loadError} onRetry={() => load()} />
  else if (!saved) table = <ListState kind="loading" />
  else if (connectedRows.length === 0) table = <p className={styles.text}>まだつないでいる予約サイトはありません。</p>
  else {
    table = (
      <DataTable density="media" columnWeights={[3, 2, 2, 1, 1]} className={styles.table} data-design="booking-media">
        <thead>
          <TableHeadRow>
            <Th truncate>媒体</Th>
            <Th className={styles.stateCell}>状態</Th>
            <Th className={styles.stateCell}>最後に届いた</Th>
            <Th className={styles.stateCell}>今日</Th>
            <Th className={styles.colMenu}><span className="sr-only">操作</span></Th>
          </TableHeadRow>
        </thead>
        <tbody>
          {connectedRows.map((row) => {
            const channel = channels.find((c) => c.code === row.code)
            const enabled = channel?.emailImportEnabled !== false
            const heldCount = channel?.heldCount ?? 0
            const state = channelStatus({ verification: channel?.verification, status: channel?.status ?? 'preparing', daysWithoutReceipt: channel?.daysWithoutReceipt ?? null, receiveMethod: channel?.receiveMethod ?? 'email_forward' })
            const connection = !enabled ? <StatusBadge tone="neutral">{heldCount > 0 ? `接続解除中（保留 ${formatNumber(heldCount)} 通）` : '接続解除中'}</StatusBadge>
                  : state.tone ? <StatusBadge tone={state.tone}>{state.label}</StatusBadge> : <Status value={state.value} label={state.label} />
            const preparing = !channel || (channel.status === 'preparing' && channel.verification?.status !== 'connected')
            const changed = dirty.some((d) => d.code === row.code)
            const connect = row.code === 'ikyu' && preparing && enabled ? <PermissionGatedButton size="compact" allowed={canManage} onClick={openForward}>{channel?.verification ? 'つづける' : 'つなぐ'}</PermissionGatedButton> : null
            return (
              <Tr key={row.code} data-dirty={changed || undefined}>
                <Td><MediaName name={row.name} /><span className={styles.mobileState}>{connection}{connect ? <span>{connect}</span> : null}<span className={styles.text}>{preparing ? null : `最後 ${channel?.lastReceivedAt ? formatAt(channel.lastReceivedAt) : 'まだ'}・今日 ${channel?.todayCount == null ? '—' : `${formatNumber(channel.todayCount)}件`}`}</span></span></Td>
                <Td className={styles.stateCell}>{connect ? <span className={styles.connectState}>{connection}{connect}</span> : connection}</Td>
                <Td className={styles.stateCell}>{preparing ? <EmptyCell /> : channel?.lastReceivedAt ? formatAt(channel.lastReceivedAt) : 'まだ'}</Td>
                <Td className={styles.stateCell}>{preparing || channel?.todayCount == null ? <EmptyCell /> : `${formatNumber(channel.todayCount)}件`}</Td>
                <Td className={styles.colMenu}>
                  <RowActions
                    subjectName={row.name}
                    menuLockedReason={canManage ? undefined : lockReason}
                    menuButtonProps={togglingCode !== null || (!canManage && !lockReason) ? { disabled: true } : undefined}
                    menuItems={canManage ? [
                      { id: 'edit', label: 'リンクを変更する', onSelect: () => openEdit(row) },
                      ...(row.code === 'ikyu' && enabled ? [{ id: 'forward', label: 'つなぎ方を見る', onSelect: openForward }] : []),
                      ...(enabled && heldCount > 0 ? [{ id: 'held', label: `保留の ${formatNumber(heldCount)} 通を取り込む`, onSelect: () => openResumeDialog(row, channel) }] : []),
                      enabled
                        ? { id: 'disconnect', group: 'destructive' as const, label: '接続解除', onSelect: () => setStopping(row) }
                        : { id: 'reconnect', label: 'もう一度つなぐ', onSelect: () => openResumeDialog(row, channel) },
                    ] : []}
                  />
                </Td>
              </Tr>
            )
          })}
        </tbody>
      </DataTable>
    )
  }

  const showSaveBar = canManage && (changes > 0 || saving)
  const saveBarActions = (
    <>
      <Button onClick={() => { if (saved) setRows(saved); if (noticeSaved) setNotice(noticeSaved); setSaveError('') }} disabled={saving}>キャンセル</Button>
      <Button variant="primary" onClick={() => void save()} busy={saving} busyLabel="保存中…" disabled={changes === 0 || saving} title={changes === 0 ? '変えた所がありません' : undefined}>
        <Check size={16} aria-hidden="true" />保存する
      </Button>
    </>
  )
  const saveBarStatus = changes > 0 ? <span aria-live="polite">{dirty.length > 0 ? `変えた媒体 ${formatNumber(dirty.length)} 件${noticeDirty ? '・知らせの設定' : ''}（まだ保存していません）` : '知らせの設定を変えました（まだ保存していません）'}</span> : undefined

  const closeTargets = rows.filter((row) => row.acceptsReservations && row.closeOnBooking).map((row) => row.name)

  return (
    <SaveErrorScope errors={saveErrors}><>
      {membersError?<ListState kind="error" title="知らせるスタッフを読み込めませんでした" onRetry={()=>setMembersRetry(n=>n+1)}/>:null}
      <SettingsPage
          layout="narrow-nav"
          boardId="aSmph"
          navigation={<SettingsInnerNav inline />}
          saveActions={showSaveBar ? saveBarActions : undefined}
          saveStatus={showSaveBar ? saveBarStatus : undefined}
          title="予約サイト・グルメ媒体"
          notice={readOnlyNotice}
          help="店ごとに、予約サイト・グルメ媒体の店舗ページと管理画面（ログイン）の URL を持ちます。管理画面の URL は「今日のお店」と「空きを閉じるお知らせ」の［管理画面を開く］に使います。"
      explanation="他の予約サイトの空き枠は自動で変更しません。LINE や電話で予約が入ったら、他のサイトの同じ時刻の空きを閉じるお知らせを出します。"
          actions={(
            <span className={styles.headActions}>
              {storePicker}
            </span>
          )}
        >
        <div className={styles.body}>
          {storeSelection.contextId === null && storeSelection.id && role !== null ? <Notice tone="info" action={<PermissionGatedButton allowed={role !== 'viewer' && !storeLock} widthReserve="idle" onClick={() => storeSelection.switchContext(true)} busy={storeSelection.switching}>この店舗を表示店舗にする</PermissionGatedButton>}>この画面では「{stores.find(store => store.id === storeSelection.id)?.name}」の設定を表示しています。ほかの予約画面でも使う場合は、表示店舗に指定できます。</Notice> : null}
          {conflict ? (
            <Notice tone="warn" role="alert" action={<Button size="compact" onClick={() => load()} busyLabel="読み込んでいます…" widthReserve="idle">もう一度読み込む</Button>}>
              ほかの人が先にこの店の媒体の設定を変えました。読み直してから、もう一度変えてください。
            </Notice>
          ) : null}
          {saveError ? <Notice tone="danger" role="alert">{saveError}</Notice> : null}
          {expiringWarnings.map((item) => (
            <Notice
              key={`${item.code}-${item.kind}`}
              tone="warn"
              role="status"
              action={item.kind === 'upcoming' && role !== null && !item.enabled && (item.channel?.heldCount ?? 0) > 0 ? (
                <PermissionGatedButton size="compact" allowed={canManage} need="manager" onClick={() => openResumeDialog(item.row, item.channel)}>
                  つなぎ直す・保管を選ぶ
                </PermissionGatedButton>
              ) : undefined}
            >
              {item.kind === 'overdue'
                ? `「${item.row.name}」で解除中に受け取った予約メール ${formatNumber(item.count)} 通は保管期限を過ぎました。自動で削除します。`
                : `「${item.row.name}」で解除中に受け取った予約メール ${formatNumber(item.count)} 通が、あと ${formatNumber(item.days)} 日で保管期限（最長30日）を迎えます。期限を過ぎると自動で削除します。${item.enabled ? '' : '［もう一度つなぐ］からまとめて取り込むか、取り込まず保管だけにするかを選んでください。'}`}
            </Notice>
          ))}

          <section className={styles.section} aria-label="つないでいる媒体">
            <SectionHeader
              title="つないでいる媒体"
              help="予約サイトは予約メールを取り込み、グルメ媒体（予約を受けない）は URL だけを持ちます。URL は https:// で始まるものだけ保存できます。"
              helpLabel="つないでいる媒体の説明"
            />
            {table}
            <p className={styles.text}>つなぎ方と、読めなかったメールは <TextLink href="/restaurant-test/inventory?tab=channels">予約枠・休業日 › 予約経路の連携</TextLink> で見られます。</p>
          </section>

          <section className={styles.section} aria-label="ほかの媒体のリンク">
            <SectionHeader
              title="ほかの媒体のリンク"
              help="予約は取り込まず、リンクだけを持つ媒体です。ダッシュボードの「予約サイト・グルメ媒体」から開けます。"
              helpLabel="ほかの媒体のリンクの説明"
              actions={<PermissionGatedButton size="compact" allowed={canManage} onClick={() => { setAdding(true); setAddName(''); setAddCode(addableRows[0]?.code ?? ''); setAddError(''); setAddNameError('') }}><Plus size={16} aria-hidden="true" />媒体を足す</PermissionGatedButton>}
            />
            {otherRows.length === 0 ? <p className={styles.text}>まだありません。</p> : <ul className={styles.linkList}>
              {otherRows.map((row) => <li key={row.code} className={styles.linkRow} data-dirty={dirty.some((item) => item.code === row.code) || undefined}>
                <MediaName name={row.name} />
                <span className={styles.linkCells}>{row.pageUrl ? <UrlCell url={row.pageUrl} label="店舗ページ" /> : null}{row.loginUrl ? <UrlCell url={row.loginUrl} label="管理画面" /> : null}</span>
                <RowActions subjectName={row.name} menuLockedReason={canManage ? undefined : lockReason} menuButtonProps={!canManage && !lockReason ? { disabled: true } : undefined}
                  menuItems={canManage ? [{ id: 'edit', label: 'リンクを変更する', onSelect: () => openEdit(row) }] : []} />
              </li>)}
            </ul>}
          </section>

          <section className={styles.section} aria-label="LINE 予約を他のサイトに貼る">
            <SectionHeader
              title="LINE 予約を他のサイトに貼る"
              help="LINE で予約できるページの URL と、ホームページなどに貼るボタンのコードです。"
              helpLabel="LINE 予約を他のサイトに貼るの説明"
            />
            {canManage && linkError ? (
              <Notice tone="danger" message={linkError} action={linkSetupRequired ? (
                <TextLink href={selectedAccountId ? `/accounts/detail?id=${encodeURIComponent(selectedAccountId)}` : '/accounts'}>LINEアカウントの設定を見る</TextLink>
              ) : undefined} actionLayout="stack-on-narrow" />
            ) : null}
            <div className={styles.cards}>
              <Card appearance="outlined" layout="vertical" padding="default" gap="tight" className={styles.card}>
                <p className={styles.cardTitle}>予約ページの URL</p>
                <p className={styles.cardText}>Instagram のプロフィール・Google ビジネスの予約ボタン・ホームページに貼れます</p>
                {canManage ? (
                  <div className={styles.urlRow}>
                    <span className={styles.urlBox} title={link?.url}>{link?.url ?? (linkError ? <EmptyCell /> : '読み込んでいます…')}</span>
                    <CopyTextButton variant="secondary" value={link?.url ?? ""} aria-label="予約ページのURLをコピー" disabled={!link} />
                  </div>
                ) : (
                  <p className={styles.cardText}>予約ページの URL は、管理者が確かめられます。</p>
                )}
                {linkAsked && link && !link.available ? (
                  <Notice tone="info" role="status">LINE 予約のページは、まだ使えません。使えるようになったら、ここからコピーして貼れます。</Notice>
                ) : null}
              </Card>
              <Card appearance="outlined" layout="vertical" padding="default" gap="tight" className={styles.card}>
                <p className={styles.cardTitle}>ボタンの見本と貼り付けるコード</p>
                <div className={styles.sampleRow}>
                  <span className={styles.lineButton} aria-hidden="true"><MessageCircle size={16} />LINE で予約する</span>
                  <span className={styles.cardText}>大きさ：標準</span>
                </div>
                {canManage ? (
                  <>
                    <code className={styles.code} title={link?.html}>{link?.html ?? (linkError ? <EmptyCell /> : '読み込んでいます…')}</code>
                    <span className={styles.copyRow}>
                      <CopyTextButton variant="secondary" value={link?.html ?? ""} aria-label="コードをコピー" disabled={!link} />
                    </span>
                  </>
                ) : null}
              </Card>
            </div>
          </section>

          <section className={styles.sectionTight} aria-label="ほかの予約サイトの空きを閉じるお知らせ">
            <SectionHeader
              title="ほかの予約サイトの空きを閉じるお知らせ"
              help="ほかの予約サイトの空きは、musuboからは変えられません。同じ時間に予約が重ならないよう、手で閉じる時をお知らせします。"
              helpLabel="ほかの予約サイトの空きを閉じるお知らせの説明"
            />
            <div className={styles.switchRow}>
              {/* 閲覧のみには押せる形のスイッチを置かない。オン・オフは札で見せる。 */}
              {canManage ? (
                <SaveErrorField names={["closeOn","allClose","close_on","all_close"]}><Toggle checked={closeOn} label="LINE・電話で予約が入ったら、ほかの予約サイトの空きを閉じるよう知らせる" onChange={(next) => setAllClose(next)} /></SaveErrorField>
              ) : <StatusBadge tone={closeOn ? 'success' : 'neutral'}>{closeOn ? 'オン' : 'オフ'}</StatusBadge>}
              <span className={styles.switchText}>
                <span className={styles.switchTitle}>LINE・電話で予約が入ったら、ほかの予約サイトの空きを閉じるよう知らせる</span>
                {closeOn && bookable.some((row) => !row.closeOnBooking)
                  ? <span className={styles.switchSub}>{`いまは${closeTargets.join('・')}だけ知らせます`}{role !== null ? <PermissionGatedButton variant="text" allowed={canManage} need="manager" onClick={() => setAllClose(true)}>全部の媒体にする</PermissionGatedButton> : null}</span>
                  : <span className={styles.switchSub}>ダッシュボードの上に出ます</span>}
              </span>
            </div>
            <div className={styles.switchRow}>
              {/* オフにするとメールの知らせだけ止める（管理画面の「もう開けてよい」は残る）。閲覧のみは札。 */}
              {canManage && notice ? (
                <SaveErrorField names={["notifyReopen","notice.notifyReopen","notify_reopen","notice.notify_reopen"]}><Toggle checked={notice.notifyReopen} label="キャンセルで席が空いたら、また開けてよいと知らせる" onChange={(next) => setNotice({ ...notice, notifyReopen: next })} /></SaveErrorField>
              ) : <StatusBadge tone={notice?.notifyReopen === false ? 'neutral' : 'success'}>{notice?.notifyReopen === false ? 'オフ' : 'オン'}</StatusBadge>}
              <span className={styles.switchText}>
                <span className={styles.switchTitle}>キャンセルで席が空いたら、また開けてよいと知らせる</span>
                {notice?.notifyReopen === false ? <span className={styles.switchSub}>メールでは知らせません。管理画面の一覧には出ます</span> : null}
              </span>
            </div>
            <div className={styles.targetRow}>
              <span className={styles.targetLabel}>知らせる相手</span>
              {role !== null && notice ? (
                <PermissionGatedButton
                  allowed={canManage}
                  need="manager"
                  align="start"
                  className={styles.targetControl}
                  title={recipientText(notice, members)}
                  aria-haspopup="dialog"
                  onClick={() => { setPicking({ recipientMode: notice.recipientMode, membershipIds: notice.membershipIds }); setPickError('') }}
                >
                  {recipientText(notice, members)}
                </PermissionGatedButton>
              ) : (
                <span className={styles.targetValue} title={recipientText(notice ?? { recipientMode: 'responsible', membershipIds: [] }, members)}>
                  {recipientText(notice ?? { recipientMode: 'responsible', membershipIds: [] }, members)}
                </span>
              )}
              <span className={styles.cardText}>管理画面とスタッフのメールに届きます</span>
            </div>
            <MailUnavailableNotice people={noticeMembers(notice, members).map((m) => ({ name: m.staff_name, emailUnavailableReason: m.emailUnavailableReason }))} />
          </section>
        </div>
      </SettingsPage>

      {navigationLeaveDialog}
      {storeLeaveDialog}

      <MailForwardDialog
        open={forwarding}
        intake={intake}
        lastReceived={ikyu?.lastReceivedAt ? formatAt(ikyu.lastReceivedAt) : null}
        onRetry={openForward}
        onRefresh={refreshForward}
        verification={ikyu?.verification}
        connected={ikyuConnected}
        issuing={issuing}
        onIssue={issueAddress}
        onStart={startForward}
        storeCode={ikyu?.storeCode}
        onSaveStoreCode={(storeCode) => restaurantTestApi.saveMediaStoreCode(selectedAccountId ?? '', 'ikyu', { storeId: storeId ?? '', storeCode }).then(refreshForward)}
        onClose={() => setForwarding(false)}
      />

      <Dialog
        open={!!editing}
        title={editing ? `${editing.name}の URL` : 'URL'}
        headerIcon={<Link2 />}
        description="https:// で始まる URL を入れます。空にすると消えます。保存は画面の下の［保存する］で行います。"
        confirmLabel="変更する"
        onConfirm={applyEdit}
        onCancel={() => setEditing(null)}
      >
        <OperationTargetSummary accounts={[{ id: selectedAccountId ?? '' }]} store={{ id: storeId, name: stores.find(store => store.id === storeId)?.name }} />
        <div className={styles.dialogFields}>
          <Field label="店舗ページの URL" htmlFor="media-page-url" error={editErrors.page}>
            <SaveErrorField names={["editPage","edit_page"]}><TextField id="media-page-url" value={editPage} onChange={(event) => { setEditPage(event.target.value); setEditErrors((errors) => ({ ...errors, page: undefined })) }} placeholder="https://" inputMode="url" /></SaveErrorField>
          </Field>
          <Field label="管理画面（ログイン）の URL" htmlFor="media-login-url" error={editErrors.login}>
            <SaveErrorField names={["editLogin","edit_login"]}><TextField id="media-login-url" value={editLogin} onChange={(event) => { setEditLogin(event.target.value); setEditErrors((errors) => ({ ...errors, login: undefined })) }} placeholder="https://" inputMode="url" /></SaveErrorField>
          </Field>
        </div>
      </Dialog>

      <Dialog
        open={picking !== null}
        title="知らせる相手"
        description="キャンセルで席が空いたときの「もう開けてよい」を、誰にメールで知らせるかを選びます。管理画面の一覧には必ず出ます。保存は画面の下の［保存する］で行います。"
        confirmLabel="決める"
        onConfirm={() => {
          if (!picking || !notice) return
          if (picking.recipientMode === 'selected' && picking.membershipIds.length === 0) { setPickError('知らせるスタッフを1人以上選んでください'); return }
          setNotice({ ...notice, recipientMode: picking.recipientMode, membershipIds: picking.recipientMode === 'selected' ? picking.membershipIds : [] })
          setPicking(null)
        }}
        onCancel={() => setPicking(null)}
        error={pickError || undefined}
      >
        <OperationTargetSummary accounts={[{ id: selectedAccountId ?? '' }]} store={{ id: storeId, name: stores.find(store => store.id === storeId)?.name }} />
        {picking ? (
          <div className={styles.dialogFields} role="radiogroup" aria-label="知らせる相手">
            <SaveErrorField names={["close-notice-recipient","recipientMode","picking.recipientMode","picking"]}><Radio name="close-notice-recipient" checked={picking.recipientMode === 'responsible'} onChange={() => setPicking({ ...picking, recipientMode: 'responsible' })}>当日の責任者（いなければ店長）</Radio></SaveErrorField>
            <SaveErrorField names={["close-notice-recipient","recipientMode","picking.recipientMode","picking"]}><Radio name="close-notice-recipient" checked={picking.recipientMode === 'manager'} onChange={() => setPicking({ ...picking, recipientMode: 'manager' })}>店長</Radio></SaveErrorField>
            <SaveErrorField names={["close-notice-recipient","recipientMode","picking.recipientMode","picking"]}><Radio name="close-notice-recipient" checked={picking.recipientMode === 'selected'} onChange={() => setPicking({ ...picking, recipientMode: 'selected' })}>スタッフを選ぶ</Radio></SaveErrorField>
            {picking.recipientMode === 'selected' ? (
              members.length > 0 ? (
                <div className={styles.memberPicks}>
                  {members.map((m, saveFieldIndex) => (
                    <SaveErrorField names={[`members.${saveFieldIndex}.id`,"id","m.id","picking"]} key={m.id}><Checkbox
                      key={m.id}
                      checked={picking.membershipIds.includes(m.id)}
                      onCheckedChange={(on) => setPicking({ ...picking, membershipIds: on ? [...picking.membershipIds, m.id] : picking.membershipIds.filter((id) => id !== m.id) })}
                      description={m.emailUnavailableReason ? `${m.emailUnavailableReason}（管理画面には出ます）` : undefined}
                    >
                      {m.staff_name}
                    </Checkbox></SaveErrorField>
                  ))}
                </div>
              ) : <p className={styles.cardText}>この店の担当のスタッフがいません。組織・権限で足せます。</p>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={stopping !== null}
        title={stopping ? `${stopping.name}の接続を解除しますか？` : '接続を解除しますか？'}
        description="解除すると、この予約サイトの予約が予約台帳に入らなくなります。解除中に届いた予約メールは最長30日保管します。いつでもつなぎ直せます。"
        confirmVariant="danger"
        confirmLabel="接続解除"
        busy={stopping !== null && togglingCode === stopping.code}
        onConfirm={() => { if (stopping) void stopEmailImport(stopping, channels.find((item) => item.code === stopping.code)).finally(() => setStopping(null)) }}
        onCancel={() => { if (!togglingCode) setStopping(null) }}
      >
        <OperationTargetSummary accounts={[{ id: selectedAccountId ?? '' }]} store={{ id: storeId, name: stores.find(store => store.id === storeId)?.name }} />
      </Dialog>

      <Dialog
        open={resuming !== null}
        title={resuming?.alreadyEnabled ? `${resuming.name}の保留メールを再試行` : resuming ? `${resuming.name}をもう一度つなぐ` : 'もう一度つなぐ'}
        description={resuming ? (resuming.heldCount > 0 ? `保留中のメールが ${formatNumber(resuming.heldCount)} 通あります。予約台帳へまとめて取り込むか、取り込まず保管だけにするかを選んでください。` : '解除中に届いたメールはありません。つなぐと、これから届く予約メールを予約台帳へ取り込みます。') : undefined}
        confirmLabel={resuming?.alreadyEnabled ? '取り込む' : 'つなぐ'}
        busy={resuming !== null && togglingCode === resuming.code}
        onConfirm={() => void confirmResume()}
        onCancel={() => { if (!togglingCode) { setResuming(null); setResumeError('') } }}
        error={resumeError || undefined}
      >
        <OperationTargetSummary accounts={[{ id: selectedAccountId ?? '' }]} store={{ id: storeId, name: stores.find(store => store.id === storeId)?.name }} />
        {resuming && resuming.overdueCount > 0 ? (
          <Notice tone="warn" role="status">
            {`解除中に受け取ったメール ${formatNumber(resuming.overdueCount)} 通は保管期限を過ぎました。自動で削除します。`}
          </Notice>
        ) : null}
        {resuming && resuming.upcomingExpiringCount > 0 && resuming.daysUntilNearestUpcomingHeldExpiry !== null ? (
          <Notice tone="warn" role="status">
            {`解除中に受け取ったメールのうち ${formatNumber(resuming.upcomingExpiringCount)} 通が、あと ${formatNumber(resuming.daysUntilNearestUpcomingHeldExpiry)} 日で保管期限（最長30日）を迎えます。`}
          </Notice>
        ) : null}
        <RadioGroup className={styles.dialogFields} label="保留中のメールの扱い">
          <Radio name="resume-held-action" checked={resumeHeldAction === 'import'} onChange={() => setResumeHeldAction('import')}>
            保留分をまとめて取り込む（新規・変更・取消を受信順に予約台帳へ反映します）
          </Radio>
          <Radio name="resume-held-action" checked={resumeHeldAction === 'archive'} onChange={() => setResumeHeldAction('archive')}>
            取り込まない（保管だけにする・予約台帳には入れません）
          </Radio>
        </RadioGroup>
      </Dialog>

      <Dialog
        open={adding}
        title="媒体を足す"
        description={addableRows.length === 0 ? NEW_MEDIUM_NOTE : 'リンクだけを持つ媒体を足します。予約メールは取り込みません。'}
        confirmLabel={addsOther ? '足す' : '次へ'}
        busy={addBusy}
        confirmDisabled={addsOther && !addName.trim()}
        confirmDisabledReason="媒体の名前を入れてください"
        onConfirm={() => confirmAdd()}
        onCancel={() => setAdding(false)}
        error={addError || undefined}
      >
        {addableRows.length ? <Field label="媒体" required>
          <Select aria-label="媒体" value={addCode} onChange={(value) => { setAddCode(value); setAddError(''); setAddNameError('') }} options={[...addableRows.map((row) => ({ value: row.code, label: row.name })), { value: OTHER_MEDIUM, label: 'そのほか' }]} />
        </Field> : null}
        {addsOther ? <Field label="媒体の名前" htmlFor="media-name" required error={addNameError}>
          <SaveErrorField names={["addName","add_name"]}><TextField id="media-name" value={addName} onChange={(event) => { setAddName(event.target.value); setAddNameError('') }} placeholder="例：OZmall" maxLength={100} /></SaveErrorField>
        </Field> : null}
      </Dialog>
    </></SaveErrorScope>
  )
}
