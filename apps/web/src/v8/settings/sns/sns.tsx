'use client'
import { knownValue } from '@/lib/known-value'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import TextLink from '@/components/shared/text-link'
import { canViewFeature } from '@/lib/staff-capability'
import { useSearchParams } from 'next/navigation'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import { Check, Mail, Plus, RefreshCw } from 'lucide-react'
import type { InstagramConnectionStatus, SnsConnectionPorts } from '@line-crm/shared'
import { SettingsPage } from '@/components/templates'
import { CONNECTION_CRUMBS } from '@/components/layout/connection-crumbs'
import SettingsInnerNav from '@/components/layout/settings-inner-nav'
import Button, { openPendingExternalTab } from '@/components/shared/button'
import Card from '@/components/shared/card'
import { CustomerInfoRows } from '@/components/shared/customer-info-rows'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import { useManualHoursConnectConfirm } from '@/v8/restaurant/google/public/manual-hours-connect-confirm/index'
import { MANUAL_HOURS_HREF } from '@/v8/settings/public/getting-started-steps/index'
import StatusBadge from '@/components/shared/status-badge'
import { GOOGLE_CONNECTION_STATUS, INSTAGRAM_CONNECTION_STATUS } from '@/lib/status-labels'
import { usePageTitle, usePageCrumbs } from '@/components/shell/page-chrome'
import { useAccount } from '@/contexts/account-context'
import { useAccountStyle } from '@/hooks/use-account-style'
import { restaurantGoogleApi, type GoogleConnection, type GoogleConnectionData } from '@/lib/restaurant-google-api'
import { emitGuideSignal } from '@/v8/onboarding/public/guide-signal/index'
import { GoogleConnectionSettings } from '@/v8/restaurant/google'
import { api } from '@/lib/api'
import type { InstagramConnectionList } from '@/lib/api/features/settings'
import { canAdministerRole, canManageRole, useStaffRole } from '@/lib/staff-role'
import styles from './sns.module.css'
import { formatDate, formatNumber } from '@/lib/format'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { isSaveConflict } from '@/components/shared/save-conflict'
import SnsConnectionList from './connection-list'
import { GoogleMark, InstagramMark } from '@/components/shared/brand-marks'
import {
  asConnectionPorts,
  googleSlots,
  instagramSlots,
  planAddition,
  planRemoval,
  serviceCardTitle,
  slotCountText,
  SNS_DEFAULT_CONTRACTED,
  SNS_SLOT_UNIT_YEN,
  type SnsAdditionPlan,
  type SnsConnectionView,
  type SnsRemovalPlan,
  type SnsService,
  type SnsServiceSlots,
  type SnsSlotBilling,
  type SnsSlotsView,
} from './connection-slots'
import { InstagramConnectionGuide, SnsSlotAdditionDialog, SnsSlotQuoteDialog, SnsSlotRemovalDialog } from './slot-dialogs'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { publishInstagramResult, subscribeToInstagramResult } from './instagram-connection-tab'

/**
 * 設定 › SNS 連携の画面。承認デザイン（設定SNS連携 複数接続 第1段 v7）の F1〜F8。
 * Googleビジネスと Instagram を1列のカードで縦に並べ、カードごとに接続を複数積む。
 *
 * 決まり：
 * - 契約枠の中の追加は料金の確認を挟まず認可画面へ進む。枠を超える追加は画面内で料金を
 *   確認してから進む。11個目からは個別見積もり（要件 §4-1）。判定は connection-slots が持つ。
 * - 閲覧しかできない人にも操作を消さず、押せない理由を添えて置く（AGENTS.md §15・F8）。
 * - 札の言葉と色は status-labels の表だけを読む。画面では言葉を作らない。
 * - 金額の文字は共通の料金表（SNS_SLOT_UNIT_YEN）から作り、画面に数字を直書きしない。
 */

/** 「連携」の一覧から選んだサービスだけを出す時の題と説明。 */
const SERVICE_PAGES: Record<string, { key: string; title: string; help: string } | undefined> = {
  google: { key: 'google', title: 'Google ビジネス', help: '口コミへの返信や投稿、営業時間の取り込みができます。' },
  instagram: { key: 'instagram', title: 'Instagram', help: 'DM を受信箱で読んで返せます。' },
  mail: { key: 'mail', title: 'メール', help: 'お店に届くメールを、受信箱で読めます。' },
}

/** カードの「できること」。承認デザイン F1・F7 の文言。 */
const CAPABILITIES: Record<SnsService, string[]> = {
  googleBusiness: ['口コミに返信できます', 'お知らせやキャンペーンを投稿できます', '営業時間やプロフィールを取り込めます'],
  instagram: ['DM を受信箱で読んで返せます', 'Googleビジネスの投稿を Instagram にも同時に出せます'],
}



/** 権限が足りないときに操作へ添える理由（F8）。 */
const LOCKED_REASON = 'オーナーか管理者だけが接続を変更できます'

/**
 * 枠を超える追加を止めるときの理由。
 * 請求の段（無料期間か支払い中か・月次期間の残り日数）はサーバーの値だけを使う決まりなので、
 * 口が返らないときは画面で作らず「分からない」として扱い、枠を超える追加だけを押せない状態にする
 * （connection-slots の `billing-unknown`）。
 */
const BILLING_UNKNOWN_REASON = '追加の料金を確かめられないため、いまは枠を超える追加ができません。しばらくしてからもう一度お試しください。'

/** 戻り先（`/settings/sns?instagram=…`）で出す案内。Worker の折り返しが付ける。 */
const FLASH: Record<string, { tone: 'success' | 'danger'; text: string }> = {
  connected: { tone: 'success', text: 'Instagram とつながりました。Googleビジネスの投稿を Instagram にも出せます。' },
  failed: { tone: 'danger', text: 'Instagram とつなげませんでした。ビジネスアカウント（またはクリエイターアカウント）でログインして、もう一度お試しください。' },
}
const ACCOUNT_OTHER_ORGANIZATION = { tone: 'danger', text: 'このInstagramは別の統括で使用されています。統括の管理者に確認してください。' } as const

