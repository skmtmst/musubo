'use client'
import { FRIEND_PASSES_TAB_LABEL } from '@/lib/friend-detail-labels'

import CopyTextButton from '@/components/shared/copy-text-button'
import { Suspense, useEffect, useRef, useState } from 'react'
import { requestUnsavedAction } from '@/lib/unsaved-action'
import { useSearchParams } from 'next/navigation'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import { ArrowLeft, CircleCheck, Copy, List, MessageCircle, MessageSquare, Star, Workflow, Zap } from 'lucide-react'
import Avatar from '@/components/shared/avatar'
import Button from '@/components/shared/button'
import ActionMenu, { type ActionMenuItem } from '@/components/shared/action-menu'
import { RowMenu } from '@/components/shared/row-actions'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { useCustomerDeletion } from '@/lib/use-customer-deletion'
import Notice from '@/components/shared/notice'
import { notifyToast } from '@/components/shared/toast'
import ListState from '@/components/shared/list-state'
import StatusBadge from '@/components/shared/status-badge'
import TargetMissing from '@/components/shared/target-missing'
import { Tabs } from '@/components/shared/tabs'
import { FeatureDisabledScreen } from '@/components/feature-disabled-gate'
import { PageFrame } from '@/components/templates/page-frame'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { useAccount } from '@/contexts/account-context'
import { useFeatureVisibility } from '@/lib/use-feature-visibility'
import { api } from '@/lib/api'
import { formatYen } from '@/lib/format'
import { formatDay } from '@/lib/format'
import { knownValue } from '@/lib/known-value'
import { useFriendDetail } from './use-friend-detail'
import { useFriendStore } from './use-friend-store'
import AccountRequiredState from '@/components/shared/account-required-state'
import { useFriendDetailPermissions } from './permissions'
import { useScenarioPicker, useSupportEditor } from './dialogs'
import { inboxHrefForFriend } from './timeline'
import { SUPPORT_LABELS, SUPPORT_TONES } from './support'
import OverviewTab, { FriendSummaryRail } from './overview-tab'
import HistoryTab from './history-tab'
import InfoTab, { ALL_GROUP } from './info-tab'
import FormsTab from './forms-tab'
import ScenarioTab from './scenario-tab'
import BookingsTab from './bookings-tab'
import RemindersTab from './reminders-tab'
import { friendFilterHref } from '@/components/shared/friend-filter-band'
import ActionsTab from './actions-tab'
import MilesTab from './miles-tab'
import StampsTab from './stamps-tab'
import RichMenuTab from './rich-menu-tab'
import SalonChartTab from './salon-chart-tab'
import { SALON_CHART_PROBE_CURSOR } from './salon-chart-model'
import { salonChartsApi } from '@/lib/api/salon-charts'
import { useAccountStyle } from '@/hooks/use-account-style'
import styles from './detail.module.css'
import { PageHeading } from '@/components/templates/page-frame'
import { forbiddenMessageForRole } from '@/components/shared/role-forbidden-message'
import { useStaffRole } from '@/lib/staff-role'
import { emptyValue } from '@/components/shared/empty-value'
import { DetailLoading } from '@/components/templates/detail-page'
import ReadOnlyNotice from '@/components/shared/read-only-notice'


/*
 * ★V8 友だち詳細（Pencil「★P1-4 友だち詳細」・概要は ）。
 *
 * 入口は app/friends/detail/page.tsx（V8 のときだけこの画面）。
 * データの口・権限・失敗の扱いは今の画面と同じ（BEHAVIOR.md）。見せ方だけ絵どおり：
 * 板の頭（顔・名前・札・補足／…・個別操作・受信箱で開く）→ タブ → タブの中身。
 * タブの中身はタブごとのファイルに分けた。
 */

