'use client'
import { useListSnapshot } from '@/lib/use-list-snapshot'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { api,fetchApi } from '@/lib/api';
import { inboxRoutingApi } from '@/lib/api/helpers/gap1';
import { UNANSWERED_REFRESH_EVENT } from '@/lib/events';
import { withRequestTimeout } from '@/lib/request-timeout';
import { clampSearchQuery } from '@/lib/search-query';
import type { Dispatch,SetStateAction } from 'react';
import { useCallback,useEffect,useRef,useState } from 'react';
import { Chat,EmailInboxItem,InboxSort,ListCursor,StatusFilter,toListCursor } from './inbox-model';
import { acceptsInboxChat } from './inbox-channel-scope'
import { inboxChatKey, inboxPageCursor } from './inbox-channel-identity'
import { buildSupportEmailInboxQuery } from './support-email-query';

type Options = {
  CHAT_PAGE_SIZE: number
  EMAIL_PAGE_SIZE: number
  nameQuery: string
  socialChannel?: 'all' | 'line' | 'instagram' | 'email'
  respectSla?: boolean
  emailConnectionId?: string | null
  storeEmailEnabled?: boolean
  selectedAccountId: string | null
  emailInboxEnabled: boolean
  statusFilter: StatusFilter
  assigneeFilter: string
  unreadOnly: boolean
  quickFilter: "all" | "reply" | "overdue"
  /** 並び。期限を使う店は期限が近い順で並べるので、口へは送らない。 */
  sort?: InboxSort
  setError: Dispatch<SetStateAction<string>>
}