const INSTAGRAM_PENDING = '別タブでInstagramにログインし、接続を許可してください。'
const INSTAGRAM_INCOMPLETE = 'Instagramの接続を完了できませんでした。もう一度お試しください。'
const INSTAGRAM_TAB_BLOCKED = 'Instagramのタブを開けませんでした。ポップアップを許可して、もう一度お試しください。'

const instagramFailureMessages = new Map(Object.entries({
  instagram_account_other_organization: ACCOUNT_OTHER_ORGANIZATION.text,
  instagram_account_already_connected: 'このInstagramアカウントはすでに接続済みです。',
  instagram_business_account_required: 'Instagramのビジネスアカウントかクリエイターアカウントでログインしてください。',
  instagram_publish_not_granted: 'Instagramで投稿の権限を許可してから、もう一度接続してください。',
  instagram_login_denied: 'Instagramで接続の許可が取り消されました。もう一度お試しください。',
  invalid_oauth_state: 'Instagramの接続を確認できませんでした。もう一度「接続する」から始めてください。',
}))

type InstagramAttempt = { id?: string; timer?: number; tab: Window }
type InstagramConnectTarget = { connectionId: string | null; add?: boolean }


const GOOGLE_FLASH: Record<string, { tone: 'success' | 'warn' | 'danger'; text: string }> = {
  connected: { tone: 'success', text: 'Googleアカウントを接続しました。口コミを取得します。' },
  reconnected: { tone: 'success', text: 'Googleアカウントを再接続しました。' },
  select_location: { tone: 'warn', text: 'このLINEアカウントに接続する店舗を1つ選んでください。' },
  'error:invalid_state': { tone: 'danger', text: '認可の確認に失敗しました。もう一度「接続する」からやり直してください。' },
  'error:denied': { tone: 'danger', text: 'Googleでの許可が取り消されました。接続は変更していません。' },
  'error:no_locations': { tone: 'danger', text: 'このGoogleアカウントで管理できる店舗が見つかりませんでした。店舗を管理しているGoogleアカウントでログインしてください。' },
  'error:oauth_not_configured': { tone: 'danger', text: 'この環境にはGoogle接続の設定がありません。' },
  'error:no_permission': { tone: 'danger', text: 'Googleの許可画面で「ビジネス情報の管理」を許可して、もう一度接続してください。' },
}

/** 解除のときに送る版の控え。画面の作り直しや LINEアカウントの切り替えで無効にする。 */
type DisconnectTicket = {
  scope: { id: string | null }
  service: SnsService
  /** 画面の行を見分ける目印。API の宛先ではない。 */
  connectionId: string
  /** API へ宛先として送る接続の id。古い返事で分からないときは null。 */
  apiConnectionId: string | null
  version: number | null
  /** Google の版の口。版が無い接続は null（版の確認なしで解除する）。 */
  googleExpected: { expectedConnectionId: string; expectedConfirmationRevision: number } | null
}