/** 直接開くURLも含めたタブの定義。 */
export const FRIEND_DETAIL_TABS = [
  { key: 'timeline', label: '概要' },
  { key: 'history', label: '履歴' },
  { key: 'charts', label: 'カルテ' },
  { key: 'info', label: '情報欄' },
  { key: 'forms', label: '回答フォーム' },
  { key: 'scenario', label: '配信・シナリオ' },
  { key: 'orders', label: FRIEND_PASSES_TAB_LABEL },
  { key: 'reminders', label: 'リマインダ' },
  { key: 'actions', label: 'アクション' },
  { key: 'miles', label: 'マイル' },
  { key: 'stamps', label: '来店スタンプ' },
  { key: 'richmenu', label: 'リッチメニュー' },
] as const
type TabKey = (typeof FRIEND_DETAIL_TABS)[number]['key']
const LINK_ONLY_TABS: readonly TabKey[] = ['scenario', 'reminders', 'actions', 'richmenu']

function FriendDetailV8Inner() {
  const staffRole = useStaffRole()
  const params = useSearchParams()
  const router = useRouter()
  const friendId = params.get('id') ?? ''
  const rawTab = params.get('tab')
  const tab: TabKey = (FRIEND_DETAIL_TABS.find((t) => t.key === rawTab)?.key ?? 'timeline') as TabKey
  const group = params.get('group') ?? ALL_GROUP
  const chartIdParam = params.get('chartId')
  const bookingIdParam = params.get('bookingId')
  const { selectedAccountId, selectedAccount } = useAccount()
  const accountStyle = useAccountStyle(selectedAccountId)
  const isSalonStore = accountStyle.data?.style === 'salon'
  const [chartMeta, setChartMeta] = useState<{ scope: string; hasAnyContent: boolean; exactChartCount?: number } | null>(null)
  const [chartReadOnlyScope, setChartReadOnlyScope] = useState<string | null>(null)
  const chartDraftCopy = useRef('')
  const chartDraftScope = useRef('')
  const chartScope = `${friendId}::${selectedAccountId ?? ''}`
  const currentChartMeta = chartMeta?.scope === chartScope ? chartMeta : null
  const chartReadOnly = chartReadOnlyScope === chartScope

  // サロン以外の店舗でも、スタイル変更前や引き継ぎ前の保存済みカルテがある友だちには「カルテ」タブを出す。
  useEffect(() => {
    if (!friendId || !selectedAccountId) return
    if (accountStyle.status !== 'ready' || accountStyle.data?.style === 'salon') return
    let active = true
    const controller = new AbortController()
    void salonChartsApi
      .overview(friendId, {
        limit: 1,
        cursor: SALON_CHART_PROBE_CURSOR,
        accountId: selectedAccountId,
        signal: controller.signal,
      })
      .then((res) => {
        if (!active || !res?.success) return
        setChartMeta((prev) => ({
          scope: chartScope,
          hasAnyContent: Boolean(res.data?.hasAnyContent),
          exactChartCount: prev?.scope === chartScope ? prev.exactChartCount : undefined,
        }))
      })
      .catch(() => {
        // 補助確認の失敗で友だち詳細の他タブ表示を妨げない。
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [accountStyle.data?.style, accountStyle.status, chartScope, friendId, selectedAccountId])

  const showChartsTab = isSalonStore || Boolean(currentChartMeta?.hasAnyContent) || tab === 'charts'
  // 情報欄タブは friend_fields の画面。オフのアカウントではタブごと出さない。
  const visibility = useFeatureVisibility(selectedAccountId)
  const fieldsEnabled = visibility.enabled('friend_fields')
  const bookingEnabled = visibility.enabled('booking')
  // 機能オフと確かめられた店だけ、来店スタンプのタブを出さない（読み込み中・失敗は出したまま）。
  const stampsOff = visibility.status === 'ready' && !visibility.enabled('visit_stamps')
  const data = useFriendDetail(friendId, selectedAccountId, tab)
  // マイルの読み込みでサーバーが機能オフと返した店だけ、マイルのタブと入口を出さない（失敗・読み込み中は出したまま）。
  const mileageOff = data.mileageStatus === 'disabled'
  const visibleTabs = FRIEND_DETAIL_TABS.filter((t) =>
    (showChartsTab || t.key !== 'charts') && (fieldsEnabled || t.key !== 'info') && (bookingEnabled || t.key !== 'orders') && (!mileageOff || t.key !== 'miles') && (!stampsOff || t.key !== 'stamps') && !LINK_ONLY_TABS.includes(t.key))
  const activeLinkOnlyTab = FRIEND_DETAIL_TABS.find((t) => t.key === tab && LINK_ONLY_TABS.includes(t.key))
  const perms = useFriendDetailPermissions()
  const { friend } = data
  const deletion = useCustomerDeletion(() => { router.push('/friends') })
  const deletionScope = useRef({ friendId, accountId: selectedAccountId, generation: 0 })
  if (deletionScope.current.friendId !== friendId || deletionScope.current.accountId !== selectedAccountId) {
    deletionScope.current = { friendId, accountId: selectedAccountId, generation: deletionScope.current.generation + 1 }
  }
  const currentScope = deletionScope.current
  const [deletionContext, setDeletionContext] = useState<{ scope: typeof currentScope; ticket: object; targetAccountId: string; friendName: string } | null>(null)
  const [paymentWarning,setPaymentWarning]=useState<{scope:typeof currentScope;amount:number;pendingCount:number;receivedAmount?:number;failedAmount?:number;failed?:boolean}|null>(null)
  useEffect(()=>{
    if(!deletion.target || deletionContext?.scope!==currentScope)return
    let active=true;setPaymentWarning(null)
    api.friends.deletionWarning(friendId).then(result=>{if(active)setPaymentWarning(result.success?{scope:currentScope,...result.data}:{scope:currentScope,amount:0,pendingCount:0,failed:true})}).catch(()=>{if(active)setPaymentWarning({scope:currentScope,amount:0,pendingCount:0,failed:true})})
    return ()=>{active=false}
  },[deletion.target,deletionContext,currentScope,friendId])
  const deletionTicket = useRef<object | null>(null)
  const deletionMounted = useRef(false)
  const canDelete = useRef(perms.manage); canDelete.current = perms.manage
  useEffect(() => { deletionMounted.current = true; return () => { deletionMounted.current = false } }, [])
  useEffect(() => {
    if (deletion.error && deletionContext && deletionContext.scope === deletionScope.current && deletion.target) deletionTicket.current = deletionContext.ticket
  }, [deletion.error, deletion.target, deletionContext])
  usePageTitle(friend?.displayName ?? '友だち詳細')
  usePageCrumbs([{ label: '友だち', href: '/friends' }])

  const [actionMenuOpen, setActionMenuOpen] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const [supportAlert, setSupportAlert] = useState('')
  const [scenarioNotice, setScenarioNotice] = useState('')
  useEffect(() => {
    setActionMenuOpen(false)
    setMoreMenuOpen(false)
    setSupportAlert('')
    setScenarioNotice('')
  }, [friendId, selectedAccountId])

  const support = useSupportEditor(
    friendId,
    (notice) => { setSupportAlert(''); notifyToast(notice, { tone: 'success' }); void data.loadFriend() },
    (message) => { setSupportAlert(message); void data.loadFriend() },
    selectedAccountId,
  )
  const scenario = useScenarioPicker(friendId, friend?.displayName ?? '', selectedAccountId, (notice) => {
    setScenarioNotice(notice)
    // 登録は履歴に現れうるので、取り済みなら取り直す。
    if (data.historyStatus === 'ready') void data.loadHistory()
  })

  const inbox = inboxHrefForFriend(friendId)
  // 「個別操作」＝この友だちへの操作。権限が無い操作は出さない（絵 2.）。
  const primaryActions: ActionMenuItem[] = [
    ...(perms.editSupport ? [{ id: 'support', label: '対応状況を編集', icon: <CircleCheck size={16} />, onSelect: () => void support.openEditor() }] : []),
    ...(fieldsEnabled && perms.saveFields
      ? [{ id: 'fields', label: '情報欄を編集', icon: <List size={16} />, onSelect: () => requestUnsavedAction(() => router.push(`/friends/detail?id=${encodeURIComponent(friendId)}&tab=info`)) }]
      : []),
    ...(perms.manage ? [{ id: 'scenario-enroll', label: 'シナリオに登録する', icon: <Workflow size={16} />, onSelect: () => void scenario.openPicker() }] : []),
    {
      id: 'send-template',
      label: 'テンプレートを送る',
      icon: <MessageSquare size={16} />,
      dividerBefore: perms.editSupport || perms.manage || (fieldsEnabled && perms.saveFields),
      onSelect: () => requestUnsavedAction(() => router.push(inbox)),
    },
  ]
  // 「…」＝関連する画面を開く。別の画面へ移るものは ↗（external）。
  const secondaryActions: ActionMenuItem[] = [
    { id: 'templates', label: 'テンプレート一覧を見る', icon: <List size={16} />, external: false, href: '/templates', onSelect: () => requestUnsavedAction(() => router.push('/templates')) },
    { id: 'scenarios', label: 'シナリオ一覧を見る', icon: <List size={16} />, external: false, href: '/scenarios', onSelect: () => requestUnsavedAction(() => router.push('/scenarios')) },
    { id: 'reminders', label: 'この友だちのリマインダを見る', icon: <List size={16} />, external: false, href: friendFilterHref('/reminders', friendId), onSelect: () => requestUnsavedAction(() => router.push(friendFilterHref('/reminders', friendId))) },
    ...(mileageOff ? [] : [{ id: 'mileage', label: 'マイルを確認', icon: <Star size={16} />, external: false, href: '/mileage', onSelect: () => requestUnsavedAction(() => router.push('/mileage')) }]),
    { id: 'duplicates', label: '重複候補を確認', icon: <Copy size={16} />, external: false, href: '/duplicates', onSelect: () => requestUnsavedAction(() => router.push('/duplicates')) },
    ...(perms.manage ? [{ id: 'delete-friend-data', label: '友だちのデータを削除する', tone: 'danger' as const, onSelect: () => {
      if (!deletionMounted.current || !canDelete.current || deletion.busy || currentScope !== deletionScope.current || data.loading || !friend || friend.id !== friendId) return
      const ticket = {}; deletionTicket.current = ticket
      setPaymentWarning(null)
      setDeletionContext({ scope: currentScope, ticket, targetAccountId: friend.lineAccountId ?? '', friendName: friend.displayName })
      deletion.open({ id: friendId, name: 'この友だちのデータ', kind: 'friend_data', path: `/api/friends/${encodeURIComponent(friendId)}/data` })
    } }] : []),
    { id: 'back-to-list', label: '友だち一覧へ戻る', icon: <ArrowLeft size={16} />, dividerBefore: true, onSelect: () => requestUnsavedAction(() => router.push('/friends')) },
  ]

  // ---- 開けないとき（白い板の中に1つだけ。題・タブは出さない） ----
  if (!friendId) {
    return <TargetMissing kind="unspecified" title="見る友だちが指定されていません" description="友だちの一覧から、見たい人を選び直してください。" backHref="/friends" backLabel="友だち一覧へ戻る" />
  }
  const protectedCopy = [
    ...data.fields.filter(f => (data.values[f.id] ?? '') !== (f.value ?? '')).map(f => `${f.name}: ${data.values[f.id] ?? ''}`),
    ...(chartDraftScope.current === chartScope ? [chartDraftCopy.current] : []),
  ].filter(Boolean).join('\n')
  const copyDraft = protectedCopy ? <CopyTextButton value={protectedCopy} variant="secondary" size="standard" label="下書きをコピーする" aria-label="下書きをコピーする" /> : null
  if (!data.loading && data.loadForbidden) {
    // 403 は見つからない案内より先に分ける（監査 228-003）。
    return <TargetMissing kind="error" title="この友だちを見る権限がありません" onRetry={() => void data.loadFriend()} description={`${forbiddenMessageForRole(staffRole, 'store', { error: data.loadForbiddenError })}${protectedCopy ? ' 書きかけの内容が残っています。読み込み直すと書きかけは消えます。先にコピーしてください。' : ''}`} backHref="/friends" backLabel="友だち一覧へ戻る" actionLayout="row" action={copyDraft ? <>{copyDraft}<Button variant="secondary" onClick={() => void data.loadFriend()}>もう一度読み込む</Button><Button variant="secondary" href="/friends">友だち一覧へ戻る</Button></> : undefined} />
  }
  if (!data.loading && (data.friendMissing || (!data.error && !friend))) {
    return <TargetMissing kind="not-found" title="この友だちは見つかりません" description={`削除されたか、別の LINE アカウントの人です。一覧から選び直してください。${protectedCopy ? ' 書きかけの内容が残っています。必要ならコピーしてから戻ってください。' : ''}`} accountName={selectedAccount?.name} backHref="/friends" backLabel="友だち一覧へ戻る" actionLayout="row" action={copyDraft ? <>{copyDraft}<Button variant="secondary" href="/friends">友だち一覧へ戻る</Button></> : undefined} />
  }
  if (!data.loading && !friend) {
    return <TargetMissing kind="error" title="友だちを読み込めませんでした" description="通信が切れたか、サーバが応えませんでした。しばらくしてから、もう一度読み込んでください。" onRetry={() => data.loadFriend()} />
  }

  const status = friend?.support?.status
  const createdValid = Boolean(friend?.createdAt && Number.isFinite(Date.parse(friend.createdAt)))
  const subtitle = friend
    ? `LINE 表示名：${friend.displayName || emptyValue('unknown')}・${createdValid ? `${formatDay(friend.createdAt).replace(/（.）$/, '')}に友だち追加` : emptyValue('unknown')}・担当 ${friend.support?.operatorName ?? '未割り当て'}`
    : '読み込んでいます…'
  const realName = data.fields.find((f) => f.fixedKey === 'name')?.value ?? data.friend?.realName ?? ''

  return (
    <PageFrame kind="detail" boardId="Q5F2QE">
      <PageHeading title={friend?.displayName ?? '友だち詳細'}
        help={<>{subtitle}</>}
        leading={<Avatar name={friend?.displayName} src={friend?.pictureUrl} size={52} />}
        titleAccessory={status ? <StatusBadge tone={knownValue(SUPPORT_TONES, status, 'neutral')}>{knownValue(SUPPORT_LABELS, status, '状態を確認できません')}</StatusBadge> : friend ? <span className={styles.faint}>やり取りなし</span> : null}
        actions={<><span className={styles.menuAnchor}>
          <RowMenu
            label="その他の操作"
            menuLabel="関連する画面を開く"
            items={secondaryActions}
            open={moreMenuOpen}
            onOpenChange={(next) => { setMoreMenuOpen(next); setActionMenuOpen(false) }}
          />
        </span><span className={styles.menuAnchor}>
          <Button
            aria-haspopup="menu"
            aria-expanded={actionMenuOpen}
            onClick={() => { setActionMenuOpen((v) => !v); setMoreMenuOpen(false) }}
          >
            <Zap aria-hidden />個別操作
          </Button>
          <ActionMenu open={actionMenuOpen} items={primaryActions} ariaLabel="この友だちへの個別操作" onClose={() => setActionMenuOpen(false)} />
        </span><Button href={inbox} variant="primary"><MessageCircle aria-hidden />受信箱で開く</Button></>} />

      {perms.viewOnly ? (
        <div className={styles.band}>
          <ReadOnlyNotice >閲覧のみで見ています。変える操作は管理者に頼んでください。</ReadOnlyNotice>
        </div>
      ) : tab === 'charts' && data.friend && chartReadOnly ? (
        <div className={styles.band}>
          <ReadOnlyNotice >閲覧のみで見ています。変える操作はオーナーか管理者に頼んでください。</ReadOnlyNotice>
        </div>
      ) : null}

      <div className={styles.tabs}>
        <Tabs
          label="友だち詳細の中身"
          items={[...visibleTabs, ...(activeLinkOnlyTab ? [activeLinkOnlyTab] : [])].map((t) => ({
            label: t.label,
            count: t.key === 'charts' ? currentChartMeta?.exactChartCount : undefined,
            href: `/friends/detail?id=${encodeURIComponent(friendId)}&tab=${t.key}${group === ALL_GROUP ? '' : `&group=${encodeURIComponent(group)}`}`,
            current: tab === t.key,
          }))}
        />
      </div>

      {data.error && friend ? (
        <div className={styles.notice}><Notice tone="danger" message={data.error} onClose={() => data.setError('')} /></div>
      ) : null}
      {supportAlert ? (
        <div className={styles.notice}>
          <Notice tone="warn" message={supportAlert} onClose={() => setSupportAlert('')} />
        </div>
      ) : null}

      {data.loading || !friend ? (
        <div className={styles.pane}><DetailLoading /></div>
      ) : tab === 'timeline' ? (
        <OverviewTab
          friend={friend}
          friendId={friendId}
          data={data}
          perms={perms}
          fields={data.fields}
          values={data.values}
          realName={realName}
          onEditSupport={() => void support.openEditor()}
          onEnrollScenario={() => void scenario.openPicker()}
          scenarioNotice={scenarioNotice}
        />
      ) : tab === 'history' ? (
        <HistoryTab friend={friend} friendId={friendId} data={data} />
      ) : tab === 'charts' ? (
        <SalonChartTab
          onDraftCopy={(text) => { chartDraftScope.current = chartScope; chartDraftCopy.current = text }}
          friendId={friendId}
          accountId={selectedAccountId}
          initialChartId={chartIdParam}
          initialBookingId={bookingIdParam}
          onClearUrlTarget={() => {
            if (!chartIdParam && !bookingIdParam) return
            router.replace(`/friends/detail?id=${encodeURIComponent(friendId)}&tab=charts${group === ALL_GROUP ? '' : `&group=${encodeURIComponent(group)}`}`)
          }}
          onOverviewMeta={(meta) => {
            setChartMeta((prev) => {
              if (
                prev?.scope === chartScope
                && prev.hasAnyContent === meta.hasAnyContent
                && prev.exactChartCount === meta.exactChartCount
              ) {
                return prev
              }
              return {
                scope: chartScope,
                hasAnyContent: meta.hasAnyContent,
                exactChartCount: meta.exactChartCount,
              }
            })
            const nextReadOnlyScope = meta.readOnly ? chartScope : null
            setChartReadOnlyScope((prev) => (prev === nextReadOnlyScope ? prev : nextReadOnlyScope))
          }}
        />
      ) : tab === 'info' ? (
        fieldsEnabled ? (
          /* ：情報欄タブも左に概要と同じ要点（顧客情報・対応・タグ・マイル・メモ）を置く。 */
          <div className={styles.overview}>
            <FriendSummaryRail friend={friend} friendId={friendId} data={data} perms={perms} fields={data.fields} values={data.values} realName={realName} onEditSupport={() => void support.openEditor()} />
            <InfoTab friendId={friendId} group={group} data={data} perms={perms} />
          </div>
        ) : visibility.status === 'ready' ? <FeatureDisabledScreen featureId="friend_fields" />
          : visibility.status === 'error' ? <ListState kind="error" title="機能の設定を確認できませんでした" />
          : <ListState kind="loading" title="機能の設定を確認しています" />
      ) : tab === 'forms' ? (
        <FormsTab data={data} />
      ) : tab === 'scenario' ? (
        <ScenarioTab canEnroll={perms.manage} onEnroll={() => void scenario.openPicker()} />
      ) : tab === 'orders' ? (
        bookingEnabled ? <BookingsTab accountId={selectedAccountId} friendId={friendId} friendName={realName || friend?.displayName || ''} canEdit={perms.manage} />
          : visibility.status === 'ready' ? <FeatureDisabledScreen featureId="booking" />
          : visibility.status === 'error' ? <ListState kind="error" title="機能の設定を確認できませんでした" />
          : <ListState kind="loading" title="機能の設定を確認しています" />
      ) : tab === 'reminders' ? (
        <RemindersTab friendId={friendId} />
      ) : tab === 'actions' ? (
        <ActionsTab friendId={friendId} />
      ) : tab === 'miles' ? (
        mileageOff ? <FeatureDisabledScreen featureId="mileage" />
          : <MilesTab friendId={friendId} balanceSource={data.mileageStatus === 'ready' ? data.mileage?.balanceSource ?? 'musubo' : null} />
      ) : tab === 'stamps' ? (
        stampsOff ? <FeatureDisabledScreen featureId="visit_stamps" />
          : visibility.status === 'ready' && selectedAccountId ? <StampsTab friendId={friendId} accountId={selectedAccountId} />
          : visibility.status === 'error' ? <ListState kind="error" title="機能の設定を確認できませんでした" />
          : <ListState kind="loading" title="機能の設定を確認しています" />
      ) : (
        <RichMenuTab />
      )}

      {tab !== 'timeline' && scenarioNotice ? <div className={styles.notice}><Notice tone="success" message={scenarioNotice} onClose={() => setScenarioNotice('')} /></div> : null}
      {support.dialog}
      {scenario.dialog}
      <ConfirmDialog open={deletion.target !== null && deletionContext?.scope === currentScope} title="友だちのデータを削除しますか？" deleteName="この友だちのデータ"
        description="お客さまから削除の依頼を受けた場合に実行してください。次の顧客データを削除します。元に戻せません。監査・支払・審査の記録と外部サービスのデータは残ります。"
        destructive confirmDisabled={deletion.blocked || !paymentWarning || paymentWarning.scope !== currentScope} busy={deletion.busy} busyLabel="削除中…" error={deletion.error}
        onConfirm={() => {
          if (!paymentWarning || paymentWarning.scope !== currentScope || !deletionMounted.current || !canDelete.current || !deletionContext || deletionContext.scope !== deletionScope.current || deletionContext.ticket !== deletionTicket.current) return
          deletionTicket.current = null
          void deletion.confirm()
        }} onCancel={() => {
          if (!deletionContext || deletionContext.ticket !== deletionTicket.current) return
          deletionTicket.current = null; deletion.close()
        }}>
        {deletionContext ? <OperationTargetSummary accounts={[{ id: deletionContext.targetAccountId }]} externalTarget={{ label: '友だち', name: deletionContext.friendName }} /> : null}
        {!paymentWarning || paymentWarning.scope!==currentScope ? <Notice tone="info" message="未払いの報酬を確かめています。" /> : paymentWarning.failed ? <Notice tone="warn" message="未払いの報酬を確かめられませんでした。口座は消去します。受け取ったCSVに含まれる分の名前は控えに残します。先に支払いを確認するか、控えを取ってください。" /> : (paymentWarning.amount-(paymentWarning.failedAmount??0))>0 || paymentWarning.pendingCount>0 ? <Notice tone="warn" message={`未払いの報酬 ${formatYen(paymentWarning.amount-(paymentWarning.failedAmount??0))}${paymentWarning.pendingCount>0 ? `・承認待ち ${paymentWarning.pendingCount}件（金額未確定）` : ''}。削除すると名前と口座が消え、誰への支払いか分からなくなります。先に払うか、控えを取ってください。`} /> : null}
        {(paymentWarning?.failedAmount ?? 0) > 0 ? <Notice tone="warn" message={`振込ができていない報酬 ${formatYen(paymentWarning?.failedAmount ?? 0)}。手で精算してください。名前は控えに残し、口座を消します。`} /> : null}
        {(paymentWarning?.receivedAmount ?? 0) > 0 ? <Notice tone="warn" message={`銀行用CSVに入っていて振込済みかもしれない額 ${formatYen(paymentWarning?.receivedAmount ?? 0)}。振り込んだか確かめてください。名前は控えに残し、口座を消します。`} /> : null}
        <ul>
          <li>プロフィール・情報欄・タグとの紐付け・メモ</li>
          <li>トークと送信待ち・配信・予約などの顧客記録</li>
          <li>回答と添付した写真・PDF・本人確認書類</li>
          <li>未添付の書類・登録した写真など</li>
        </ul>
      </ConfirmDialog>
    </PageFrame>
  )
}

/*
 * 友だちの中身を読む本体の手前の門。所属店は中身を返さない口だけで確かめ、いま選んでいる店とそろうまで本体を描かない
 * （本体の中のフックが友だちの中身を先に読まないように）。店を替えたら、その描き替えの時点で本体を外す。
 * 所属店の店名も上のバーと同じアカウントの一覧から引き、上のバーで選べない店は見つからない時と同じ扱いにする。
 */
function FriendDetailStoreGate() {
  const params = useSearchParams()
  const friendId = params.get('id') ?? ''
  const { selectedAccountId, accounts, setSelectedAccountId } = useAccount()
  const { state, reload } = useFriendStore(friendId)
  if (!friendId) return <FriendDetailV8Inner />
  if (state.status === 'ready' && state.lineAccountId === selectedAccountId) {
    return <FriendDetailV8Inner key={`${friendId}:${selectedAccountId}`} />
  }
  // 画面を先に配り、Worker にこの口がまだ無い間は、店を選んでいれば今までどおり本体を開く。
  if (state.status === 'unavailable' && selectedAccountId) return <FriendDetailV8Inner key={`${friendId}:${selectedAccountId}`} />
  if (state.status === 'loading' || state.status === 'unavailable' || !selectedAccountId) return <FriendStoreFrame><div className={styles.pane}><DetailLoading /></div></FriendStoreFrame>
  if (state.status === 'error') {
    return (
      <FriendStoreFrame>
        <TargetMissing kind="error" title="友だちを読み込めませんでした" description="通信が切れたか、サーバが応えませんでした。しばらくしてから、もう一度読み込んでください。" error={state.error ?? undefined} onRetry={reload} />
      </FriendStoreFrame>
    )
  }
  const home = state.status === 'ready' ? accounts.find((account) => account.id === state.lineAccountId) : undefined
  if (!home) {
    return (
      <FriendStoreFrame>
        <AccountRequiredState card={{ title: 'この友だちは見つかりません', description: '店を選び直してください。', action: <Button href="/friends" variant="primary">友だち一覧へ</Button> }} />
      </FriendStoreFrame>
    )
  }
  const homeName = home.displayName || home.name
  return (
    <FriendStoreFrame>
      <AccountRequiredState card={{
        title: `この友だちは「${homeName}」の友だちです`,
        description: '切り替えると、この画面をそのまま開きます。',
        action: <Button variant="primary" onClick={() => setSelectedAccountId(home.id)}>{`${homeName} に切り替える`}</Button>,
      }} />
    </FriendStoreFrame>
  )
}

/** 門の表示の間も、題とパンくずは友だち詳細のものにする（友だちの名前を読んでいないので出さない）。 */
function FriendStoreFrame({ children }: { children: React.ReactNode }) {
  usePageTitle('友だち詳細')
  usePageCrumbs([{ label: '友だち', href: '/friends' }])
  return <>{children}</>
}

export default function FriendDetailV8() {
  return (
    <Suspense fallback={<div className={styles.pane}><DetailLoading /></div>}>
      <FriendDetailStoreGate />
    </Suspense>
  )
}