export function useInboxLists({ CHAT_PAGE_SIZE, EMAIL_PAGE_SIZE, nameQuery, selectedAccountId, emailInboxEnabled, statusFilter, assigneeFilter, unreadOnly, quickFilter, sort = 'unread_first', socialChannel, respectSla = true, emailConnectionId, storeEmailEnabled = false, setError }: Options) {

  /*
   * メール一覧だけの失敗表示。LINE側の `error` とは分け、
   * 失敗が無言で「メール0件」に見えて未対応を見落とすのを防ぐ。成功したらクリアする。
   */
  const [emailError, setEmailError] = useState('')

  // 初回・条件変更時の取得中。追加読み込みとは分け、0件表示を先走らせない。
  const [emailLoading, setEmailLoading] = useState(true)

  const [debouncedNameQuery, setDebouncedNameQuery] = useState('')

  const statusFilterRef = useRef<StatusFilter>('all')

  const [loading, setLoading] = useState(true)

  // 送信や詳細取得の error と混ぜず、一覧0件と一覧障害を判別する。
  const [chatListFailed, setChatListFailed] = useState(false)

  const [loadingMore, setLoadingMore] = useState(false)

  const [hasMoreChats, setHasMoreChats] = useState(false)

  const listScrollRef = useRef<HTMLDivElement | null>(null)

  // ページング用カーソル。表示リストは既読更新で並び替わるため、
  // 「サーバから最後に受け取った行」を ref で保持して次ページの起点にする
  // (offset 方式だと新着で行が押し下げられた分が欠落する)。
  const nextCursorRef = useRef<ListCursor | null>(null)

  /*
   * 「さらに読み込む」で追加ページを取得済みかのフラグ。
   * 定期更新は1ページ目だけを再取得するため、追加ページ取得後にカーソルを
   * 1ページ目末尾へ戻してしまうと次の追加読み込みが同じ2ページ目を再取得し続けて先へ進めない。
   */
  const extraPagesLoadedRef = useRef(false)

  useEffect(() => {
    /*
     * サーバーへ送る検索語は上限へ切り詰める。入力欄の maxLength だけに頼ると、
     * 保存した検索の復元など欄を通らない経路で上限超過の語が送られるため。
     */
    const timer = window.setTimeout(() => setDebouncedNameQuery(clampSearchQuery(nameQuery.trim())), 250)
    return () => window.clearTimeout(timer)
  }, [nameQuery])

  /* 返事の期限（G3）。店が期限を使っているときだけ、札・期限超過の数・期限が近い順の並びを出す。読めなければ今までの形のまま。 */
  const [slaState, setSlaState] = useState<{ accountId: string; reload: number; enabled: boolean } | null>(null)
  const [overdueTotal, setOverdueTotal] = useState<number | null>(null)
  const [slaReload, setSlaReload] = useState(0)
  const slaReady = !selectedAccountId || (slaState?.accountId === selectedAccountId && slaState.reload === slaReload)
  const slaEnabled = respectSla && Boolean(selectedAccountId && slaReady && slaState?.enabled)
  const slaAffectsQuery = respectSla && (sort === 'latest' || quickFilter === 'overdue')
  const effectiveSlaQuery = slaAffectsQuery && slaEnabled
  const chatQueryReady = !slaAffectsQuery || slaReady

  useEffect(() => {
    setOverdueTotal(null)
    if (!selectedAccountId || !respectSla) return
    let live = true
    const complete = (enabled: boolean) => { if (live) setSlaState({ accountId: selectedAccountId, reload: slaReload, enabled }) }
    void withRequestTimeout(inboxRoutingApi.get(selectedAccountId)).then((res) => complete(Boolean(res.data.enabled)), () => complete(false))
    return () => { live = false }
  }, [selectedAccountId, slaReload, respectSla])

  const buildListParams = useCallback((cursor: ListCursor | null) => {
    const params: {
      channel?: 'all' | 'line' | 'instagram' | 'email'; status?: string; accountId?: string; q?: string;
      operatorId?: string; unreadOnly?: boolean; quickFilter?: 'reply' | 'overdue';
      sort?: 'latest' | 'unread_first';
      limit?: number; beforeUnread?: 0 | 1; beforeAt?: string; beforeId?: string;
    } = {}
    if (socialChannel) params.channel = socialChannel
    const latest = sort === 'latest' && !effectiveSlaQuery
    if (statusFilter !== 'all') params.status = statusFilter
    if (selectedAccountId) params.accountId = selectedAccountId
    if (debouncedNameQuery) params.q = debouncedNameQuery
    if (assigneeFilter !== 'all') params.operatorId = assigneeFilter
    if (unreadOnly) params.unreadOnly = true
    if (quickFilter !== 'all') params.quickFilter = quickFilter
    /* 返事の期限を使う店：「期限超過」は旧い「1時間以上待ち」の絞りを使わない。期限の絞り・並びは読んだ行の slaState・slaDueAt で行う。 */
    if (effectiveSlaQuery && quickFilter === 'overdue') delete params.quickFilter
    // 新しい順は既定の並びと違うときだけ送る（既定の呼び方は変えない）。続きの位置に未読は使わない。
    if (latest) params.sort = 'latest'
    else if (socialChannel) params.sort = 'unread_first'
    params.limit = CHAT_PAGE_SIZE
    if (cursor) {
      if (!latest && cursor.unread !== undefined) params.beforeUnread = cursor.unread
      params.beforeAt = cursor.at
      params.beforeId = cursor.id
    }
    return params
  }, [statusFilter, selectedAccountId, debouncedNameQuery, assigneeFilter, unreadOnly, quickFilter, effectiveSlaQuery, sort, CHAT_PAGE_SIZE, socialChannel])

  // Compare at render time too: an old request can finish before the next effect runs.
  const listFilterKey = JSON.stringify([statusFilter, selectedAccountId, emailInboxEnabled, debouncedNameQuery, assigneeFilter, unreadOnly, quickFilter, effectiveSlaQuery, sort, socialChannel, emailConnectionId, storeEmailEnabled])
  const emailFilterKey = JSON.stringify([statusFilter, emailInboxEnabled, debouncedNameQuery, assigneeFilter, unreadOnly, quickFilter])

  const { value: chats, setValue: setChats } = useListSnapshot<Chat[]>(listFilterKey, [])
  const { value: emailItems, setValue: setEmailItems } = useListSnapshot<EmailInboxItem[]>(emailFilterKey, [])

  const listFilterKeyRef = useRef(listFilterKey)

  listFilterKeyRef.current = listFilterKey

  const emailFilterKeyRef = useRef(emailFilterKey)

  emailFilterKeyRef.current = emailFilterKey

  const chatListRequestRef = useRef(0)
  const listResponseSeqRef = useRef(0)
  const appliedListSeqRef = useRef(0)
  const minQuietSeqRef = useRef(0)
  const pendingReads = useRef(new Map<string, object>())
  const readClock = useRef(0)
  const readVersions = useRef(new Map<string, number>())
  const emailReadVersions = useRef(new Map<string, number>())
  const pendingEmailReads = useRef(new Map<string, object>())
  useEffect(() => { pendingReads.current.clear(); readVersions.current.clear(); emailReadVersions.current.clear(); pendingEmailReads.current.clear() }, [selectedAccountId])
  const applyReadVersions = useCallback((rows: Chat[], startedAt: number) => rows.filter(row => !socialChannel || acceptsInboxChat(row, selectedAccountId, socialChannel, storeEmailEnabled, emailConnectionId)).map(row => (readVersions.current.get(inboxChatKey(row)) ?? 0) > startedAt ? {...row,isUnread:false,unreadCount:0} : row).filter(row => !unreadOnly || row.isUnread), [unreadOnly, socialChannel, selectedAccountId, storeEmailEnabled, emailConnectionId])

  const emailListRequestRef = useRef(0)
  const nextEmailOffset = useRef(0)

  const emailMoreLockRef = useRef(false)

  // 描画中の条件と、各一覧が最後まで取得できた条件を結び付ける。
  // useEffect が loading を立てる前の1描画でも、旧条件の0件を新条件の0件と誤認しない。
  const [chatListCompletedKey, setChatListCompletedKey] = useState<string | null>(null)

  /* 上の「期限超過 N」。一覧と同じ口（期限超過の絞り込み）の総数を使う。行数とは別に数えさせる。 */
  useEffect(() => {
    if (!slaEnabled || !selectedAccountId || chatListCompletedKey !== listFilterKey) { setOverdueTotal(null); return }
    let live = true
    void inboxRoutingApi.listByDeadline(selectedAccountId, { overdue: true, limit: 1 }).then((res) => { if (live) setOverdueTotal(res.total) }, () => { if (live) setOverdueTotal(null) })
    return () => { live = false }
  }, [slaEnabled, selectedAccountId, chatListCompletedKey, listFilterKey])

  const [emailListCompletedKey, setEmailListCompletedKey] = useState<string | null>(null)

  // メール一覧の1ページ件数。上限200切りっぱなしだった offset なし取得を、
  // LINE側と同じく「さらに読み込む」で遡れるようにする。

  const [loadingMoreEmails, setLoadingMoreEmails] = useState(false)

  const [hasMoreEmails, setHasMoreEmails] = useState(false)

  /** メールの問い合わせを取る。LINEと同じ一覧に混ぜるため。 */
  const loadEmails = useCallback(async (offset = 0, append = false) => {
    if (!emailInboxEnabled) {
      emailListRequestRef.current += 1
      setEmailItems([])
      setEmailError('')
      setHasMoreEmails(false)
      setLoadingMoreEmails(false)
      setEmailLoading(false)
      setEmailListCompletedKey(emailFilterKey)
      return
    }
    if (append) offset = nextEmailOffset.current
    const startedAt = readClock.current
    const requestId = append ? emailListRequestRef.current : ++emailListRequestRef.current
    if (append) {
      if (emailMoreLockRef.current) return
      emailMoreLockRef.current = true
      setLoadingMoreEmails(true)
    } else {
      setHasMoreEmails(false)
      emailMoreLockRef.current = false
      setLoadingMoreEmails(false)
      setEmailLoading(true)
      setEmailError('')
    }
    try {
      // 応答なしの要求は時間切れの失敗にし、読み込み中を残さない。
      const res = await withRequestTimeout(fetchApi<{
        success: boolean
        data: { items: EmailInboxItem[]; summary?: { total: number } }
      }>(
        `/api/support/inbox?${buildSupportEmailInboxQuery({
          status: statusFilter,
          query: debouncedNameQuery,
          limit: EMAIL_PAGE_SIZE,
          offset,
          assignee: assigneeFilter,
          unreadOnly,
          quickFilter: quickFilter === 'all' ? undefined : quickFilter,
        })}`,
      ))
      if (emailFilterKeyRef.current !== emailFilterKey || emailListRequestRef.current !== requestId) return
      if (res.success && res.data && Array.isArray(res.data.items)) {
        setEmailError('')
        nextEmailOffset.current = offset + res.data.items.length
        const rows = res.data.items.map(row => (emailReadVersions.current.get(row.threadId) ?? 0) > startedAt ? { ...row, isUnread: false } : row).filter(row => !unreadOnly || row.isUnread)
        if (append) {
          setEmailItems((prev) => {
            const seen = new Set(prev.map((e) => e.id))
            return [...prev, ...rows.filter((r) => !seen.has(r.id))]
          })
          setHasMoreEmails(nextEmailOffset.current < (res.data.summary?.total ?? nextEmailOffset.current))
        } else {
          setEmailItems(rows)
          setHasMoreEmails(res.data.items.length >= EMAIL_PAGE_SIZE
            && res.data.items.length < (res.data.summary?.total ?? res.data.items.length + 1))
        }
      } else {
        // 口が success:false を返したときも、0件と区別できるよう失敗を出す。
        setEmailError('メールの読み込みに失敗しました。時間をおいて、もう一度お試しください。')
      }
    } catch {
      if (emailFilterKeyRef.current !== emailFilterKey || emailListRequestRef.current !== requestId) return
      // メールが出ないだけ。LINEのトークは使えるが、0件と区別できるよう失敗を出す。
      setEmailError('メールの読み込みに失敗しました。時間をおいて、もう一度お試しください。')
    } finally {
      if (append && emailFilterKeyRef.current === emailFilterKey && emailListRequestRef.current === requestId) {
        emailMoreLockRef.current = false
        setLoadingMoreEmails(false)
      }
      if (!append && emailFilterKeyRef.current === emailFilterKey && emailListRequestRef.current === requestId) {
        setEmailListCompletedKey(emailFilterKey)
        setEmailLoading(false)
      }
    }
  }, [statusFilter, debouncedNameQuery, assigneeFilter, unreadOnly, quickFilter, emailFilterKey, EMAIL_PAGE_SIZE, emailInboxEnabled, setEmailItems])

  useEffect(() => {
    void loadEmails()
  }, [loadEmails])

  const loadChats = useCallback(async () => {
    if (!chatQueryReady) return
    if (socialChannel === 'email' && !storeEmailEnabled) {
      nextCursorRef.current = null
      extraPagesLoadedRef.current = false
      setHasMoreChats(false)
      setLoadingMore(false)
      setChatListFailed(false)
      setChats([])
      setChatListCompletedKey(listFilterKey)
      setLoading(false)
      return
    }
    const requestId = ++chatListRequestRef.current
    const responseSeq = ++listResponseSeqRef.current
    minQuietSeqRef.current = responseSeq
    appliedListSeqRef.current = 0
    const startedAt = readClock.current
    nextCursorRef.current = null
    extraPagesLoadedRef.current = false
    setHasMoreChats(false)
    setLoadingMore(false)
    setLoading(true)
    setChatListFailed(false)
    setError('')
    try {
      // 応答なしの要求は時間切れの失敗にし、読み込み中を残さない。
      const chatRes = await withRequestTimeout(api.chats.list(buildListParams(null)))
      if (listFilterKeyRef.current !== listFilterKey || chatListRequestRef.current !== requestId) return
      if (responseSeq < appliedListSeqRef.current) return
      if (chatRes.success && Array.isArray(chatRes.data)) {
        appliedListSeqRef.current = responseSeq
        setChatListFailed(false)
        const serverRows = chatRes.data
        const rows = applyReadVersions(serverRows, startedAt)
        setChats(rows)
        const last = serverRows[serverRows.length - 1]
        const cursor = inboxPageCursor(chatRes, buildListParams(null).sort !== 'latest')
        nextCursorRef.current = cursor === undefined ? toListCursor(last) : cursor
        // ページ丁度いっぱい返ってきた = 続きがある可能性が高い（表示マスク前の件数・末尾で判定）
        setHasMoreChats(cursor === undefined ? serverRows.length === CHAT_PAGE_SIZE : cursor !== null)
      } else {
        // 一覧の失敗は一覧の中の失敗行(再読み込みボタンつき)が伝える。
        // 上部の汎用 error は送信・詳細など別の操作の失敗に使う。
        setChatListFailed(true)
      }
    } catch {
      if (listFilterKeyRef.current !== listFilterKey || chatListRequestRef.current !== requestId) return
      if (responseSeq < appliedListSeqRef.current) return
      setChatListFailed(true)
    } finally {
      if (listFilterKeyRef.current === listFilterKey && chatListRequestRef.current === requestId) {
        setChatListCompletedKey(listFilterKey)
        setLoading(false)
      }
    }
  }, [chatQueryReady, socialChannel, storeEmailEnabled, buildListParams, listFilterKey, setError, CHAT_PAGE_SIZE, setChats, applyReadVersions])

  // 「さらに読み込む」— サーバ由来カーソルの続きを取得して末尾に追加する。
  // 既読更新との競合に備えて既存 id は除外し、重複表示を防ぐ。
  const loadMoreChats = useCallback(async () => {
    if (loadingMore) return
    const cursor = nextCursorRef.current
    if (!cursor) {
      setHasMoreChats(false)
      return
    }
    setLoadingMore(true)
    const requestId = chatListRequestRef.current
    const startedAt = readClock.current
    try {
      // 応答なしの要求は時間切れの失敗にし、読み込み中を残さない。
      const chatRes = await withRequestTimeout(api.chats.list(buildListParams(cursor)))
      if (listFilterKeyRef.current !== listFilterKey || chatListRequestRef.current !== requestId) return
      if (chatRes.success && Array.isArray(chatRes.data)) {
        const serverRows = chatRes.data
        const rows = applyReadVersions(serverRows, startedAt)
        setChats((prev) => {
          const seen = new Set(prev.map(inboxChatKey))
          return [...prev, ...rows.filter((r) => !seen.has(inboxChatKey(r)))]
        })
        const last = serverRows[serverRows.length - 1]
        const cursor = inboxPageCursor(chatRes, buildListParams(null).sort !== 'latest')
        nextCursorRef.current = cursor === undefined ? toListCursor(last) : cursor
        extraPagesLoadedRef.current = true
        setHasMoreChats(cursor === undefined ? serverRows.length === CHAT_PAGE_SIZE : cursor !== null)
      } else {
        setError('チャットの追加読み込みに失敗しました。時間をおいて、もう一度お試しください。')
      }
    } catch {
      if (listFilterKeyRef.current !== listFilterKey || chatListRequestRef.current !== requestId) return
      setError('チャットの追加読み込みに失敗しました。時間をおいて、もう一度お試しください。')
    } finally {
      if (listFilterKeyRef.current === listFilterKey && chatListRequestRef.current === requestId) setLoadingMore(false)
    }
  }, [loadingMore, buildListParams, listFilterKey, setError, CHAT_PAGE_SIZE, setChats, applyReadVersions])

  // Keep refs in sync so setChats updater can read the latest filter without stale closure
  useEffect(() => { statusFilterRef.current = statusFilter }, [statusFilter])

  // 一覧も静かに取り直す。全画面の読み込み(loadChats)は一覧を空にして
  // 操作を止めるので、定期更新では既存の並びを崩さずに差し替える。
  const listPollRequestRef = useRef(0)

  const loadChatsQuietly = useCallback(async (): Promise<boolean> => {
    if (!chatQueryReady || (socialChannel === 'email' && !storeEmailEnabled)) return true
    const requestId = ++listPollRequestRef.current
    const responseSeq = ++listResponseSeqRef.current
    const startedAt = readClock.current
    try {
      const res = await api.chats.list(buildListParams(null))
      if (listPollRequestRef.current !== requestId) return true
      if (listFilterKeyRef.current !== listFilterKey) return true
      if (responseSeq < minQuietSeqRef.current || responseSeq < appliedListSeqRef.current) return true
      if (!res.success || !Array.isArray(res.data)) return false
      appliedListSeqRef.current = responseSeq
      const serverRows = res.data
      const rows = applyReadVersions(serverRows, startedAt)
      setChats((prev) => {
        const freshIds = new Set(serverRows.map(inboxChatKey))
        const merged = rows.slice()
        // 「さらに読み込む」で足した分は一覧の下に残す。
        for (const chat of extraPagesLoadedRef.current ? prev : []) if (!freshIds.has(inboxChatKey(chat)) && (!unreadOnly || chat.isUnread)) merged.push(chat)
        return merged
      })
      // 足したページがある間は、続きの起点（カーソル）と「続きがあるか」を守る。
      if (!extraPagesLoadedRef.current) {
        const last = serverRows[serverRows.length - 1]
        const cursor = inboxPageCursor(res, buildListParams(null).sort !== 'latest')
        nextCursorRef.current = cursor === undefined ? toListCursor(last) : cursor
        setHasMoreChats(cursor === undefined ? serverRows.length === CHAT_PAGE_SIZE : cursor !== null)
      }
      setChatListFailed(false)
      return true
    } catch {
      return false
    }
  }, [chatQueryReady, socialChannel, storeEmailEnabled, buildListParams, listFilterKey, CHAT_PAGE_SIZE, setChats, applyReadVersions, unreadOnly])

  useEffect(() => {
    loadChats()
  }, [loadChats])

  useEffect(() => {
    const refresh = () => {
      void loadChats()
      void loadEmails()
    }
    window.addEventListener(UNANSWERED_REFRESH_EVENT, refresh)
    return () => window.removeEventListener(UNANSWERED_REFRESH_EVENT, refresh)
  }, [loadChats, loadEmails])
  const latestLoadChatsQuietly = useRef(loadChatsQuietly)
  latestLoadChatsQuietly.current = loadChatsQuietly
  const beginChatRead = (id: string) => {
    const token = {}; pendingReads.current.set(id,token)
    listPollRequestRef.current++
    return (success = true) => {
      if (pendingReads.current.get(id) !== token) return
      pendingReads.current.delete(id)
      if (success) {
        readVersions.current.set(id, ++readClock.current)
        invalidateApiReads('/api/chats')
        setChats(previous => unreadOnly ? previous.filter(row => inboxChatKey(row) !== id) : previous.map(row => inboxChatKey(row) === id ? {...row,isUnread:false,unreadCount:0} : row))
        void latestLoadChatsQuietly.current()
      }
      else void latestLoadChatsQuietly.current()
    }
  }
  const beginEmailRead = (threadId: string) => {
    const token = {}; pendingEmailReads.current.set(threadId, token)
    return (success: boolean) => {
      if (pendingEmailReads.current.get(threadId) !== token) return
      pendingEmailReads.current.delete(threadId)
      if (!success) return
      emailReadVersions.current.set(threadId, ++readClock.current)
      setEmailItems(previous => unreadOnly ? previous.filter(row => row.threadId !== threadId) : previous.map(row => row.threadId === threadId ? { ...row, isUnread: false } : row))
    }
  }
  return { beginChatRead, beginEmailRead, chats, setChats, emailItems, setEmailItems, emailError, emailLoading, debouncedNameQuery, setDebouncedNameQuery, statusFilterRef, loading, chatListFailed, loadingMore, hasMoreChats, listScrollRef, slaEnabled, overdueTotal, setSlaReload, listFilterKey, emailFilterKey, chatListCompletedKey, emailListCompletedKey, loadingMoreEmails, hasMoreEmails, loadEmails, loadChats, loadMoreChats, loadChatsQuietly }
}
