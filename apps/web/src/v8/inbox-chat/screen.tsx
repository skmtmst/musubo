'use client'
import { INBOX_READ_REFRESH_EVENT } from '@/lib/events';
import { withRequestTimeout } from '@/lib/request-timeout'
import { notifySaved } from '@/components/shared/toast'

import { useListSnapshot } from '@/lib/use-list-snapshot'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard';
import type { SavedViewDraft, SavedViewSaveResult } from '@/components/chats/saved-view-dialog';
import Notice from '@/components/shared/notice';
import type { InsertTextFieldHandle } from '@/components/shared/insert-text-field';
import Button from '@/components/shared/button';
import { SaveErrorScope } from '@/components/shared/save-form-errors';
import { InboxPage } from '@/components/templates/inbox-page';
import { useAccount } from '@/contexts/account-context';
import { api,type ChatDetailMessage } from '@/lib/api';
import { IdempotencyKeyStore } from '@/lib/idempotency-key-store';
import { useStaffRole } from '@/lib/staff-role';
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog';
import { useSamePageUrl } from '@/lib/use-same-page-url';
import { useInsertTokenNames } from '@/lib/use-insert-token-names';
import { useInboxAi } from '@/v8/ai-reply/public/inbox-ai/index'
import { useRouter,useSearchParams } from 'next/navigation';
import { Suspense,useCallback,useEffect,useRef,useState } from 'react';
import { InboxSort,jstDatetimeLocalToIso,MESSAGE_MAX_LENGTH,SAVED_VIEW_URL_KEY,StatusFilter,inboxSortFromParam,resolveInboxChannel,statusFilters,type OldestAttentionTarget } from './inbox-model';

import { ConnectedInstagramConversation } from './instagram-conversation'
import FriendInfoSidebarBoundary from '@/components/chats/friend-info-sidebar-boundary'
import FriendInfoSidebar from '@/components/chats/friend-info-sidebar'
import { useInstagramSelection } from './use-instagram-selection'
import { accountEmailChatTarget } from './account-email-chat-target'
import { inboxChatKey, isLineChat } from './inbox-channel-identity'
import StoreEmailThread from './store-email-thread'
import { useStoreEmailConnection } from './use-store-email-connection'
import InboxConversation from './inbox-conversation-view';
import InboxCustomerPanel from './inbox-customer-panel';
import InboxList from './inbox-list-view';
import { InstagramInboxPermissionNotice, useInboxChannelTabs } from './inbox-channel-tabs';
import { savedViewFailureMessage } from './saved-view-failure';
import { useInboxActions } from './use-inbox-actions';
import { useInboxConversation } from './use-inbox-conversation';
import { useInboxDraft } from './use-inbox-draft';
import { useInboxLists } from './use-inbox-lists';
import { useInboxSavedViews } from './use-inbox-saved-views';
import { useInboxSchedule } from './use-inbox-schedule';
import { useInboxScroll } from './use-inbox-scroll';
import { useInboxSearch } from './use-inbox-search';
import { useInboxSend } from './use-inbox-send';
import { useInboxStats } from './use-inbox-stats';
import { useInboxSubscription } from './use-inbox-subscription';

import { useInboxDeepLink } from './use-inbox-deep-link';
import { useInboxPanel } from './use-inbox-panel';
import { useInboxPresenceHeartbeat } from './use-inbox-presence-heartbeat';

const CHAT_PAGE_SIZE = 200
const EMAIL_PAGE_SIZE = 200
const CHAT_MESSAGE_PAGE_SIZE = 100