export default function SnsSettingsPage() {
  const saveErrors = useSaveFormErrors()
  const searchParams = useSearchParams()
  // 「連携」の一覧から来た時は、選んだサービスだけを出す。付いていないリンクでは、全部を出す。
  const chosen = SERVICE_PAGES[searchParams.get('service') ?? '']
  const title = chosen?.title ?? 'メール・SNS連携'
  const shows = (key: string) => !chosen || chosen.key === key
  usePageTitle(title)
  usePageCrumbs(CONNECTION_CRUMBS)
  const router = useRouter()
  const { selectedAccountId, setSelectedAccountId, accounts } = useAccount()
  const role = useStaffRole()
  const canManage = canManageRole(role)

  const [google, setGoogle] = useState<GoogleConnectionData | null>(null)
  const [googleError, setGoogleError] = useState<unknown>(null)
  const [instagram, setInstagram] = useState<InstagramConnectionStatus | null>(null)
  const [instagramError, setInstagramError] = useState<unknown>(null)
  /* 一覧の口の返事。接続が何件あってもここに全部入る。
     読めなかったときは null にして、1件ぶんの返事から行を作る。 */
  const [googleList, setGoogleList] = useState<GoogleConnection[] | null>(null)
  const [instagramList, setInstagramList] = useState<InstagramConnectionList | null>(null)
  /** 契約枠・主連携・請求の段。契約枠の記録が無い LINEアカウントでは取れない（null）。 */
  const [ports, setPorts] = useState<SnsConnectionPorts | null>(null)
  const [loadedAccountId, setLoadedAccountId] = useState<string | null>(null)
  const loadVersion = useRef(0)
  const [primaryBusyId, setPrimaryBusyId] = useState<string | null>(null)
  const [addPlan, setAddPlan] = useState<SnsAdditionPlan | null>(null)
  const [removePlan, setRemovePlan] = useState<SnsRemovalPlan | null>(null)
  const [confirmAccountId, setConfirmAccountId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [busyKind, setBusyKind] = useState<'google-connect' | 'instagram-check' | 'primary' | 'disconnect' | null>(null)
  const snsActionLock = useRef<object | null>(null)
  const inFlightAccountOpsRef = useRef(new Set<string>())
  const [actionError, setActionError] = useState('')
  const [instagramGuide, setInstagramGuide] = useState<{ scope: { id: string | null }; target: InstagramConnectTarget } | null>(null)
  const instagramAttempt = useRef<InstagramAttempt | null>(null)
  const [instagramPending, setInstagramPending] = useState(false)
  const [instagramNotice, setInstagramNotice] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null)


  const returnedAccountId = searchParams.get('account_id')
  const accountId = returnedAccountId && accounts.some((account) => account.id === returnedAccountId) ? returnedAccountId : selectedAccountId
  const manualHoursConfirm = useManualHoursConnectConfirm(accountId)
  const accountName = accounts.find((account) => account.id === accountId)?.name ?? ''
  /* 飲食店の作りのときだけ、Google カードから口コミ・投稿・プロフィールの画面へ行ける（前からある機能）。 */
  const accountStyle = useAccountStyle(accountId)
  const restaurantStyle = accountStyle.status === 'ready' && accountStyle.data?.style === 'restaurant'
  const accountScope = useRef({ id: accountId })
  if (accountScope.current.id !== accountId) accountScope.current = { id: accountId }
  const renderedAccountScope = accountScope.current
  const visibleInstagramGuide = canManage && instagramGuide?.scope === renderedAccountScope ? instagramGuide : null
  const confirmScope = useRef(accountScope.current)
  const flash = searchParams.get('instagram') === 'failed' && searchParams.get('instagram_code') === 'instagram_account_other_organization'
    ? ACCOUNT_OTHER_ORGANIZATION
    : searchParams.has('instagram') ? knownValue(FLASH, searchParams.get('instagram') ?? '', { tone: 'danger', text: 'Instagramとの接続を確認できませんでした。もう一度お試しください。' }) : null
  const googleFlash = searchParams.has('google') ? knownValue(GOOGLE_FLASH, searchParams.get('google') ?? '', { tone: 'danger', text: 'Googleとの接続に失敗しました。もう一度お試しください。' }) : null

  useEffect(() => {
    if (!returnedAccountId || accountId !== returnedAccountId) return
    if (selectedAccountId !== returnedAccountId) { setSelectedAccountId(returnedAccountId); return }
    const next = new URLSearchParams(searchParams.toString())
    next.delete('account_id')
    router.replace(`/settings/sns${next.toString() ? `?${next.toString()}` : ''}`, { scroll: false })
  }, [accountId, returnedAccountId, selectedAccountId, setSelectedAccountId, searchParams, router])

  const load = useCallback(async () => {
    const version = ++loadVersion.current
    if (!accountId) { setLoadedAccountId(null); return }
    await Promise.all([
      restaurantGoogleApi.connection(accountId)
        .then((res) => { if (version === loadVersion.current) { setGoogle(res); setGoogleError(null) } })
        .catch((caught) => { if (version === loadVersion.current) { setGoogle(null); setGoogleError(caught) } }),
      api.instagram.connection(accountId)
        .then((res) => {
          if (version !== loadVersion.current) return
          // 返事は成功でも中身の形が違うことがある。読み込み中のまま止めず、失敗の表示を出す。
          if (!res.success || !res.data?.state) { setInstagram(null); setInstagramError(new Error(res.success ? 'Instagram の接続の状態を読み取れませんでした。' : res.error)); return }
          setInstagram(res.data)
          setInstagramError(null)
        })
        .catch((caught) => { if (version === loadVersion.current) { setInstagram(null); setInstagramError(caught) } }),
      /* 一覧の口。行の並びだけを受け取る（まとめ・候補・権限は上の1件ぶんの返事から読む）。
         口が無い配備先では失敗するので、そのときは null のままにして画面を止めない。 */
      restaurantGoogleApi.connections(accountId)
        .then((res) => { if (version === loadVersion.current) setGoogleList(res?.connections ?? null) })
        .catch(() => { if (version === loadVersion.current) setGoogleList(null) }),
      api.instagram.connections(accountId)
        .then((res) => { if (version === loadVersion.current) setInstagramList(res.success && res.data?.connections ? res.data : null) })
        .catch(() => { if (version === loadVersion.current) setInstagramList(null) }),
      // 契約枠・主連携・請求の段。契約枠の記録が無い LINEアカウントでは 404 が返るのが正しいので、
      // 取れないことを失敗として出さず、今までの既定（契約枠1・billing-unknown）へ戻す。
      // 返事が成功でも中身の形が違うことがあるので、読める形かを確かめてから受け取る。
      api.snsConnections.get(accountId)
        .then((res) => {
          if (version !== loadVersion.current) return
          setPorts(res.success ? asConnectionPorts(res.data, accountId) : null)
        })
        .catch(() => { if (version === loadVersion.current) setPorts(null) }),
    ])
    if (version === loadVersion.current) setLoadedAccountId(accountId)
  }, [accountId])

  useEffect(() => { void load() }, [load])

  // The return page can notify other same-origin tabs even if Instagram isolated its opener.
  const instagramResult = searchParams.get('instagram')
  const instagramResultId = searchParams.get('instagram_attempt')
  const instagramResultCode = searchParams.get('instagram_code')
  useEffect(() => {
    const result = new URLSearchParams()
    if (instagramResult) result.set('instagram', instagramResult)
    if (instagramResultId) result.set('instagram_attempt', instagramResultId)
    if (instagramResultCode) result.set('instagram_code', instagramResultCode)
    publishInstagramResult(result)
  }, [instagramResult, instagramResultId, instagramResultCode])

  useEffect(() => {
    snsActionLock.current = null
    setBusy(false)
    setBusyKind(null)
    setPrimaryBusyId(null)
    setInstagramPending(false)
    setInstagramNotice(null)
    const unsubscribe = subscribeToInstagramResult(({ attemptId, result, code }) => {
      const attempt = instagramAttempt.current
      if (!attempt?.id || attempt.id !== attemptId) return
      window.clearTimeout(attempt.timer)
      instagramAttempt.current = null
      setInstagramPending(false)
      if (result === 'failed') {
        setInstagramNotice({ tone: 'danger', text: (code && instagramFailureMessages.get(code)) || INSTAGRAM_INCOMPLETE })
        return
      }
      invalidateApiReads('/api/instagram', accountId ?? undefined)
      invalidateApiReads('/api/settings/sns/connections', accountId ?? undefined)
      void load()
      setInstagramNotice(FLASH.connected)
    })
    return () => {
      unsubscribe()
      window.clearTimeout(instagramAttempt.current?.timer)
      instagramAttempt.current = null
    }
  }, [accountId, load])


  useEffect(() => {
    if (loadedAccountId !== accountId) return
    if (window.location.hash !== '#instagram') return
    const target = document.getElementById('instagram')
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'auto', block: 'start' })
    }
  }, [loadedAccountId, accountId])

  const visibleGoogle = loadedAccountId === accountId ? google : null
  const visibleGoogleError = loadedAccountId === accountId ? googleError : null
  const visibleInstagram = loadedAccountId === accountId ? instagram : null
  const visibleInstagramError = loadedAccountId === accountId ? instagramError : null
  const visibleGoogleList = loadedAccountId === accountId ? googleList : null
  const visibleInstagramList = loadedAccountId === accountId ? instagramList : null
  const visiblePorts = loadedAccountId === accountId ? ports : null
  const googleStatus = visibleGoogle?.connection.status ?? null
  const googleLocation = visibleGoogle?.connection.locationName
  useEffect(() => {
    if (googleStatus === 'connected' && googleLocation) emitGuideSignal('hours.googleConnect')
  }, [googleStatus, googleLocation])
  const igState = visibleInstagram?.state ?? null

  /* 請求の段と主連携はサーバーの値だけを使う。取れないときは画面で作らない。 */
  const billing: SnsSlotBilling | null = visiblePorts?.billing ?? null
  const googlePrimaryId = visiblePorts
    ? visiblePorts.googleConnections.find((connection) => connection.isPrimary)?.id ?? null
    : null

  /* 画面が必要とする形（サービスごとの接続と、両サービス共通の契約枠）へ直す。
     契約枠はサーバーの値。口が取れないときだけ既定値へ戻す。 */
  const slots: SnsSlotsView = {
    contracted: visiblePorts?.contracted ?? SNS_DEFAULT_CONTRACTED,
    googleBusiness: googleSlots(visibleGoogle, (iso) => formatDate(iso, { style: 'detail' }), visibleGoogleList, googlePrimaryId),
    instagram: instagramSlots(visibleInstagram, (iso) => formatDate(iso, { style: 'day' }), visibleInstagramList),
  }
  const canManageGoogle = canManage && (visibleGoogle?.permissions.canManageConnection ?? true)

  const disconnectTicket = useRef<DisconnectTicket | null>(null)
  const ticketConnection = disconnectTicket.current
    ? slots[disconnectTicket.current.service].connections.find((connection) => connection.id === disconnectTicket.current?.connectionId) ?? null
    : null
  if (disconnectTicket.current && (
    disconnectTicket.current.scope !== accountScope.current
    || !canManage
    || !ticketConnection
    || ticketConnection.version !== disconnectTicket.current.version
  )) disconnectTicket.current = null
  const renderedDisconnectTicket = disconnectTicket.current

  const cancelInstagramAttempt = () => {
    const attempt = instagramAttempt.current
    if (!attempt) return
    window.clearTimeout(attempt.timer)
    instagramAttempt.current = null
    attempt.tab.close()
    setInstagramPending(false)
    setInstagramNotice({ tone: 'danger', text: INSTAGRAM_INCOMPLETE })
  }

  const beginInstagramConnect = async (target: InstagramConnectTarget) => {
    if (!accountId || loadedAccountId !== accountId || instagramAttempt.current) return
    const lockKey = `${accountId}:instagram-start`
    if (inFlightAccountOpsRef.current.has(lockKey)) return
    setActionError('')
    setInstagramNotice(null)
    const tab = openPendingExternalTab()
    if (!tab) {
      setInstagramNotice({ tone: 'danger', text: INSTAGRAM_TAB_BLOCKED })
      return
    }
    const attempt: InstagramAttempt = { tab }
    instagramAttempt.current = attempt
    inFlightAccountOpsRef.current.add(lockKey)
    setInstagramPending(true)
    try {
      const res = await api.instagram.start(accountId, target)
      if (instagramAttempt.current !== attempt) { tab.close(); return }
      if (!res.success) throw new Error(res.error)
      const authorizeUrl = new URL(res.data.url)
      const expiresAt = Date.parse(res.data.expiresAt)
      if (authorizeUrl.origin !== 'https://www.instagram.com' || authorizeUrl.pathname !== '/oauth/authorize'
        || !/^[a-f0-9]{64}$/.test(res.data.attemptId) || !Number.isFinite(expiresAt)) {
        throw new Error('invalid_instagram_authorization')
      }
      if (tab.closed) { cancelInstagramAttempt(); return }
      attempt.id = res.data.attemptId
      // Allow time for the exchange and the return page after the authorization window ends.
      attempt.timer = window.setTimeout(cancelInstagramAttempt, Math.max(0, expiresAt - Date.now()) + 60_000)
      tab.location.replace(authorizeUrl.href)
    } catch (saveFailure) {
      if (instagramAttempt.current !== attempt) return
      window.clearTimeout(attempt.timer)
      tab.close()
      instagramAttempt.current = null
      setInstagramPending(false)
      if (!saveErrors.capture(saveFailure)) {
        setInstagramNotice({ tone: 'danger', text: 'Instagram のログイン画面を開けませんでした。もう一度お試しください。' })
      }
    } finally {
      inFlightAccountOpsRef.current.delete(lockKey)
    }
  }

  /** 行のつなぎ直しはその行の接続、接続を追加する操作は add を送る。 */
  const beginConnect = async (service: SnsService, target?: { connection?: SnsConnectionView; add?: boolean }) => {
    if (!accountId || loadedAccountId !== accountId) return
    const connectionId = target?.add ? null : target?.connection?.connectionId ?? null
    if (service === 'instagram') {
      if (!canManage || instagramAttempt.current) return
      setAddPlan(null)
      setInstagramGuide({ scope: accountScope.current, target: { connectionId, add: target?.add } })
      return
    }
    const startGoogle = async () => {
      const lockKey = `${accountId}:google-connect`
      if (snsActionLock.current || inFlightAccountOpsRef.current.has(lockKey) || loadedAccountId !== accountId) return
      const scope = accountScope.current
      const lockToken = {}
      snsActionLock.current = lockToken
      inFlightAccountOpsRef.current.add(lockKey)
      setBusy(true)
      setBusyKind('google-connect')
      setActionError('')
      try {
        const res = await restaurantGoogleApi.connectStart(accountId, { connectionId, add: target?.add })
        if (scope !== accountScope.current) return
        window.location.assign(res.authorizeUrl)
      } catch (saveFailure) {
        if (scope === accountScope.current && !saveErrors.capture(saveFailure)) {
          setActionError('Google の許可画面を開けませんでした。もう一度お試しください。')
        }
      } finally {
        inFlightAccountOpsRef.current.delete(lockKey)
        if (snsActionLock.current === lockToken) snsActionLock.current = null
        if (scope === accountScope.current && snsActionLock.current === null) {
          setBusy(false)
          setBusyKind(null)
        }
      }
    }
    /* 手で営業時間を入れた店は、つなぐ前に「Google の営業時間に置き換わる」ことを確かめる（A04）。 */
    await manualHoursConfirm.confirmThenConnect(() => void startGoogle())
  }

  /**
   * Instagram の接続を確かめ直す（前からある機能・`POST /api/instagram/refresh`）。
   * 認可はやり直さず、今の接続がまだ生きているかをサーバーに確かめて表示を更新する。
   * 札はカードに1つなので、この段に見えている接続をすべて確かめる（承認デザイン F8 のまま）。
   */
  const checkInstagram = async () => {
    const lockKey = `${accountId ?? ''}:instagram-check`
    if (!accountId || loadedAccountId !== accountId || busy || snsActionLock.current || inFlightAccountOpsRef.current.has(lockKey)) return
    const scope = accountScope.current
    const lockToken = {}
    snsActionLock.current = lockToken
    inFlightAccountOpsRef.current.add(lockKey)
    setBusy(true)
    setBusyKind('instagram-check')
    setActionError('')
    try {
      const targets = slots.instagram.connections
      if (targets.length === 0) await api.instagram.refresh(accountId)
      else for (const connection of targets) await api.instagram.refresh(accountId, connection.connectionId)
      if (scope !== accountScope.current) return
      await load()
    } catch (saveFailure) {
      if (scope !== accountScope.current) return
      const fieldFailure = saveErrors.capture(saveFailure)
      if (!fieldFailure) setActionError('接続を確かめられませんでした。もう一度お試しください。')
    } finally {
      inFlightAccountOpsRef.current.delete(lockKey)
      if (snsActionLock.current === lockToken) snsActionLock.current = null
      if (scope === accountScope.current && snsActionLock.current === null) {
        setBusy(false)
        setBusyKind(null)
      }
    }
  }

  /** 1件追加する。契約枠の中はそのまま認可へ、超えるときは画面内の料金確認へ（要件 §4-1）。 */
  const startAddition = (service: SnsService) => {
    if (!accountId || (service === 'instagram' && instagramAttempt.current)) return
    const plan = planAddition(slots, service, billing)
    // 1件目は「増やす」ではなく今までどおりの接続開始にする。こうすると解除済みの行を
    // つなぎ直せて、使われない行が溜まらない。2件目からは必ず新しい行を足す（add）。
    const add = slots[service].connections.length > 0
    if (plan.kind === 'within-quota') { void beginConnect(service, { add }); return }
    if (plan.kind === 'billing-unknown') return
    setActionError('')
    setAddPlan(plan)
  }

  /** 枠を超える追加を押せない状態にする理由。押せるときは何も添えない。 */
  const additionLockedReason = (service: SnsService): string | undefined => {
    if (!canManage) return LOCKED_REASON
    const plan = planAddition(slots, service, billing)
    return plan.kind === 'billing-unknown' ? BILLING_UNKNOWN_REASON : undefined
  }

  /** 解除の確認を開く。版を控え、LINEアカウントの切り替えで無効にする。 */
  const askDisconnect = (service: SnsService, connection: SnsConnectionView) => {
    if (!accountId || !canManage) return
    // 版の口は「押した行の接続」から作る。段の先頭の接続ではない。
    const revision = connection.version
    disconnectTicket.current = {
      scope: accountScope.current,
      service,
      connectionId: connection.id,
      apiConnectionId: connection.connectionId ?? null,
      version: connection.version,
      googleExpected: service === 'googleBusiness' && connection.connectionId && Number.isSafeInteger(revision) && (revision as number) >= 1
        ? { expectedConnectionId: connection.connectionId, expectedConfirmationRevision: revision as number }
        : null,
    }
    setActionError('')
    confirmScope.current = accountScope.current
    setConfirmAccountId(accountId)
    setRemovePlan(planRemoval(slots, service, connection))
  }

  const runDisconnect = async () => {
    const ticket = renderedDisconnectTicket
    if (!ticket || ticket !== disconnectTicket.current || !canManage || !accountId || confirmAccountId !== accountId || renderedAccountScope !== accountScope.current || confirmScope.current !== renderedAccountScope || loadedAccountId !== accountId || snsActionLock.current) return false
    const lockKey = `${accountId}:disconnect:${ticket.service}:${ticket.connectionId}`
    if (inFlightAccountOpsRef.current.has(lockKey)) return false
    const scope = accountScope.current
    const lockToken = {}
    snsActionLock.current = lockToken
    inFlightAccountOpsRef.current.add(lockKey)
    setBusy(true)
    setBusyKind('disconnect')
    setActionError('')
    try {
      if (ticket.service === 'instagram') {
        if (ticket.version === null || !Number.isSafeInteger(ticket.version) || ticket.version < 1) {
          setActionError('接続の版を読み取れませんでした。画面を読み込み直してからもう一度お試しください。')
          return false
        }
        await api.instagram.disconnect(accountId, ticket.version, ticket.apiConnectionId)
      } else {
        await restaurantGoogleApi.disconnect(accountId, ticket.googleExpected ?? undefined)
      }
      if (scope !== accountScope.current) return false
      disconnectTicket.current = null
      setRemovePlan(null)
      await load()
      return true
    } catch (saveFailure) {
      if (scope !== accountScope.current) return false
      const fieldFailure = saveErrors.capture(saveFailure)
      if (!fieldFailure) {
        setActionError(ticket.service === 'googleBusiness'
          ? 'Google ビジネスの接続を解除できませんでした。もう一度お試しください。'
          : 'Instagram の接続を解除できませんでした。もう一度お試しください。')
      }
      return false
    } finally {
      inFlightAccountOpsRef.current.delete(lockKey)
      if (snsActionLock.current === lockToken) snsActionLock.current = null
      if (scope === accountScope.current && snsActionLock.current === null) {
        setBusy(false)
        setBusyKind(null)
      }
    }
  }

  /**
   * 主連携を切り替える（`PUT /api/settings/sns/google-primary`・要件 §4-3）。
   * 主連携は Google の接続にだけ設けるので、この操作は Google カードにしか置かない。
   * ほかの人が先に切り替えていた場合は版が合わず 409 で返るので、読み直してから理由を出す。
   */
  const setGooglePrimary = async (connection: SnsConnectionView) => {
    const lockKey = `${accountId ?? ''}:primary`
    if (!accountId || loadedAccountId !== accountId || !canManageGoogle || !visiblePorts || snsActionLock.current || inFlightAccountOpsRef.current.has(lockKey)) return
    const scope = accountScope.current
    const lockToken = {}
    snsActionLock.current = lockToken
    inFlightAccountOpsRef.current.add(lockKey)
    setPrimaryBusyId(connection.id)
    setBusy(true)
    setBusyKind('primary')
    setActionError('')
    try {
      await api.snsConnections.setGooglePrimary({
        lineAccountId: accountId,
        connectionId: connection.connectionId ?? connection.id,
        expectedVersion: visiblePorts.primaryVersion,
      })
      if (scope !== accountScope.current) return
      await load()
    } catch (saveFailure) {
      if (scope !== accountScope.current) return
      if (isSaveConflict(saveFailure)) {
        await load()
        setActionError('ほかの人が先に主連携を変えました。いまの状態を読み込み直したので、もう一度お試しください。')
        return
      }
      const fieldFailure = saveErrors.capture(saveFailure)
      if (!fieldFailure) setActionError('主連携を切り替えられませんでした。もう一度お試しください。')
    } finally {
      inFlightAccountOpsRef.current.delete(lockKey)
      if (snsActionLock.current === lockToken) snsActionLock.current = null
      if (scope === accountScope.current && snsActionLock.current === null) {
        setBusy(false)
        setBusyKind(null)
        setPrimaryBusyId(null)
      }
    }
  }

  const busyId = busy ? removePlan?.connection.id ?? primaryBusyId : null
  const unitYen = `${formatNumber(SNS_SLOT_UNIT_YEN)}円`

  /** 段の頭：公式ロゴ・題・連携の個数・「接続を追加する」。接続が無いときは題の隣に「未接続」の札。 */
  const cardHead = (service: SnsService, serviceSlots: SnsServiceSlots, badge: { label: string; tone: 'success' | 'neutral' | 'danger' } | null, titleId: string) => {
    const connected = serviceSlots.connections.length > 0
    return (
      <div className={styles.cardHead}>
        <span className={styles.mark}>{service === 'googleBusiness' ? <GoogleMark size={22} /> : <InstagramMark size={22} />}</span>
        <h2 id={titleId} className={styles.cardTitle}>{serviceCardTitle(service)}</h2>
        {!connected && badge ? (
          <StatusBadge tone={badge.tone} size="compact" dot={false}>{badge.label}</StatusBadge>
        ) : null}
        <span className={styles.rowSpacer} />
        {connected ? (
          <>
            <span className={styles.count}>{slotCountText(serviceSlots, slots.contracted)}</span>
            <span className={styles.addWide}>
              <Button
                variant="secondary"
                size="compact"
                onClick={() => startAddition(service)}
                disabled={busy || (service === 'instagram' && instagramPending)}
                lockedReason={additionLockedReason(service)}
              >
                <Plus size={16} aria-hidden />
                接続を追加する
              </Button>
            </span>
          </>
        ) : null}
      </div>
    )
  }

  /** 細い画面の「接続を追加する」。一覧の下に幅いっぱいで置く（F2）。 */
  const addNarrow = (service: SnsService) => (
    <div className={styles.addNarrow}>
      <Button
        variant="secondary"
        fullWidth
        onClick={() => startAddition(service)}
        disabled={busy || (service === 'instagram' && instagramPending)}
        lockedReason={additionLockedReason(service)}
      >
        <Plus size={16} aria-hidden />
        接続を追加する
      </Button>
    </div>
  )

  const capabilities = (service: SnsService, connected: boolean) => (
    <>
      <p className={styles.listTitle}>{connected ? 'できること' : 'つなぐとできること'}</p>
      <ul className={styles.checks}>
        {CAPABILITIES[service].map((text) => <li key={text}><Check size={16} aria-hidden className={styles.checkMark} />{text}</li>)}
      </ul>
    </>
  )

  /* 札そのものではなく、共通部品 StatusBadge へ渡す状態の値（文言と色）だけを選ぶ。
     札の見た目は StatusBadge が持ち、この画面では作らない。 */
  const googleStatusLabel = visibleGoogleError || !visibleGoogle ? null : knownValue<{ label: string; tone: 'success' | 'neutral' | 'danger' }>(GOOGLE_CONNECTION_STATUS, visibleGoogle.connection.status, { label: '状態を確認できません', tone: 'neutral' })
  const igStatusLabel = igState ? knownValue<{ label: string; tone: 'success' | 'neutral' | 'danger' }>(INSTAGRAM_CONNECTION_STATUS, igState, { label: '状態を確認できません', tone: 'neutral' }) : null

  return (
    <SaveErrorScope errors={saveErrors}><SettingsPage
      layout="narrow-nav"
      boardId="y3GGTs"
      title={title}
      help={chosen?.help ?? 'メール・Googleビジネス・Instagram とつないで、受信箱での対応やお店の情報をまとめて扱います。'}
      navigation={<SettingsInnerNav inline />}
    >
      <div className={styles.body}>
        {role !== null && !canManage ? (
          <ReadOnlyNotice>閲覧のみの権限です。接続の追加・解除・主連携の変更はオーナーか管理者だけができます。</ReadOnlyNotice>
        ) : null}
        {searchParams.get('source') === 'hours' ? <Notice tone="info" action={accountStyle.status === 'ready' ? <Button href={restaurantStyle ? MANUAL_HOURS_HREF : "/booking/menus?tab=hours"}>営業時間を開く</Button> : undefined}>営業時間は、Googleとつなぐと取り込めます。{accountStyle.status !== 'ready' ? '店のスタイルを確認してから、手入力の場所をご案内します。' : <>つながない店は、{restaurantStyle ? '予約枠・休業日の「営業時間」' : '予約設定の「受付枠」'}で入れます。</>}</Notice> : null}
        {flash ? (
          <Notice tone={flash.tone} role="status" onClose={() => router.replace('/settings/sns', { scroll: false })}>
            {flash.text}
          </Notice>
        ) : null}
        {googleFlash && googleStatus !== 'pending_location' ? (
          <Notice tone={googleFlash.tone} role="status" onClose={() => router.replace('/settings/sns', { scroll: false })}>{googleFlash.text}</Notice>
        ) : null}
        {actionError && !removePlan && !addPlan ? <Notice tone="danger">{actionError}</Notice> : null}

        {shows('google') ? <Card appearance="outlined" layout="vertical" padding="default" gap="normal" aria-labelledby="sns-google-title">
          {cardHead('googleBusiness', slots.googleBusiness, googleStatusLabel, 'sns-google-title')}
          {!accountId ? (
            <ListState kind="empty" title="LINEアカウントを選んでください" description="画面右上で接続先のLINEアカウントを選んでください。" />
          ) : visibleGoogleError ? (
            <ListState kind="error" error={visibleGoogleError} onRetry={() => load()} />
          ) : !visibleGoogle ? (
            <ListState kind="loading" />
          ) : googleStatus === 'pending_location' ? (
            /* 店舗（ロケーション）を選ぶ段だけは既存の選択の画面をそのまま出す。 */
            <GoogleConnectionSettings key={accountId} accountId={accountId} data={visibleGoogle} onChanged={() => { void load() }} />
          ) : slots.googleBusiness.connections.length ? (
            <>
              {/* 枠の話は広い画面では題のすぐ下（F1 tIRy5）、細い画面では板の最後（F2 VH2Ga）。並べ替えは CSS の order が持つ。 */}
              <p className={`${styles.foot} ${styles.slotFoot}`}>{`契約済みの枠数までは、そのまま接続を追加できます。枠を超えて追加する場合は料金の確認があります（1枠 月額${unitYen}・税込、無料期間中は0円）。11個目からは個別見積もりです。`}</p>
              <SnsConnectionList
                slots={slots.googleBusiness}
                canManage={canManageGoogle}
                lockedReason={LOCKED_REASON}
                busyId={busyId}
                onReconnect={(connection) => beginConnect('googleBusiness', { connection })}
                /* 切り替えの口（版付き）が取れているときだけ［主連携にする］を置く。 */
                onSetPrimary={visiblePorts ? (connection) => setGooglePrimary(connection) : undefined}
                onDisconnect={(connection) => askDisconnect('googleBusiness', connection)}
                /* 行き先は行ごとに見る。店舗を選び終えた接続だけ営業時間の画面へ出す。 */
                rowLink={(connection) => connection.state === 'connected' && connection.locationName ? { href: '/settings/google-hours', label: '営業時間へ' } : null}
              />
              {restaurantStyle ? (
                <>
                  {/* 前からある件数の表と移動。店舗名と取り込んだ日時は行の中に出るので、ここでは繰り返さない。 */}
                  <CustomerInfoRows
                    rows={[
                      { label: '口コミ', value: visibleGoogle.summary.storedCount > 0 ? `${formatNumber(visibleGoogle.summary.storedCount)}件・未返信 ${formatNumber(visibleGoogle.summary.unrepliedCount)}件` : '—' },
                      { label: '投稿', value: visibleGoogle.summary.postsAttentionCount > 0 ? `要対応 ${formatNumber(visibleGoogle.summary.postsAttentionCount)}件` : '—' },
                    ]}
                  />
                  <div className={styles.btnRow}>
                    <TextLink href="/restaurant-test/google?tab=reviews">口コミへ</TextLink>
                    <TextLink href="/restaurant-test/google?tab=posts">投稿へ</TextLink>
                    <TextLink href="/restaurant-test/google?tab=profile">プロフィールへ</TextLink>
                  </div>
                </>
              ) : null}
              <p className={styles.foot}>主連携は、営業時間や店舗情報の正本となる接続です。予約枠や営業中の判定にはこの接続の情報を使います。「主連携にする」でいつでも切り替えられます。</p>
              {/* 細い画面の「接続を追加する」は主連携の説明のあと（F2 VH2Ga）。広い画面では隠れ、題の隣の押しボタンが残る（F1 tIRy5）。 */}
              {addNarrow('googleBusiness')}
              {capabilities('googleBusiness', true)}
            </>
          ) : (
            <>
              <p className={styles.cardSub}>Google アカウントを接続して、投稿する店舗（ロケーション）を選びます。</p>
              {capabilities('googleBusiness', false)}
              <div className={styles.actions}>
                <Button
                  variant="secondary"
                  widthReserve="idle"
                  data-guide-anchor="hours.googleConnect"
                  onClick={() => startAddition('googleBusiness')}
                  disabled={busy && busyKind !== 'google-connect'}
                  busy={busy && busyKind === 'google-connect'}
                  busyLabel="処理中…"
                  lockedReason={canManageGoogle ? additionLockedReason('googleBusiness') : LOCKED_REASON}
                >
                  <GoogleMark size={18} />
                  Google アカウントを接続する
                </Button>
              </div>
              <p className={styles.foot}>{`契約済みの枠数までは基本料金内で接続できます。枠を超えて追加する場合は追加連携枠（1枠 月額${unitYen}・税込、無料期間中は0円）を使います。11個目からは個別見積もりです。`}</p>
            </>
          )}
        </Card> : null}

        {instagramPending ? <Notice tone="info" role="status" onClose={cancelInstagramAttempt}>{INSTAGRAM_PENDING}</Notice> : null}
        {instagramNotice ? <Notice tone={instagramNotice.tone} role="status" onClose={() => setInstagramNotice(null)}>{instagramNotice.text}</Notice> : null}
        {shows('instagram') ? <Card id="instagram" appearance="outlined" layout="vertical" padding="default" gap="normal" aria-labelledby="sns-instagram-title">
          {cardHead('instagram', slots.instagram, igStatusLabel, 'sns-instagram-title')}
          {!accountId ? (
            <ListState kind="empty" title="LINEアカウントを選んでください" description="画面右上で接続先のLINEアカウントを選んでください。" />
          ) : visibleInstagramError ? (
            <ListState kind="error" error={visibleInstagramError} onRetry={() => load()} />
          ) : !igState ? (
            <ListState kind="loading" />
          ) : slots.instagram.connections.length ? (
            <>
              <SnsConnectionList
                slots={slots.instagram}
                canManage={canManage}
                lockedReason={LOCKED_REASON}
                busyId={busyId}
                onReconnect={(connection) => beginConnect('instagram', { connection })}
                onDisconnect={(connection) => askDisconnect('instagram', connection)}
                rowLink={(connection) => connection.state === 'connected' ? { href: '/chats?channel=instagram', label: '受信箱へ', lockedReason: role === 'viewer' ? '閲覧のみのため、この入口からは移動できません。受信箱から確認してください。' : canViewFeature('/chats', role) ? undefined : '受信箱を見る権限がありません' } : null}
              />
              {addNarrow('instagram')}
              {igState === 'connected' ? (
                /* 前からある［接続を確かめる］。閲覧しかできない人にも消さず、理由を添えて置く（F8）。 */
                <div className={styles.actions}>
                  <Button
                    variant="secondary"
                    widthReserve="idle"
                    onClick={() => checkInstagram()}
                    disabled={busy && busyKind !== 'instagram-check'}
                    busy={busy && busyKind === 'instagram-check'}
                    busyLabel="処理中…"
                    lockedReason={canManage ? undefined : LOCKED_REASON}
                  >
                    <RefreshCw size={16} aria-hidden />
                    接続を確かめる
                  </Button>
                </div>
              ) : null}
              {capabilities('instagram', true)}
              <p className={styles.foot}>Instagram のビジネスアカウント（またはクリエイターアカウント）でログインしてください。個人のアカウントは接続できません。</p>
            </>
          ) : igState === 'unconfigured' ? (
            <>
              {capabilities('instagram', false)}
              <p className={styles.note}>この環境には Instagram 接続の設定がありません。</p>
            </>
          ) : (
            <>
              <div className={styles.actions}>
                <Button
                  variant="secondary"
                  onClick={() => startAddition('instagram')}
                  disabled={busy}
                  busy={instagramPending}
                  busyLabel="接続を待っています…"
                  widthReserve="idle"
                  lockedReason={additionLockedReason('instagram')}
                >
                  <InstagramMark size={18} />
                  接続する
                </Button>
              </div>
              {capabilities('instagram', false)}
              <p className={styles.foot}>Instagram のビジネスアカウント（またはクリエイターアカウント）でログインしてください。個人のアカウントは接続できません。</p>
            </>
          )}
        </Card> : null}

        {shows('mail') ? (
          <Card id="email" appearance="outlined" layout="vertical" padding="default" gap="normal">
            <div className={styles.cardHead}><span className={styles.mark}><Mail size={20} aria-hidden /></span><h2 className={styles.cardTitle}>メール</h2></div>
            <p className={styles.cardSub}>お店のメールは「連携」の画面でつなぎます。</p>
            <div className={styles.actions}><Button href="/settings/connections?open=mail">連携の画面を開く</Button></div>
          </Card>
        ) : null}

      </div>


      {visibleInstagramGuide ? (
        <InstagramConnectionGuide
          onCancel={() => setInstagramGuide(null)}
          onConfirm={() => {
            if (visibleInstagramGuide.scope !== accountScope.current) return
            setInstagramGuide(null)
            // The shared Dialog invokes this during the click, while the browser allows opening a tab.
            void beginInstagramConnect(visibleInstagramGuide.target)
          }}
        />
      ) : null}

      {addPlan?.kind === 'over-quota' ? (
        <SnsSlotAdditionDialog
          plan={addPlan}
          accountName={accountName}
          busy={busy}
          error={actionError || undefined}
          onCancel={() => { setAddPlan(null); setActionError('') }}
          onConfirm={() => { void beginConnect(addPlan.service, { add: true }) }}
        />
      ) : null}

      {addPlan?.kind === 'individual-quote' ? (
        <SnsSlotQuoteDialog
          plan={addPlan}
          slots={slots}
          onCancel={() => setAddPlan(null)}
          onContact={() => { setAddPlan(null); router.push('/support') }}
        />
      ) : null}

      {removePlan && renderedDisconnectTicket && accountId !== null && confirmAccountId === accountId && confirmScope.current === accountScope.current ? (
        <SnsSlotRemovalDialog
          plan={removePlan}
          accountName={accountName}
          nextBillingLabel={null}
          busy={busy}
          error={actionError || undefined}
          onCancel={() => { disconnectTicket.current = null; setRemovePlan(null); setActionError('') }}
          onConfirm={() => { void runDisconnect() }}
        />
      ) : null}
      {manualHoursConfirm.dialog}
    </SettingsPage></SaveErrorScope>
  )
}
