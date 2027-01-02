'use client'

import { knownValue } from '@/lib/known-value'

import { describeApiFailure } from '@/components/shared/api-error-message'
import { requiredText } from '@/lib/form-requirement'
import { inboundEmailReason } from './inbound-email-reason'
const FIELD_REQUIREMENTS = {
  draft_customerName: requiredText("お客さまのお名前を入れてください。"),
  draft_startsAt: requiredText('来店の日時を入れてください。'),
}

import CopyTextButton from '@/components/shared/copy-text-button'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Copy, RefreshCw } from 'lucide-react'
import HelpTip from '@/components/shared/help-tip'
import MediaVerificationCard from './media-verification-card'
import { channelStatus, MEDIA_ORDER, type RestaurantChannel } from './channel-status'
import MailForwardDialog, { type IntakeAddressState } from './mail-forward-dialog'
import MediaConnectDialog from './media-connect-dialog'
import { isMediaConnectCode } from './media-connect-guides'
import { useRouter } from 'next/navigation'
import Notice from '@/components/shared/notice'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import { useStaffRole } from '@/lib/staff-role'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { Field } from '@/components/shared/form-controls'
import Button from '@/components/shared/button'
import ListState from '@/components/shared/list-state'
import { DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { TextField } from '@/components/shared/text-field'
import Card, { CardHeader } from '@/components/shared/card'
import KpiCard from '@/components/shared/kpi-card'
import StatusBadge from '@/components/shared/status-badge'
import DateTimeField from '@/components/shared/date-time-field'
import { datetimeLocalJstToUtcIso } from '@/lib/jst-datetime'
import { fetchApi } from '@/lib/api'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import { restaurantTestApi, type RestaurantIntakeAddress } from '@/lib/restaurant-test-api'
import { Status } from '@/v8/restaurant/booking-kit/public/shell/index'
import { DialogNote, RowMore, RsDialog } from '@/v8/restaurant/booking-kit/public/parts/index'
import { dayLabelParen, formatAt } from './format'
export type { RestaurantChannel } from './channel-status'
import styles from './inventory.module.css'
import { BOOKING_SITES_ANCHOR, BOOKING_SITES_COMPLETE_SIGNAL, BOOKING_SITES_SAVED_SIGNAL, emitGuideSignal, guideAnchorAttribute, useGuideSignal } from '@/v8/onboarding/public/guide-overlay/index'
import TruncatedText from '@/components/shared/truncated-text'
import { emptyValue } from '@/components/shared/empty-value'
import NumberInput from '@/components/shared/number-field'
import { SaveErrorField } from '@/components/shared/save-form-errors'


/*
 * ★V8 予約枠・在庫「予約経路の連携」タブ（板 `hQQlt`）。
 *
 * 取り込みアドレス（メール転送）と今日の取り込み → 予約経路の表（媒体ごとの受け取り方・状態・
 * 今日の件数・最後に届いた時刻・読めなかった数）→ 読めなかったもの（手で直して取り込む）。
 * 口：/api/restaurant-test/intake-addresses・channels・inbound-emails（・/:id/manual-import）。
 * 検証環境は受信専用。媒体へは書き戻さない。
 */

type InboundEmail = {
  id: string
  storeId: string
  receivedAt: string
  status: string
  reason: string | null
  mediaCode: string | null
  mediaName: string | null
}

const METHOD_LABEL: Record<RestaurantChannel['receiveMethod'], string> = {
  email_forward: 'メール転送',
  direct: '直接つなぐ',
  manual: '手入力',
}

const accountQuery = (accountId: string, storeId: string) =>
  `account_id=${encodeURIComponent(accountId)}&storeId=${encodeURIComponent(storeId)}`

export default function ChannelsBoard({ accountId, storeId, storeName, date, canEdit: allowedByRole, timezone }: {
  accountId: string
  storeId: string
  storeName?: string | null
  timezone?: string
  /** 店舗の今日（YYYY-MM-DD）。「今日の取り込み」の見出しに使う。 */
  date: string
  canEdit: boolean
}) {
  const [addresses, setAddresses] = useState<RestaurantIntakeAddress[] | null>(null)
  const [channels, setChannels] = useState<RestaurantChannel[] | null>(null)
  const [emails, setEmails] = useState<InboundEmail[] | null>(null)
  const [total, setTotal] = useState<number | null>(null)
  const [failed, setFailed] = useState(false)
  const [channelsError, setChannelsError] = useState('')
  const [addressesError, setAddressesError] = useState('')
  /* 発行した直後の答え。直後の読み直しがまだ古い一覧を返しても、発行したアドレスを出す。 */
  const [issued, setIssued] = useState<{ storeId: string; id: string; address: string } | null>(null)
  const [emailsError, setEmailsError] = useState('')
  const [loading, setLoading] = useState(true)
  const loadingRef = useRef(false)
  const loadSeqRef = useRef(0)
  const [reissueOpen, setReissueOpen] = useState(false)
  const scope = JSON.stringify([accountId, storeId])
  const [reissueScope, setReissueScope] = useState('')
  const scopeIdentity = useRef({ key: scope })
  if (scopeIdentity.current.key !== scope) scopeIdentity.current = { key: scope }
  const reissueTicket = useRef<object | null>(null)
  const renderedScope = scopeIdentity.current
  const renderedTicket = reissueTicket.current
  useEffect(() => { setReissueOpen(false); setReissueScope(''); reissueTicket.current = null }, [scope])
  useEffect(() => () => { reissueTicket.current = null }, [])
  const role = useStaffRole()
  const lockedReason = usePermissionLockReason(allowedByRole, 'manager')
  const canEdit = allowedByRole && !lockedReason
  const canEditRef = useRef(canEdit)
  canEditRef.current = canEdit
  const router = useRouter()
  const [detail, setDetail] = useState<InboundEmail | null>(null)
  const [importing, setImporting] = useState<InboundEmail | null>(null)
  const [draft, setDraft] = useState({ customerName: '', guestCount: '2', startsAt: '' })
  const importRef = useRef<HTMLDivElement>(null)
  const [fieldErrors, setFieldErrors] = useState<{ customerName?: string; guestCount?: string; startsAt?: string }>({})
  const [importError, setImportError] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null)
  const [reload, setReload] = useState(0)
  /* 取り込みを止める確認（Pen 1218-booking-seat-flow 5）。止める・再開の口は設定の［止める］と同じ。 */
  const [stopping, setStopping] = useState<RestaurantChannel | null>(null)
  const [toggling, setToggling] = useState(false)
  /* 窓は開いた店のものだけを出す。店が切り替わったら閉じ、前の店のアドレスを見せない。 */
  const [storeCodeEditing, setStoreCodeEditing] = useState(false)
  const leave = useUnsavedGuard({ dirty: storeCodeEditing, busy })
  const [connecting, setConnecting] = useState<{ scope: string; code: string } | null>(null)
  const connectingCode = connecting?.scope === scope ? connecting.code : null
  const [addressScope, setAddressScope] = useState('')
  /* つなぐ窓の［管理画面を開く］の行き先。店ごとに登録した URL を使い、読めない時はサイトの入口を開く。 */
  const [adminUrls, setAdminUrls] = useState<{ scope: string; urls: Record<string, string | null> } | null>(null)
  const needsAdminUrl = connectingCode !== null && isMediaConnectCode(connectingCode)
  useEffect(() => {
    if (!needsAdminUrl) return
    let alive = true
    void restaurantTestApi.mediaLinks(accountId, storeId)
      .then((res) => { if (alive) setAdminUrls({ scope: JSON.stringify([accountId, storeId]), urls: Object.fromEntries(res.data.map((link) => [link.code, link.loginUrl])) }) })
      .catch(() => undefined)
    return () => { alive = false }
  }, [accountId, storeId, needsAdminUrl])

  useEffect(() => {
    const seq = ++loadSeqRef.current
    loadingRef.current = true
    setLoading(true)
    setFailed(false)
    setChannelsError('')
    setAddressesError('')
    setEmailsError('')
    void Promise.allSettled([
      /* 取り込みアドレスと読めなかったメールは管理者だけの口。閲覧のみでは空として扱う。 */
      canEdit ? restaurantTestApi.listIntakeAddresses(accountId, storeId).then((res) => res.data) : Promise.resolve([] as RestaurantIntakeAddress[]),
      fetchApi<{ success: true; data: RestaurantChannel[] }>(`/api/restaurant-test/channels?${accountQuery(accountId, storeId)}`).then((res) => res.data),
      canEdit
        ? fetchApi<{ success: true; data: InboundEmail[]; total: number }>(`/api/restaurant-test/inbound-emails?${accountQuery(accountId, storeId)}&status=quarantined`).then((res) => res)
        : Promise.resolve({ data: [] as InboundEmail[], total: 0 }),
    ]).then(([addrRes, chansRes, mailsRes]) => {
      if (seq !== loadSeqRef.current) return
      loadingRef.current = false
      setLoading(false)
      if (chansRes.status === 'rejected') {
        setFailed(true)
        setChannelsError(describeApiFailure(chansRes.reason, '予約経路の読み込み'))
        return
      }
      setChannels(Array.isArray(chansRes.value) ? chansRes.value : [])
      setAddressScope(JSON.stringify([accountId, storeId]))
      if (addrRes.status === 'fulfilled') {
        setAddresses(Array.isArray(addrRes.value) ? addrRes.value : [])
      } else {
        setAddresses(null)
        setAddressesError(describeApiFailure(addrRes.reason, '取り込みアドレスの読み込み'))
      }
      if (mailsRes.status === 'fulfilled') {
        setEmails(Array.isArray(mailsRes.value.data) ? mailsRes.value.data : [])
        setTotal(mailsRes.value.total ?? 0)
      } else {
        setEmails(null)
        setTotal(null)
        setEmailsError(describeApiFailure(mailsRes.reason, '読めなかったメールの読み込み'))
      }
    })
    return () => {
      loadSeqRef.current += 1
      loadingRef.current = false
    }
  }, [accountId, storeId, canEdit, reload])

  /* つなぐ窓を開いている間の読み直し。失敗しても画面は今のまま残す。 */
  const refreshChannels = useCallback(() => {
    const seq = loadSeqRef.current
    void fetchApi<{ success: true; data: RestaurantChannel[] }>(`/api/restaurant-test/channels?${accountQuery(accountId, storeId)}`)
      .then((res) => { if (seq === loadSeqRef.current && Array.isArray(res.data)) setChannels(res.data) })
      .catch(() => undefined)
  }, [accountId, storeId])

  const retryLoad = useCallback(() => {
    if (loadingRef.current) return
    setReload((n) => n + 1)
  }, [])

  const pendingIssued = issued && issued.storeId === storeId && !addresses?.some((row) => row.id === issued.id) ? issued.address : null
  const scopedAddresses = addressScope === scope ? addresses : null
  const address = pendingIssued ?? scopedAddresses?.[0]?.address ?? null


  /*
    はじめにやること「グルメサイトと連携する」の［完了して次へ］（A06）。
    吹き出しの合図を受けて、この店に印を残す。残せたら案内へ合図を返し、実測を読み直してもらう。
  */
  const completingGuide = useRef(false)
  const completeGuide = useCallback(() => {
    if (!canEdit || completingGuide.current) return
    if (!address) { setMessage({ tone: 'error', text: '先に取り込みアドレスを発行してください。' }); return }
    completingGuide.current = true
    void restaurantTestApi.completeBookingSitesStep(accountId, storeId)
      .then((res) => {
        if (res?.success) emitGuideSignal(BOOKING_SITES_SAVED_SIGNAL, accountId)
        else setMessage({ tone: 'error', text: '完了にできませんでした。もう一度押してください。' })
      })
      .catch(() => setMessage({ tone: 'error', text: '完了にできませんでした。もう一度押してください。' }))
      .finally(() => { completingGuide.current = false })
  }, [accountId, address, canEdit, storeId])
  useGuideSignal(BOOKING_SITES_COMPLETE_SIGNAL, canEdit, completeGuide)

  const issue = () => {
    if (!canEdit || busy) return
    setBusy(true)
    void restaurantTestApi.issueIntakeAddress(accountId, storeId)
      .then((res) => {
        if (res?.data?.address) setIssued({ storeId, id: res.data.id, address: res.data.address })
        setMessage({ tone: 'success', text: '取り込みアドレスを発行しました。' }); setReload((n) => n + 1)
        /* はじめにやること「グルメサイトと連携する」の手順1（発行）が済んだ合図（A06）。 */
        emitGuideSignal(BOOKING_SITES_ANCHOR, accountId)
      })
      .catch(() => setMessage({ tone: 'error', text: '取り込みアドレスを発行できませんでした。' }))
      .finally(() => setBusy(false))
  }

  const manualImport = () => {
    if (!canEdit || !importing || busy) return
    const errors: typeof fieldErrors = {}
    if ((FIELD_REQUIREMENTS.draft_customerName.check(draft.customerName) !== null)) errors.customerName = 'お客さまのお名前を入れてください。'
    const guests = Number(draft.guestCount)
    if (!Number.isInteger(guests) || guests < 1 || guests > 100) errors.guestCount = '人数は1〜100の整数で入れてください。'
    let startsAt = ''
    try { if (draft.startsAt) startsAt = datetimeLocalJstToUtcIso(draft.startsAt) } catch { /* 日時の入力欄へ理由を出す */ }
    const startsAtError = FIELD_REQUIREMENTS.draft_startsAt.check(startsAt)
    if (startsAtError) errors.startsAt = startsAtError
    setFieldErrors(errors); setImportError('')
    if (Object.keys(errors).length) {
      requestAnimationFrame(() => { const field = importRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]'); field?.focus(); field?.scrollIntoView?.({ block: 'center' }) })
      return
    }
    setBusy(true)
    void fetchApi(`/api/restaurant-test/inbound-emails/${encodeURIComponent(importing.id)}/manual-import?account_id=${encodeURIComponent(accountId)}`, {
      method: 'POST',
      body: JSON.stringify({ customerName: draft.customerName.trim(), guestCount: Number(draft.guestCount), startsAt }),
    })
      .then(() => { setImporting(null); setMessage({ tone: 'success', text: '予約台帳へ取り込みました。卓は空いている卓から自動で選びました。' }); setReload((n) => n + 1) })
      .catch((error: unknown) => setImportError(describeApiFailure(error, '取り込み')))
      .finally(() => setBusy(false))
  }

  if (failed) {
    return <ListState kind="error" title="予約経路を読み込めませんでした" description={channelsError || '予約経路を読み込めませんでした。'} onRetry={retryLoad} />
  }
  if (!channels) return <ListState kind="loading" />

  const shown = MEDIA_ORDER
    .map((code) => channels.find((channel) => channel.code === code))
    .filter((channel): channel is RestaurantChannel => Boolean(channel))
  const ikyu = shown.find((channel) => channel.code === 'ikyu')
  const verificationRows = shown.flatMap((channel) => channel.verification && channel.code !== 'ikyu' ? [{ channelId: channel.id, name: channel.name, verification: channel.verification }] : [])
  const startVerification = (verificationId: string) => {
    if (!canEditRef.current) return
    void fetchApi(`/api/restaurant-test/media-verifications/${encodeURIComponent(verificationId)}/start?account_id=${encodeURIComponent(accountId)}`, {
      method: 'POST',
      body: JSON.stringify({ storeId }),
    }).then(() => setReload((n) => n + 1)).catch(() => setReload((n) => n + 1))
  }

  const automaticChannels = shown.filter((channel) => channel.receiveMethod !== 'manual' && channel.status !== 'preparing')
  const received = automaticChannels.some((channel) => channel.todayCount === null)
    ? null : automaticChannels.reduce((sum, channel) => sum + (channel.todayCount ?? 0), 0)

  const toggleImport = (channel: RestaurantChannel, enabled: boolean) => {
    if (!canEditRef.current || toggling) return
    setToggling(true)
    void fetchApi(`/api/restaurant-test/media-email-import/${encodeURIComponent(channel.code)}?account_id=${encodeURIComponent(accountId)}`, {
      method: 'PUT',
      body: JSON.stringify(enabled
        ? { storeId, enabled: true, expectedVersion: channel.emailImportVersion ?? 0, heldAction: 'import' }
        : { storeId, enabled: false, expectedVersion: channel.emailImportVersion ?? 0 }),
    })
      .then(() => {
        setStopping(null)
        setMessage({ tone: 'success', text: enabled ? `${channel.name}をつなぎ直しました。` : `${channel.name}の接続を解除しました。` })
        setReload((n) => n + 1)
      })
      .catch((error: unknown) => { setStopping(null); setMessage({ tone: 'error', text: describeApiFailure(error, enabled ? '取り込みの再開' : '取り込みの停止') }); setReload((n) => n + 1) })
      .finally(() => setToggling(false))
  }

  const intake: IntakeAddressState = address ? { status: 'ready', address } : addressesError ? { status: 'error' } : scopedAddresses ? { status: 'none' } : { status: 'loading' }
  const connectingSite = shown.find((channel) => channel.code === connectingCode)

  const rowItems = (channel: RestaurantChannel) => [
    { id: 'records', label: '取り込んだ記録を見る', onSelect: () => router.push(`/restaurant-test/reservations?source=${encodeURIComponent(channel.code)}`) },
    ...(canEdit && (channel.code === 'ikyu' || isMediaConnectCode(channel.code)) && channel.emailImportEnabled !== false ? [{ id: 'forward', label: 'つなぎ方を見る', onSelect: () => setConnecting({ scope, code: channel.code }) }] : []),
    ...(canEdit && channel.emailImportSupported === true
      ? [channel.emailImportEnabled === false
        ? { id: 'resume-import', group: 'manage' as const, label: 'もう一度つなぐ', onSelect: () => toggleImport(channel, true) }
        : { id: 'stop-import', group: 'destructive' as const, label: '接続解除', onSelect: () => setStopping(channel) }]
      : []),
  ]

  return (
    <div data-design-node="hQQlt" className={styles.channels}>
      {role !== null && !canEdit ? <ReadOnlyNotice need="manager" /> : null}
      {message ? <Notice role="status" tone={message.tone === 'success' ? 'success' : 'danger'} message={message.text} /> : null}
      {/* 絵 mVUo3：左に取り込みアドレス（欄＋コピー・3つの操作）、右に今日の取り込み（中身の高さ）。 */}
      <div className={styles.channelCards}>
        <Card layout="vertical" padding="default" gap="tight" surface="standard" className={styles.card} aria-labelledby="rs-intake-title" {...guideAnchorAttribute(BOOKING_SITES_ANCHOR)}>
          <CardHeader size="stacked" titleId="rs-intake-title" title="予約メールの取り込みアドレス" help={<HelpTip label="取り込みアドレスの使い方">予約サイトの管理画面で、予約のお知らせメールの通知先にこのアドレスを足します。足すと予約サイトから確認のメールが届き、下の「予約サイトの確認」に手順が出ます。</HelpTip>} />
          <p className={styles.cardText}>予約サイトから届く予約のお知らせメールを、このアドレスへ転送すると台帳に入ります。</p>
          {addressesError ? (
            <Notice tone="danger" action={<Button onClick={retryLoad} disabled={loading} busy={loading}>もう一度読み込む</Button>}>
              {addressesError}
            </Notice>
          ) : null}
          <Field label="取り込みアドレス" htmlFor="rs-intake-address" optional={false}>
            <div className={styles.addressBox}>
              <TextField id="rs-intake-address" readOnly title={address ?? undefined} value={addressesError ? '読み込めませんでした' : address ?? (canEdit ? 'まだ発行されていません' : '管理者だけが見られます')} />
              {address ? <CopyTextButton variant="secondary" icon={<Copy size={16} aria-hidden="true" />} value={address} aria-label="取り込みアドレスをコピー" /> : null}
            </div>
          </Field>
          <div className={styles.cardActions}>
            {/* 発行中は［発行する］の幅を保つ。発行後は別のボタンとして描き、その幅を［発行し直す］へ持ち越さない。 */}
            {addressesError ? null : address
              ? <Button key="reissue" lockedReason={lockedReason} onClick={() => { reissueTicket.current = {}; setReissueScope(scope); setReissueOpen(true) }} disabled={!canEdit || busy}><RefreshCw size={16} aria-hidden="true" />発行し直す（旧は 90 日で失効）</Button>
              : <Button key="issue" lockedReason={lockedReason} variant="primary" disabled={!canEdit || busy} onClick={issue} busy={Boolean(busy)} busyLabel="処理中…">発行する</Button>}
          </div>
        </Card>
        <Card layout="vertical" padding="default" gap="tight" surface="standard" className={styles.todayCard} aria-labelledby="rs-today-title">
          <CardHeader size="stacked" titleId="rs-today-title" title="今日の取り込み" />
          <div className={styles.todayStats} title={`${dayLabelParen(date)}0:00〜いま`}>
            <KpiCard className={styles.todayStat} title="取り込んだ" value={received} unit={received === null ? '' : '件'} detail={null} icon={null} presentation="inline" />
            <KpiCard className={styles.todayStat} title="読めなかった" value={emailsError || total === null ? null : total} unit={emailsError || total === null ? '' : '件'} detail={null} icon={null} presentation="inline" valueTone={!emailsError && total !== null && total > 0 ? 'danger' : 'default'} loading={loading && emails === null && !emailsError} />
          </div>
        </Card>
      </div>
      <MediaVerificationCard rows={verificationRows} canEdit={canEdit} lockedReason={lockedReason ?? undefined} timezone={timezone} onStart={startVerification} />
      <DataTable presentation="channels" mobileMinWidth="46rem">
        <thead>
          <TableHeadRow>
            <Th className={styles.chName}>経路</Th>
            <Th className={styles.chMethod}>受け取り方</Th>
            <Th className={styles.chStatus}>状態</Th>
            <Th className={styles.chToday}>今日</Th>
            <Th className={styles.chLast}>最後に届いた</Th>
            <Th className={styles.chUnread}>読めなかった</Th>
            <Th className={styles.chOps}><span className="sr-only">操作</span></Th>
          </TableHeadRow>
        </thead>
        <tbody>
          {shown.map((channel) => {
            const state = channel.emailImportEnabled === false ? { value: 'paused', label: '接続解除中', tone: 'neutral' as const } : channelStatus(channel)
            const preparing = channel.status === 'preparing'
            return (
              <Tr key={channel.id} data-row-id={channel.id}>
                <Td><TruncatedText value={channel.name} /></Td>
                <Td><TruncatedText value={knownValue(METHOD_LABEL, channel.receiveMethod, '受け取り方法を確認できません')} /></Td>
                <Td>{state.tone ? <StatusBadge tone={state.tone}>{state.label}</StatusBadge> : <Status value={state.value} label={state.label} />}</Td>
                <Td>{preparing || channel.todayCount === null ? emptyValue('unknown') : channel.todayCount}</Td>
                <Td>{preparing ? emptyValue('unknown') : formatAt(channel.lastReceivedAt, timezone)}</Td>
                <Td>{preparing || channel.receiveMethod === 'manual' ? emptyValue('unknown') : channel.unreadableCount ?? emptyValue('unknown')}</Td>
                <Td><RowMore subject={channel.name} items={rowItems(channel)} /></Td>
              </Tr>
            )
          })}
        </tbody>
      </DataTable>
      {canEdit ? (
        <Card layout="vertical" padding="default" gap="tight" surface="standard" className={styles.card} aria-labelledby="rs-unread-title">
          <CardHeader size="stacked" titleId="rs-unread-title" title="読めなかったもの" />
          <p className={styles.cardText}>取り込めなかった予約メールです。個人情報を守るため、メールの本文は表示しません。</p>
          {emailsError ? (
            <ListState kind="error" title="読めなかったメールを読み込めませんでした" description={emailsError} onRetry={retryLoad} />
          ) : !emails ? (
            <ListState kind="loading" />
          ) : emails.length === 0 ? (
            <ListState kind="empty" title="いま残っているものはありません" description="読めなかった予約メールは、ここに残ります。" />
          ) : emails.map((mail) => (
            <div key={mail.id} className={styles.unreadRow}>
              <p className={styles.unreadMain}><TruncatedText value={[formatAt(mail.receivedAt, timezone), mail.mediaName ?? mail.mediaCode ?? '媒体不明', inboundEmailReason(mail.reason)].join('・')} /></p>
              <Button onClick={() => setDetail(mail)}>詳しく見る</Button>
              <Button variant="primary" onClick={() => { setDraft({ customerName: '', guestCount: '2', startsAt: '' }); setFieldErrors({}); setImportError(''); setImporting(mail) }}>手で直して取り込む</Button>
            </div>
          ))}
        </Card>
      ) : null}
      <MailForwardDialog
        open={connectingCode === 'ikyu'}
        intake={intake}
        lastReceived={ikyu?.lastReceivedAt ? formatAt(ikyu.lastReceivedAt, timezone) : null}
        onRetry={retryLoad}
        onRefresh={refreshChannels}
        verification={ikyu?.verification}
        connected={ikyu?.verification?.status === 'connected' || Boolean(ikyu?.lastReceivedAt)}
        issuing={busy}
        onIssue={issue}
        onStart={startVerification}
        storeCode={ikyu?.storeCode}
        onEditingChange={setStoreCodeEditing}
        onSaveStoreCode={(storeCode) => restaurantTestApi.saveMediaStoreCode(accountId, 'ikyu', { storeId, storeCode }).then(refreshChannels)}
        onClose={() => setConnecting(null)}
      />
      {connectingSite && isMediaConnectCode(connectingSite.code) ? (
        <MediaConnectDialog
          key={connectingSite.code}
          open
          code={connectingSite.code}
          adminUrl={adminUrls?.scope === scope ? adminUrls.urls[connectingSite.code] : null}
          intake={intake}
          lastReceived={connectingSite.lastReceivedAt ? formatAt(connectingSite.lastReceivedAt, timezone) : null}
          verification={connectingSite.verification}
          connected={connectingSite.verification?.status === 'connected' || Boolean(connectingSite.lastReceivedAt)}
          issuing={busy}
          onIssue={issue}
          onRetry={retryLoad}
          onRefresh={refreshChannels}
          onStart={startVerification}
          onClose={() => setConnecting(null)}
        />
      ) : null}
      <RsDialog
        open={reissueOpen && reissueScope === scope}
        title="取り込みアドレスを発行し直しますか？"
        width={480}
        top={220}
        busy={busy}
        onCancel={() => { reissueTicket.current = null; setReissueOpen(false) }}
        actions={(
          <>
            <Button type="button" onClick={() => { reissueTicket.current = null; setReissueOpen(false) }} disabled={busy}>キャンセル</Button>
            <Button lockedReason={lockedReason} type="button" variant="primary" disabled={!canEdit || busy} busy={busy} busyLabel="処理中…" onClick={() => { if (!renderedTicket || renderedTicket !== reissueTicket.current || renderedScope !== scopeIdentity.current || !canEditRef.current || reissueScope !== scope) return; reissueTicket.current = null; setReissueOpen(false); issue() }}>発行し直す</Button>
          </>
        )}
      >
        <OperationTargetSummary accounts={[{ id: accountId }]} store={{ id: storeId, name: storeName }} />
        <DialogNote>新しいアドレスを発行します。今のアドレスも 90 日は受け取り、その後は使えなくなります。予約サイトの転送先を新しいアドレスへ変えてください。</DialogNote>
      </RsDialog>
      <RsDialog
        open={Boolean(stopping)}
        title="接続を解除しますか？"
        width={480}
        top={220}
        busy={toggling}
        onCancel={() => setStopping(null)}
        actions={(
          <>
            <Button type="button" onClick={() => setStopping(null)} disabled={toggling}>キャンセル</Button>
            <Button type="button" variant="danger" disabled={!canEdit || toggling} busy={toggling} busyLabel="処理中…" onClick={() => { if (stopping) toggleImport(stopping, false) }}>接続解除</Button>
          </>
        )}
      >
        <DialogNote>{stopping ? `${stopping.name}の予約が予約台帳に入らなくなります。解除中に届いた予約メールは最長30日保管します。いつでもつなぎ直せます。` : ''}</DialogNote>
      </RsDialog>
      <RsDialog
        open={Boolean(detail)}
        title="読めなかったメール"
        width={520}
        top={200}
        onCancel={() => setDetail(null)}
        actions={<Button onClick={() => setDetail(null)}>閉じる</Button>}
      >
        {detail ? (
          <dl className={styles.detailList}>
            <dt>媒体</dt><dd>{detail.mediaName ?? detail.mediaCode ?? '媒体不明'}</dd>
            <dt>受信</dt><dd>{formatAt(detail.receivedAt, timezone)}</dd>
            <dt>読めなかった理由</dt><dd>{inboundEmailReason(detail.reason)}</dd>
          </dl>
        ) : null}
        <DialogNote>メールの本文はこの画面には出しません。媒体の管理画面で予約の中身を確かめてから、手で直して取り込んでください。</DialogNote>
      </RsDialog>
      <RsDialog
        open={Boolean(importing)}
        title="手で直して取り込む"
        width={520}
        top={200}
        busy={busy}
        onCancel={() => setImporting(null)}
        noValidate
        onSubmit={manualImport}
        actions={(
          <>
            <Button type="button" onClick={() => setImporting(null)} disabled={busy}>キャンセル</Button>
            <Button lockedReason={lockedReason} type="submit" variant="primary" busy={busy} busyLabel="取り込み中…" widthReserve="idle" disabled={!canEdit || busy}>台帳へ取り込む</Button>
          </>
        )}
      >
        <div ref={importRef} className={styles.manualFields}>
        {importError ? <Notice tone="danger" message={importError} /> : null}
        <Field label="お客さまのお名前" htmlFor="rs-import-name" error={fieldErrors.customerName} requirement={FIELD_REQUIREMENTS.draft_customerName}>
          <SaveErrorField names={["customerName","draft.customerName","customer_name","draft.customer_name"]}><TextField id="rs-import-name" required value={draft.customerName} onChange={(event) => setDraft({ ...draft, customerName: event.target.value })} /></SaveErrorField>
        </Field>
        <div className={styles.pair}>
          <Field label="人数" htmlFor="rs-import-guests" error={fieldErrors.guestCount}>
            <SaveErrorField names={["guestCount","draft.guestCount","guest_count","draft.guest_count"]}><NumberInput id="rs-import-guests" type="number" min={1} max={100} required value={draft.guestCount} onChange={(event) => setDraft({ ...draft, guestCount: event.target.value })} /></SaveErrorField>
          </Field>
          <Field label="来店の日時" htmlFor="rs-import-at" error={fieldErrors.startsAt} requirement={FIELD_REQUIREMENTS.draft_startsAt}>
            <SaveErrorField names={["startsAt","draft.startsAt","starts_at","draft.starts_at"]}><DateTimeField id="rs-import-at" invalid={Boolean(fieldErrors.startsAt)} required value={draft.startsAt} onChange={(next) => setDraft({ ...draft, startsAt: next })} /></SaveErrorField>
          </Field>
        </div>
        </div>
        <DialogNote>取り込むと、空いている卓から自動で選んで予約台帳に入れます。</DialogNote>
      </RsDialog>
      <UnsavedLeaveDialog open={leave.leaveTarget !== null} subject="一休の店舗番号" onConfirm={leave.confirmLeave} onCancel={leave.cancelLeave} />
    </div>
  )
}