function ChatsPageInner({ channel, emailInboxEnabled, storeConnectionId, emailConnectionError, emailConnectionLoading, retryEmailConnection }: { channel: 'all' | 'line' | 'instagram' | 'email'; emailInboxEnabled: boolean; storeConnectionId: string | null; emailConnectionError: string; emailConnectionLoading: boolean; retryEmailConnection: () => void }) {


  const router = useRouter()

  const params = useSearchParams()
  // URLが指す保存検索のID。再読込・URL共有からの復元元。
  const savedViewParam = (params.get(SAVED_VIEW_URL_KEY) ?? '').trim()

  const { selectedAccountId, loading: accountsLoading } = useAccount()

  const channelTabs = useInboxChannelTabs()

  // 中央ペインで開いているメール。LINEのトークと排他。
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null)
  const [readAttempt, setReadAttempt] = useState(0)
  const [emailSelectionScope, setEmailSelectionScope] = useState<string | null>(null)
  const emailScope = JSON.stringify([selectedAccountId, storeConnectionId])
  const setDeepLinkedThread = useCallback<typeof setSelectedThreadId>(next => { setEmailSelectionScope(null); setSelectedThreadId(next) }, [])
  // 切替直後の1描画でも、前のアカウントで開いたメールを表示しない。
  const visibleThreadId = emailInboxEnabled && (!emailSelectionScope || emailSelectionScope === emailScope) && (channel === 'all' || channel === 'email') ? selectedThreadId : null

  const [selectedChatId, setSelectedChatId] = useState<string | null>(null)
  const visibleChatId = channel === 'all' || channel === 'line' ? selectedChatId : null

  /*
   * URLの `?status=` で絞り込み済みの受信箱を開けるようにする（IDEA-01）。
   * ダッシュボードの「対応が必要な受信」は `?status=unread` でここへ来る。
   * 旧い深掘りリンクの `unanswered=1` も「未対応」として受ける。
   */
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(() => {
    const raw = (params.get('status') ?? '').trim()
    if (statusFilters.some((f) => f.key === raw)) return raw as StatusFilter
    if (params.get('unanswered') === '1' || params.get('unanswered') === 'true') return 'unread'
    return 'all'
  })

  /* 並び（未読が先／新しい順）は URL の `?sort=` が正本。戻る・共有で同じ並びに戻る。 */
  const samePageUrl = useSamePageUrl()
  const sortOrder = inboxSortFromParam(params.get('sort') ?? (channel === 'all' ? 'latest' : null))
  const setSortOrder = (next: InboxSort) => {
    const query = new URLSearchParams(params.toString())
    query.set('sort', next)
    const text = query.toString()
    samePageUrl.replace(`${window.location.pathname}${text ? `?${text}` : ''}`)
  }

  const [quickFilter, setQuickFilter] = useState<'all' | 'reply' | 'overdue'>('all')

  const [assigneeFilter, setAssigneeFilter] = useState('all')

  const [filterOpen, setFilterOpen] = useState(false)

  const [unreadOnly, setUnreadOnly] = useState(false)

  // 一覧が長くなると状態の絞り込みだけでは足りない（設計 `ListPane` の「名前で検索」）。
  // 送信側で絞ると、打つたびに一覧を取り直して重い。手元で絞る。
  const urlNameQuery = params.get('q')
  const [nameQuery, setNameQuery] = useState(() => (urlNameQuery ?? '').slice(0, 200))
  useEffect(() => { if (urlNameQuery !== null) setNameQuery(urlNameQuery.slice(0, 200)) }, [urlNameQuery])
  useEffect(() => {
    const onPaletteSearch = (event: Event) => {
      const value: unknown = (event as CustomEvent).detail
      if (typeof value === 'string') setNameQuery(value.slice(0, 200))
    }
    window.addEventListener('musubo:command-palette-chat-search', onPaletteSearch)
    return () => window.removeEventListener('musubo:command-palette-chat-search', onPaletteSearch)
  }, [])

  // 送信の細かい設定。既定は畳む。出しっぱなしだと入力欄が縦に伸びて
  // トークが読めなくなる。
  const [showComposerOptions, setShowComposerOptions] = useState(false)

  const [showTemplatePicker, setShowTemplatePicker] = useState(false)

  // G-4: ピッカーで「まとめて選ぶ」で選んだ本文たち。送る前に確認する。
  const [pendingPack, setPendingPack] = useState<{ texts: string[]; chatId: string; accountId: string | null; revision?: number } | null>(null)

  // Send mode: 'enter' = Enter sends, Shift+Enter = newline; 'shift-enter' = reverse
  /*
   * 送信キーの初期値は Shift + Enter（設定で切り替え可能）。
   *
   * Enter 単体だと書きかけの改行操作で取り消せない送信が起きてしまうため、
   * 誤送信の起きにくい方を既定にする。一度選ぶと chat.sendMode に保存される。
   * メール側（email-thread.tsx）も同じ保存キー・同じ既定値に揃える。
   */
  const [sendMode, setSendMode] = useState<'enter' | 'shift-enter'>('shift-enter')

  const [error, setError] = useState('')

  const [sending, setSending] = useState(false)

  // 引用返信の対象メッセージ。会話の中の1件を引用して返す。
  const [quotedMessage, setQuotedMessage] = useState<ChatDetailMessage | null>(null)

  /* 訂正：送ったあとは取り消せない。間違えた吹き出しの［訂正を送る］から、見本の文と引用を入れて人が送る。 */
  const [correctingId, setCorrectingId] = useState<string | null>(null)

  const staffRole = useStaffRole()
  useInboxPresenceHeartbeat(staffRole !== null && staffRole !== 'viewer')

  /* 送り手（G8）：選ぶと、お客さまの LINE でメッセージの上に出る名前と顔が変わる。空は店の名前。 */
  const { value: senderId, setValue: setSenderId } = useListSnapshot(selectedAccountId ?? '', '')

  const sendLockRef = useRef(false)

  const sendKeysRef = useRef(new IdempotencyKeyStore())


  const isComposingRef = useRef(false)

  // 返信の文の欄（札の入る欄）。引用・AIの下書き・訂正のあとに焦点を戻す。
  const textareaRef = useRef<InsertTextFieldHandle>(null)
  // 返信の札の名前（友だち情報・共通情報）。会話ごとに作り直す返信欄で取り直さないよう、アカウントごとに1回読む。
  const tokenNames = useInsertTokenNames(selectedAccountId)

  // 会話を素早く切り替えたとき、前の会話の遅い応答で現在の詳細を
  // 上書きしない。注目操作が別の友だちへ向く取り違えもここで防ぐ。
  const detailRequestIdRef = useRef(0)

  const detailAccountRef = useRef(selectedAccountId)

  /*
   * いま画面で開いている会話ID。通信の応答が「どの会話へ向けたものか」を
   * 照合するために描画のたびに同期する（listFilterKeyRef と同じ型）。
   * 切替後に届いた古い応答の履歴マージ・入力欄クリア・予約一覧反映を止める。
   */
  const selectedChatIdRef = useRef<string | null>(selectedChatId)

  selectedChatIdRef.current = selectedChatId

  // Load/save sendMode preference (guarded — privacy-restricted browsers throw)
  useEffect(() => {
    try {
      const saved = localStorage.getItem('chat.sendMode')
      if (saved === 'enter' || saved === 'shift-enter') setSendMode(saved)
    } catch { /* localStorage unavailable */ }
  }, [])

  useEffect(() => {
    try { localStorage.setItem('chat.sendMode', sendMode) } catch { /* ignore */ }
  }, [sendMode])

  // 状態の切り替えの5つの押し場所。選んでいる所だけ Tab で止まる
  // （ラジオの決まり）。左右・先頭・末尾のキーで選ぶ。

  const hasInboxFilters = Boolean(
    nameQuery.trim()
    || statusFilter !== 'all'
    || quickFilter !== 'all'
    || assigneeFilter !== 'all'
    || unreadOnly,
  )

  const {
    imageInputRef,
    imageError,
    pendingImageMeta,
    setPendingImageMeta,
    imagePreviewOpen,
    setImagePreviewOpen,
    attachDraftsRef,
    pendingAttachment,
    putAttachment,
    handlePickAttachment,
    retryAttachment,
    clearPendingAttachment,
    dropOver,
    setDropOver,
    clearPendingImage,
    messageContent,
    setMessageContent,
    pendingImage,
    setPendingImage,
    pendingImageRef,
    dropSentDraft,
    imageUploading,
  } = useInboxDraft({
    selectedAccountId,
    selectedChatId,
  })

  useEffect(() => { setPendingPack(null); setImagePreviewOpen(false) }, [selectedChatId, selectedAccountId, setImagePreviewOpen])

  // INBOX-29: 上限を超えた本文は送らせない(下書きは消さない)。
  const messageLength = messageContent.length

  const messageOverLimit = messageLength > MESSAGE_MAX_LENGTH

  const {
    chats,
    setChats,
    beginChatRead,
    debouncedNameQuery,
    setDebouncedNameQuery,
    statusFilterRef,
    loading,
    chatListFailed,
    loadingMore,
    hasMoreChats,
    listScrollRef,
    slaEnabled,
    overdueTotal,
    setSlaReload,
    listFilterKey,
    chatListCompletedKey,
    loadChats,
    loadMoreChats,
    loadChatsQuietly,
  } = useInboxLists({
    CHAT_PAGE_SIZE,
    EMAIL_PAGE_SIZE,
    nameQuery,
    selectedAccountId,
    emailInboxEnabled: false,
    statusFilter,
    assigneeFilter,
    unreadOnly,
    quickFilter,
    sort: sortOrder,
    socialChannel: channel, respectSla: channel === 'line', emailConnectionId: storeConnectionId, storeEmailEnabled: emailInboxEnabled,
    setError,
  })

  const emailItems = chats.map(accountEmailChatTarget).filter((item): item is NonNullable<typeof item> => item !== null)
  const emailError = emailConnectionError
  const emailLoading = emailConnectionLoading
  const unconfiguredChannel = !loading && chatListCompletedKey === listFilterKey && !chatListFailed && chats.length === 0
    ? channel === 'email' && !emailInboxEnabled && !emailError && !emailLoading ? 'email'
      : channelTabs.unconfiguredChannel
    : null
  const hasMoreEmails = false
  const loadingMoreEmails = false
  const loadEmails = async (_offset?: number, append?: boolean) => {
    if (emailConnectionError) { retryEmailConnection(); return }
    if (append) await loadMoreChats(); else await loadChatsQuietly()
  }

  const instagram = useInstagramSelection(selectedAccountId, chats, Boolean(visibleChatId || visibleThreadId || (channel !== 'all' && channel !== 'instagram')), () => {
    setSelectedChatId(null); setSelectedThreadId(null); setNarrowList(false); if (narrowDesktop && narrowMode === 'list') narrowFocus.current = 'back'
    deepLinkRequestIdRef.current += 1; deepLinkIdRef.current = null; setDeepLinkNotice('')
  }, setError)
  const selectAccountEmail = (chat: (typeof chats)[number]) => {
    const target = accountEmailChatTarget(chat)
    if (!target || target.accountId !== selectedAccountId || target.connectionId !== storeConnectionId) { retryEmailConnection(); setError('メールの接続情報を読み直しています。もう一度会話を選んでください。'); return }
    handleSelectEmail(target.threadId)
  }

  // 入力からdebounce反映までを「0件」と断定しない。古い条件の結果が一瞬見えるため。
  const nameQueryPending = nameQuery.trim() !== debouncedNameQuery

  const currentFilterNotLoaded = chatListCompletedKey !== listFilterKey
    || ((channel === 'all' || channel === 'email') && emailConnectionLoading)
  const inboxListLoading = nameQueryPending || currentFilterNotLoaded
  const inboxListRefreshing = !inboxListLoading && (loading || emailLoading)
  const inboxListFailed = chatListFailed || ((channel === 'all' || channel === 'email') && Boolean(emailError))

  const {
    scheduledSends,
    scheduledSendsFailed,
    scheduleInput,
    setScheduleInput,
    showSchedulePanel,
    setShowSchedulePanel,
    scheduling,
    loadScheduledSends,
    handleScheduleSend,
    handleCancelScheduled,
  } = useInboxSchedule({
    tokenNames,
    detailAccountRef,
    selectedChatIdRef,
    selectedChatId,
    getFriendName: () => chatDetail?.id === selectedChatId ? chatDetail.friendName : undefined,
    messageContent,
    pendingImage,
    pendingAttachment,
    setError,
    selectedAccountId,
    dropSentDraft,
    pendingImageRef,
    setPendingImage,
    setPendingImageMeta,
    attachDraftsRef,
    putAttachment,
    setMessageContent,
    quotedMessage,
    sendKeysRef,
    setQuotedMessage,
  })

  /** 予約時刻の変更。datetime-local の JST 値はオフセットを付けて口へ渡す(INBOX-21)。 */
  const handleReschedule = async (scheduleId: string, nextAt: string) => {
    if (!selectedChatId || !nextAt) return
    try {
      const res = await api.chats.updateScheduled(selectedChatId, scheduleId, { scheduledAt: jstDatetimeLocalToIso(nextAt) })
      if (res.success) await loadScheduledSends(selectedChatId)
    } catch (reason) {
      saveErrors.capture(reason)
      setError('予約時刻の変更に失敗しました。一覧を読み込み直してください。')
      void loadScheduledSends(selectedChatId)
    }
  }
  // 会話を切り替えたら引用中の選択と予約パネルは閉じる。
  // 前の会話のメッセージを引用したまま別の会話へ送ると、別friendの
  // メッセージ指定で口が404を返すため、ここで必ず外す。
  useEffect(() => {
    setQuotedMessage(null)
    setCorrectingId(null)
    setShowSchedulePanel(false)
    setScheduleInput('')
  }, [selectedChatId, setScheduleInput, setShowSchedulePanel])

  const {
    operators,
    operatorsStatus,
    retryOperators,
    assigneeUnread,
    assigneeUnreadStatus,
    statusCountsNow,
    quickCountsNow,
  } = useInboxStats({
    selectedAccountId,
    statusFilter,
    debouncedNameQuery,
    assigneeFilter,
    unreadOnly,
    channel,
  })

  // 接続を確認できない経路では、集計が返っても対応件数として案内しない。
  const instagramCountsUnavailable = channel === 'instagram' && channelTabs.connection !== 'connected'

  const {
    saveDialogOpen,
    setSaveDialogOpen,
    savedViews,
    savedViewsOpen,
    setSavedViewsOpen,
    savedViewMenuId,
    setSavedViewMenuId,
    setSavedViewName,
    savedViewError,
    setSavedViewError,
    savingView,
    setSavedViewSuccess,
    savedViewNotice,
    operatorNames,
    dropSavedViewParam,
    loadSavedViews,
    currentSavedViewConditions,
    savedViewName,
    setSavingView,
    applySavedView,
  } = useInboxSavedViews({
    operators,
    setNameQuery,
    setStatusFilter,
    setAssigneeFilter,
    setQuickFilter,
    setUnreadOnly,
    params,
    router,
    selectedAccountId,
    savedViewParam,
    accountsLoading,
    setDebouncedNameQuery,
    channel,
    quickFilter,
    nameQuery,
    statusFilter,
    assigneeFilter,
    unreadOnly,
  })

  const createSavedView = async (draft?: SavedViewDraft): Promise<SavedViewSaveResult> => {
    if (savingView) return { success: false, error: '保存処理が終わるまでお待ちください' }
    // モーダルから呼ぶときは、そこで打った名前をそのまま使う。
    // 状態の更新を待つと、1回目の保存が空の名前で走る。
    const name = (draft?.name ?? savedViewName).trim()
    if (!name) {
      const message = '名前を入力してください'
      setSavedViewError(message)
      return { success: false, error: message }
    }
    setSavingView(true)
    setSavedViewError('')
    try {
      if (!selectedAccountId) {
        const message = 'LINE公式アカウントを選んでください'
        setSavedViewError(message)
        return { success: false, error: message }
      }
      const savingAccountId = selectedAccountId
      const response = await api.chats.savedViews.create(savingAccountId, {
        name,
        conditions: currentSavedViewConditions(draft),
        isFavorite: draft?.favorite ?? false,
      })
      if (!response.success) {
        const message = '保存できませんでした。時間を置いてもう一度お試しください。'
        setSavedViewError(message)
        return { success: false, error: message }
      }
      if (detailAccountRef.current !== savingAccountId) return { success: true }
      setSavedViewName('')
      await loadSavedViews()
      if (detailAccountRef.current !== savingAccountId) return { success: true }
      setSaveDialogOpen(false)
      setSavedViewsOpen(true)
      notifySaved(`保存した検索「${name}」を保存しました`)
      return { success: true }
    } catch (reason) {
      saveErrors.capture(reason)
      /*
        **失敗の種類で言い分ける。** fetchApi は !ok を ApiError として投げるため、
        409(同名の競合)・403(権限)・通信障害を区別して案内する。
        文言は運用者向けに作り、APIの内部文言は素通ししない。
      */
      const message = savedViewFailureMessage(reason)
      setSavedViewError(message)
      return { success: false, error: message }
    } finally {
      setSavingView(false)
    }
  }

  const clearInboxFilters = () => {
    setNameQuery('')
    setDebouncedNameQuery('')
    setStatusFilter('all')
    setQuickFilter('all')
    setAssigneeFilter('all')
    setUnreadOnly(false)
    // 手動で解除したため、URLの保存検索IDもクリアする。
    dropSavedViewParam()
  }
  const { wideInfoPanel, inlineInfoPanel, narrowDesktop, panesRef, showFriendInfo, setShowFriendInfo, customerPanelRef } = useInboxPanel()
  const [narrowList, setNarrowList] = useState(true)
  const previousSelection = useRef({ account: selectedAccountId, chat: selectedChatId, thread: selectedThreadId })
  const narrowFocus = useRef<'back' | 'row' | null>(null)
  const narrowBackRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const previous = previousSelection.current
    previousSelection.current = { account: selectedAccountId, chat: selectedChatId, thread: selectedThreadId }
    if (previous.account !== selectedAccountId) setNarrowList(true)
    else if (previous.chat !== selectedChatId || previous.thread !== selectedThreadId) {
      setNarrowList(!(selectedChatId || selectedThreadId))
    }
  }, [selectedAccountId, selectedChatId, selectedThreadId])
  const {
    deepLinkNotice,
    setDeepLinkNotice,
    deepLinkIdRef,
    deepLinkRequestIdRef,
    clearDeepLink,
  } = useInboxDeepLink({
    params,
    setSelectedChatId,
    setSelectedThreadId: setDeepLinkedThread,
    accountsLoading, emailConnectionLoading,
    emailInboxEnabled,
    selectedAccountId,
    router,
    channel,
    savedViewParam,
  })

  const narrowMode = narrowDesktop ? (deepLinkNotice ? 'detail' : narrowList || !(visibleChatId || visibleThreadId || instagram.visible) ? 'list' : 'detail') : undefined
  useEffect(() => {
    if (!narrowMode) narrowFocus.current = null
    if (narrowMode === 'detail' && narrowFocus.current === 'back') {
      narrowBackRef.current?.focus()
      narrowFocus.current = null
    } else if (narrowMode === 'list' && narrowFocus.current === 'row') {
      const row = panesRef.current?.querySelector<HTMLElement>('[data-inbox-v4="conversation-list"] [aria-current="true"]')
        ?? panesRef.current?.querySelector<HTMLElement>('[data-inbox-v4="conversation-list"] button')
      row?.focus()
      narrowFocus.current = null
    }
  }, [narrowMode, panesRef])

  const clearConversationParams = () => {
    const query = new URLSearchParams(params.toString())
    query.delete('friend')
    query.delete('friendId')
    query.delete('thread')
    query.delete('source')
    query.delete('igSender')
    query.delete('igAccount')
    const suffix = query.toString()
    router.replace(suffix ? `/chats?${suffix}` : '/chats')
  }
  const handleSelectChat = (chatId: string) => {
    instagram.clear()
    setNarrowList(false)
    if (narrowDesktop) { if (narrowMode === 'list') narrowFocus.current = 'back'; setShowFriendInfo(true) }
    // 手選びはURL指定を上書きする。古い案内とURL状態を残さない。
    // friend / thread を残すと、再読込で手選び前の会話へ戻ってしまうため消す。
    // 世代も進める。進めないと、走っている友だち照会が後から
    // 手で選んだ会話を上書きする。
    deepLinkRequestIdRef.current += 1
    deepLinkIdRef.current = null
    setDeepLinkNotice('')
    setSelectedChatId(chatId)
    if (selectedChatId === chatId) setReadAttempt(current => current + 1)
    // friend パラメータは消すが、一覧条件の savedView は維持する。
    clearConversationParams()
    /*
     * 開いていたメール選択をクリアする。
     * 右ペインはメール選択を優先して描画するため、LINE会話を選んだときに
     * クリアしないとメール表示が残り続ける（メール側も逆にLINE選択をクリアして対称にする）。
     */
    setSelectedThreadId(null)
    // 下書きは会話ごとの預かりで管理しているため、ここで消さず切替時の退避・復元に任せる。
  }

  // メールの行（一覧）と中央の行き先で共用する開き方。
  const handleSelectEmail = (threadId: string) => {
    instagram.clear()
    setNarrowList(false)
    if (narrowDesktop) { if (narrowMode === 'list') narrowFocus.current = 'back'; setShowFriendInfo(true) }
    // LINEの選択をクリアする。両方開いていると中央に表示対象が定まらないため。
    // URL指定の案内とURL状態も消し、再読込で古いLINE会話へ戻らないようにする。
    deepLinkRequestIdRef.current += 1
    deepLinkIdRef.current = null
    setDeepLinkNotice('')
    setSelectedChatId(null)
    setEmailSelectionScope(emailScope)
    setSelectedThreadId(threadId)
    clearConversationParams()

  }

  const [openingOldest, setOpeningOldest] = useState(false)
  const openingOldestRef = useRef(false)

  const openChatItem = (row: (typeof chats)[number]) => {
    if (row.channel === 'instagram') { instagram.select(row); return }
    if (row.channel === 'email') { selectAccountEmail(row); return }
    handleSelectChat(row.id)
  }

  const openOldestUnanswered = async () => {
    if (openingOldestRef.current) return
    openingOldestRef.current = true
    setOpeningOldest(true)
    setError('')
    const requestAccount = selectedAccountId
    try {
      const res = await withRequestTimeout(api.chats.oldestUnanswered({
        operatorId: assigneeFilter === 'all' ? undefined : assigneeFilter,
        accountId: requestAccount || undefined,
        q: debouncedNameQuery || undefined,
        unreadOnly,
        channel,
      }))
      if (detailAccountRef.current !== requestAccount) return
      if (!res.success) {
        setError('いちばん古い未返信を読み込めませんでした。時間をおいて、もう一度お試しください。')
        return
      }
      if (!res.data || Array.isArray(res.data)) {
        void loadChatsQuietly()
        window.dispatchEvent(new Event(INBOX_READ_REFRESH_EVENT))
        return
      }
      openChatItem(res.data)
    } catch {
      if (detailAccountRef.current === requestAccount) {
        setError('いちばん古い未返信を読み込めませんでした。時間をおいて、もう一度お試しください。')
      }
    } finally {
      openingOldestRef.current = false
      setOpeningOldest(false)
    }
  }

  // 未選択の中央の「いちばん古い会話を開く」（ID27）。一覧の行を押した時と同じ開き方。
  const openAttentionTarget = (target: OldestAttentionTarget) => {
    if (target.kind === 'chat') {
      const row = chats.find(row => target.key ? inboxChatKey(row) === target.key : isLineChat(row) && row.id === target.id)
      if (row) { openChatItem(row); return }
      if (target.channel && target.channel !== 'line') { setError('会話を一覧から選び直してください。'); return }
      handleSelectChat(target.id)
      return
    }
    const row = chats.find(row => row.channel === 'email' && row.threadId === target.threadId && row.connectionId === storeConnectionId)
    if (row) selectAccountEmail(row)
  }

  const {
    chatDetail,
    setChatDetail,
    detailLoading,
    setDetailLoading,
    messagesHasMore,
    setMessagesHasMore,
    loadingOlderMessages,
    loadChatDetail,
    loadOlderMessages,
    refreshChatDetailQuietly,
  } = useInboxConversation({
    sendLockRef,
    CHAT_MESSAGE_PAGE_SIZE,
    selectedChatIdRef,
    detailAccountRef,
    detailRequestIdRef,
    setError,
    deepLinkIdRef,
    setDeepLinkNotice,
    selectedChatId: visibleChatId,
    selectedAccountId,
    setChats,
    chats,
  })

  // 一覧のクリックとURL指定の両方で、会話が実際に開けてから既読を保存する。
  const readActions = useRef({ beginChatRead, setError })
  readActions.current = { beginChatRead, setError }
  const openedChatId = chatDetail?.id === visibleChatId ? visibleChatId : null
  useEffect(() => {
    if (!openedChatId) return
    const accountId = selectedAccountId
    readActions.current.setError('')
    const finish = readActions.current.beginChatRead(openedChatId)
    void withRequestTimeout(api.chats.markRead(openedChatId)).then(res => {
      if (!res.success) throw new Error('read failed')
      finish(true)
      window.dispatchEvent(new Event(INBOX_READ_REFRESH_EVENT))
    }).catch(() => {
      finish(false)
      if (detailAccountRef.current === accountId && selectedChatIdRef.current === openedChatId) {
        readActions.current.setError('既読を保存できませんでした。会話を開き直して、もう一度お試しください。')
      }
    })
  }, [openedChatId, selectedAccountId, readAttempt, detailAccountRef, selectedChatIdRef])

  /* G2：会話の要約と返信案（l1i3v）。AI を使っていない店では何も出さない。 */
  const inboxAi = useInboxAi(chatDetail?.id ?? null, selectedAccountId, chatDetail?.messages)

  const activeFriendId = (chatDetail?.id === selectedChatId ? chatDetail.friendId : null)
    ?? chats.find((chat) => chat.id === selectedChatId && (!chat.channel || chat.channel === 'line'))?.friendId
    ?? null

  const {
    chatSearch,
    chatSearchFocusSeq,
    chatSearchFilling,
    chatSearchTarget,
    openChatSearch,
  } = useInboxSearch({
    chatDetail,
    messagesHasMore,
    selectedChatIdRef,
    detailAccountRef,
    setChatDetail,
    setMessagesHasMore,
    setError,
  })

  const {
    chatPollStalled,
    setChatPollRetryKey,
  } = useInboxSubscription({
    refreshChatDetailQuietly,
    channel,
    loadChatsQuietly,
  })

  const {
    sendError,
    pendingMessages,
    handleSendMessage,
    handleSendPack,
    handleKeyDown,
  } = useInboxSend({
    tokenNames,
    selectedChatId,
    sending,
    sendLockRef,
    pendingAttachment,
    messageContent,
    pendingImage,
    selectedAccountId,
    setSending,
    chatDetail,
    quotedMessage,
    senderId,
    sendKeysRef,
    dropSentDraft,
    selectedChatIdRef,
    detailAccountRef,
    pendingImageRef,
    setPendingImage,
    setPendingImageMeta,
    setMessageContent,
    setChatDetail,
    setChats,
    statusFilterRef,
    attachDraftsRef,
    putAttachment,
    correctingId,
    setCorrectingId,
    setQuotedMessage,
    pendingPack,
    setPendingPack,
    isComposingRef,
    sendMode,
  })

  const {
    saveErrors,
    showMemoEditor,
    setShowMemoEditor,
    memoDraft,
    setMemoDraft,
    handleSaveMemo, discardAllMemos, hasUnsavedMemos,
    memoSaving,
    memoError, memoConflictNotes,
    attentionSaving,
    setAttentionSaving,
    handleStatusUpdate,
    handleAttentionUpdate,
    closeMemoEditor,
    memoPopoverRef,
  } = useInboxActions({
    chatDetail, selectedAccountId,
    selectedChatId,
    loadChatDetail,
    loadChats,
    setError,
    setChatDetail,
    setChats,
  })

  /** 担当を付け替える（設計 `TalkPane` の「担当」）。 */
  const handleOperatorUpdate = async (operatorId: string | null) => {
    if (!selectedChatId || !chatDetail) return
    try {
      await api.chats.update(selectedChatId, { operatorId, revision: chatDetail.revision })
      loadChatDetail(selectedChatId)
      loadChats()
    } catch (reason) {
      saveErrors.capture(reason)
      setError('担当の更新に失敗しました。時間をおいて、もう一度お試しください。')
    }
  }

  const { leaveTarget, confirmLeave, cancelLeave } = useUnsavedGuard({
    dirty: hasUnsavedMemos,
    busy: memoSaving,
    samePage: (destination) => destination.pathname === '/chats',
    onDiscard: () => { setShowMemoEditor(false); discardAllMemos() },
  })

  // 同じ会話IDが別アカウントにも存在していても、切替前の遅い応答を表示しない。
  // 初回表示では深いリンクを消さず、実際にアカウントが変わったときだけ外す。
  useEffect(() => {
    if (detailAccountRef.current === selectedAccountId) return
    detailAccountRef.current = selectedAccountId
    detailRequestIdRef.current += 1
    setSelectedChatId(null)
    setSelectedThreadId(null)
    setChatDetail(null)
    setEmailSelectionScope(null)
    setDetailLoading(false)
    setAttentionSaving(false)
  }, [selectedAccountId, setAttentionSaving, setChatDetail, setDetailLoading])

  const {
    messagesScrollRef,
    unseenIncoming,
    setUnseenIncoming,
  } = useInboxScroll({
    pendingMessages,
    selectedChatId,
    chatDetail,
  })

  // 顧客情報は選択中の会話と同じ友だちを対象にする。
  const currentLineChat = chatDetail?.id === selectedChatId ? chatDetail : null
  const lineContent = <FriendInfoSidebarBoundary resetKey={`${selectedAccountId ?? ''}:${activeFriendId ?? ''}`}><FriendInfoSidebar
    lastContactAt={currentLineChat?.lastMessageAt ?? null}
    friendId={activeFriendId} accountId={selectedAccountId ?? undefined}
    chatId={currentLineChat?.id ?? null} revision={currentLineChat?.revision}
    operators={operators} operatorsStatus={operatorsStatus} onRetryOperators={retryOperators} operatorId={currentLineChat?.operatorId ?? null}
    onChatChanged={() => { if (selectedChatId) void loadChatDetail(selectedChatId); void loadChats() }}
    operatorName={chatDetail?.operatorId ? operators.find(operator => operator.id === chatDetail.operatorId)?.name ?? chatDetail.operatorName ?? '担当者不明' : null}
    chatStatus={currentLineChat ? { status: currentLineChat.status, notes: currentLineChat.notes } : undefined}
  /></FriendInfoSidebarBoundary>

  return (
    <SaveErrorScope errors={saveErrors}><div className="space-y-3">
      <UnsavedLeaveDialog open={leaveTarget !== null} subject="入力した内部メモ" onConfirm={confirmLeave} onCancel={cancelLeave} />

      <InboxPage elementRef={panesRef} boardId="eovoG" composed notice={error || savedViewNotice || (channelTabs.requestedInstagram && channelTabs.connection === 'permission_required') ? <>
        {error ? <Notice tone="danger" message={error} onClose={() => setError('')} /> : null}
        {savedViewNotice ? <Notice tone="info" message={savedViewNotice} /> : null}
        <InstagramInboxPermissionNotice state={channelTabs} />
      </> : null} narrowMode={narrowMode} narrowBack={<Button ref={narrowBackRef} onClick={() => { narrowFocus.current = 'row'; if (deepLinkNotice) clearDeepLink(); setNarrowList(true) }}>‹ 一覧を表示</Button>}>
        <InboxList {...{
          unreadOnly, selectedChatId: visibleChatId, selectedThreadId: visibleThreadId, setFilterOpen, filterOpen, setSavedViewsOpen,
          setSavedViewError, savedViewsOpen, savedViews, applySavedView, operatorNames, setSavedViewMenuId,
          savedViewMenuId, selectedAccountId, loadSavedViews, setSavedViewSuccess, setSaveDialogOpen,
          savedViewError, setSlaReload, slaEnabled, overdueTotal, quickFilter, setQuickFilter,
          dropSavedViewParam, quickCountsNow, saveDialogOpen, statusFilter, assigneeFilter, operators, operatorsStatus, retryOperators,
          savingView, setSavedViewName, createSavedView, showTemplatePicker, setStatusFilter,
          setAssigneeFilter, setUnreadOnly, channel, emailInboxEnabled, router, nameQuery, setNameQuery, assigneeUnreadStatus,
          assigneeUnread, listScrollRef,
          emailError, loadEmails, chatListFailed, loadChats, emailItems: [], chats,
          handleSelectChat, handleSelectEmail, selectedInstagramKey: instagram.key, handleSelectInstagram: instagram.select, handleSelectAccountEmail: selectAccountEmail, inboxListLoading, inboxListRefreshing, hasMoreChats, hasMoreEmails, inboxListFailed, hasInboxFilters,
          clearInboxFilters, loadingMore, loadMoreChats, loadingMoreEmails, sortOrder, setSortOrder,
          channelTabs, unconfiguredChannel, channelSetupInList: !wideInfoPanel, staffRole,
        }} />

        {instagram.visible ? <ConnectedInstagramConversation key={instagram.key} chat={instagram.visible} onChanged={() => void loadChatsQuietly()} onRead={() => { if (instagram.visible) beginChatRead(inboxChatKey(instagram.visible))(true) }} onBack={instagram.clear} /> : visibleThreadId && selectedAccountId && storeConnectionId ? <StoreEmailThread
          key={JSON.stringify([selectedAccountId, storeConnectionId, visibleThreadId])}
          item={emailItems.find(item => item.threadId === visibleThreadId) ?? { accountId: selectedAccountId, connectionId: storeConnectionId, threadId: visibleThreadId }}
          onRead={() => beginChatRead(inboxChatKey({ id: '', channel: 'email', lineAccountId: selectedAccountId, connectionId: storeConnectionId, threadId: visibleThreadId }))(true)} onBack={() => setSelectedThreadId(null)}
        /> : <InboxConversation {...{
          operators, selectedChatId: visibleChatId, selectedThreadId: null, setSelectedThreadId, showFriendInfo, setShowFriendInfo,
          loadEmails, deepLinkNotice, clearDeepLink, detailLoading, chatDetail, setSelectedChatId,
          attentionSaving, handleAttentionUpdate, handleOperatorUpdate, handleStatusUpdate, chatSearch,
          openChatSearch, inboxAi, selectedAccountId, chatSearchFocusSeq, chatSearchFilling, messagesScrollRef,
          messagesHasMore, loadingOlderMessages, loadOlderMessages, chatSearchTarget, setQuotedMessage,
          textareaRef, tokenNames, staffRole, setCorrectingId, setMessageContent, unseenIncoming, setUnseenIncoming,
          dropOver, setDropOver, handlePickAttachment, chatPollStalled, setChatPollRetryKey,
          setShowTemplatePicker, showComposerOptions, setShowComposerOptions, showMemoEditor,
          setShowMemoEditor, sendMode, setSendMode, memoPopoverRef, memoDraft, setMemoDraft, memoError, memoConflictNotes,
          closeMemoEditor, handleSaveMemo, memoSaving, quotedMessage, pendingImage, setImagePreviewOpen,
          pendingImageMeta, imageInputRef, imageUploading, clearPendingImage, pendingAttachment, sending,
          scheduling, clearPendingAttachment, retryAttachment, messageContent, handleKeyDown, isComposingRef,
          messageOverLimit, messageLength, imageError, senderId, setSenderId, setShowSchedulePanel,
          showSchedulePanel, scheduledSends, handleSendMessage, scheduleInput, setScheduleInput,
          handleScheduleSend, error, scheduledSendsFailed, loadScheduledSends, handleReschedule,
          handleCancelScheduled, showTemplatePicker, setPendingPack, pendingPack, handleSendPack,
          imagePreviewOpen, sendError, pendingMessages, quickCountsNow: instagramCountsUnavailable ? null : quickCountsNow, statusCountsNow: instagramCountsUnavailable ? null : statusCountsNow, slaEnabled,
          overdueTotal: instagramCountsUnavailable ? null : overdueTotal, chats, emailItems: [], hasMoreChats, hasMoreEmails, onOpenAttentionTarget: openAttentionTarget,
          onOpenOldestUnanswered: !slaEnabled ? () => { void openOldestUnanswered() } : undefined, openingOldest,
          unconfiguredChannel, onOpenChannelSettings: (href: string) => router.push(href),
        }} />}

        <InboxCustomerPanel
          lineContent={lineContent}
          showFriendInfo={showFriendInfo && !instagram.visible && !visibleThreadId}
          selectedChatId={visibleChatId}
          selectedThreadId={visibleThreadId}
          wideInfoPanel={inlineInfoPanel}
          setShowFriendInfo={setShowFriendInfo}
          customerPanelRef={customerPanelRef}
          emailItems={emailItems}

        />
      </InboxPage>
    </div></SaveErrorScope>
  )
}

function ChatsPageHost() {
  const params = useSearchParams()
  const { selectedAccountId, loading } = useAccount()
  const storeEmail = useStoreEmailConnection(loading ? null : selectedAccountId, !['line', 'instagram'].includes(params.get('channel') ?? 'all'))
  const emailInboxEnabled = storeEmail.canReceive
  const channel = resolveInboxChannel(params.get('channel'), emailInboxEnabled)


  return (
    <div className="space-y-3">
      <ChatsPageInner channel={channel} emailInboxEnabled={emailInboxEnabled} storeConnectionId={storeEmail.connection?.connectionId ?? null} emailConnectionError={storeEmail.error} emailConnectionLoading={storeEmail.loading} retryEmailConnection={storeEmail.retry} />

    </div>
  )
}

/** 訂正の見本の文（店ごとに直せる）。 */

export default function ChatsPage() {
  // useSearchParams は Suspense の中でしか使えない（静的書き出しのため）。
  return (
    <Suspense fallback={<div className="text-ink-faint p-6 text-sm">読み込み中…</div>}>
      <ChatsPageHost />
    </Suspense>
  )
}
