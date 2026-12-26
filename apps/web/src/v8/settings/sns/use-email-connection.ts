'use client'
import { readPermissionSessionSnapshot } from '@/lib/session-snapshot'
import { useOpsStatusVisible } from '@/lib/ops-status-access'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { withRequestTimeout } from '@/lib/request-timeout'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type AccountEmailConnection, type AccountEmailLoginInput, type AccountEmailStatus } from '@/lib/api'
import { useAccount } from '@/contexts/account-context'
import { isSaveConflict } from '@/components/shared/save-conflict'
import { notifyToast } from '@/components/shared/toast'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { startVisiblePoll, type VisiblePollHandle } from '@/lib/visible-polling'
import { ACCOUNT_EMAIL_CONNECTION_STATUS } from '@/lib/status-labels'
import { emailConnectionFailureMessage, emailIssueCopy, forwardingConfirmationView, isWaitingEmailConnection, mailboxInputError } from './email-connection-model'
const RECHECK_WATCH_MS = 10 * 60 * 1000
 type Busy = 'login' | 'issue' | 'verify' | 'disconnect' | null
export function useEmailConnection(accountId: string | null, manageAllowed: boolean, lockedReason: string) {
  const impersonating = useOpsStatusVisible()
  const canManage = manageAllowed && !impersonating
  const { refreshAccounts } = useAccount()
  const [connection, setConnection] = useState<AccountEmailConnection | null>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const busyRef = useRef(false)
  const [actionError, setActionError] = useState('')
  const [issueOpen, setIssueOpen] = useState(false)
  const [mailboxDraft, setMailboxDraft] = useState('')
  const [mailboxError, setMailboxError] = useState('')
  const [disconnectOpen, setDisconnectOpen] = useState(false)
  const [pollStalled, setPollStalled] = useState(false)
  const accountRef = useRef(accountId)
  accountRef.current = accountId
  const versionRef = useRef(0)
  const stored = loadedFor === accountId ? connection : null
  const visible = canManage || !stored ? stored : { ...stored, address: null, mailbox: null, forwardingConfirmation: null }
  const statusRef = useRef<AccountEmailStatus | null>(null)
  statusRef.current = visible?.status ?? null
  const watchUntilRef = useRef(0)
  /** 解除の確かめの窓で見ている接続。窓を開いた時の接続の id だけを解除する。 */
  const disconnectTicket = useRef<{ accountId: string; connectionId: string | null } | null>(null)
  const pollRef = useRef<VisiblePollHandle | null>(null)
  const inboxReceiving = Boolean(visible?.checkedAt)
  /*
   * 入力は「メールをつなぐ」窓のお店のメールアドレスだけ。窓の閉じる操作は共通 Dialog の破棄確認が守り、
   * 窓を開いたままの戻る・再読込・アカウントの切り替えなどは、ここで離れる前に確かめる。
   */
  const mailboxDirty = issueOpen && mailboxDraft.trim() !== (visible?.mailbox ?? '')
  const leaveGuard = useUnsavedGuard({
    dirty: mailboxDirty || busy === 'issue',
    busy: busy === 'issue',
    subject: '入力したお店のメールアドレス',
    onDiscard: () => {
      setIssueOpen(false)
      setMailboxDraft('')
      setMailboxError('')
      setActionError('')
    },
  })

  /** 読み直し。静かな読み直し（定期）の失敗は、いま出ている状態を消さない。 */
  const load = useCallback(async (quiet = false): Promise<boolean> => {
    const target = accountId
    if (!target) return true
    const version = ++versionRef.current
    const stale = () => version !== versionRef.current || accountRef.current !== target
    try {
      invalidateApiReads(`/api/account-email/${encodeURIComponent(target)}/connection`)
      const res = await withRequestTimeout(api.accountEmail.connection(target))
      if (stale()) return true
      if (!res.success || !res.data?.status) throw new Error('メールの接続の状態を読み取れませんでした。')
      setConnection(res.data)
      setLoadError(null)
      setLoadedFor(target)
      return true
    } catch (error) {
      if (stale()) return true
      if (!quiet) {
        setConnection(null)
        setLoadError(error)
        setLoadedFor(target)
      }
      return false
    }
  }, [accountId])

  /* 確かめの途中（設定中・受信確認待ち）と、受信を再確認した直後だけ読み直し続ける。
     Gmail・Yahoo!メールの確認コードも、この読み直しで届いたらすぐ出る。 */
  useEffect(() => {
    busyRef.current = false
    setBusy(null)
    setActionError('')
    setIssueOpen(false)
    setDisconnectOpen(false)
    setMailboxDraft('')
    setMailboxError('')
    setPollStalled(false)
    watchUntilRef.current = 0
    disconnectTicket.current = null
    if (!accountId) return
    let first = true
    const poll = startVisiblePoll({
      immediate: true,
      shouldPoll: () => isWaitingEmailConnection(statusRef.current) || watchUntilRef.current > Date.now(),
      work: async () => {
        const loud = first
        first = false
        if (!(await load(!loud))) throw new Error('メールの接続の状態を読み取れませんでした。')
      },
      onGiveUp: () => setPollStalled(true),
      onRecovered: () => setPollStalled(false),
    })
    pollRef.current = poll
    return () => {
      if (pollRef.current === poll) pollRef.current = null
      poll.stop()
    }
  }, [accountId, canManage, load])

  /* 接続済みになった・接続済みでなくなったら、受信箱の「メール」が見えるかの旗を読み直す。 */
  const previousStatus = useRef<AccountEmailStatus | null>(null)
  const visibleStatus = visible?.status ?? null
  useEffect(() => {
    const before = previousStatus.current
    previousStatus.current = visibleStatus
    if (before === null || visibleStatus === null || before === visibleStatus) return
    if ((before === 'connected') !== (visibleStatus === 'connected') || visibleStatus === 'revoked') void refreshAccounts()
  }, [visibleStatus, refreshAccounts])

  const retry = () => {
    setPollStalled(false)
    void load().then(() => pollRef.current?.wake())
  }

  /** 操作の返事をそのまま採る。走っている読み直しの古い返事は捨てる。 */
  const apply = (target: string, next: AccountEmailConnection) => {
    versionRef.current += 1
    setConnection(next)
    setLoadError(null)
    setLoadedFor(target)
  }

  const openIssue = () => {
    if (!canManage || busy) return
    setMailboxDraft(visible?.mailbox ?? '')
    setMailboxError('')
    setActionError('')
    setIssueOpen(true)
  }

  const issue = async () => {
    const target = accountId
    if (!target || !canManage || busyRef.current || readPermissionSessionSnapshot()?.impersonation) return
    const invalid = mailboxInputError(mailboxDraft)
    if (invalid) { setMailboxError(invalid); return }
    busyRef.current = true
    setBusy('issue')
    setActionError('')
    try {
      const res = await withRequestTimeout(api.accountEmail.issue(target, mailboxDraft.trim()))
      if (accountRef.current !== target) return
      if (!res.success) throw new Error(res.error)
      apply(target, res.data)
      setIssueOpen(false)
      setMailboxDraft('')
      notifyToast('転送用アドレスを発行しました。続けて、お店のメールで転送を設定してください。', { tone: 'success' })
      pollRef.current?.wake()
    } catch (error) {
      if (accountRef.current !== target) return
      setActionError(emailConnectionFailureMessage(error, 'issue'))
      if (isSaveConflict(error)) void load(true)
    } finally {
      if (accountRef.current === target) { busyRef.current = false; setBusy(null) }
    }
  }

  const login = async (input: AccountEmailLoginInput): Promise<unknown> => {
    const target = accountId
    if (!target || !canManage || busyRef.current || readPermissionSessionSnapshot()?.impersonation) return null
    busyRef.current = true
    setBusy('login')
    setActionError('')
    try {
      const res = await withRequestTimeout(api.accountEmail.login(target, input), 60_000)
      if (accountRef.current !== target) return null
      if (!res.success) throw new Error(res.error)
      apply(target, res.data)
      return null
    } catch (error) {
      return error
    } finally {
      if (accountRef.current === target) { busyRef.current = false; setBusy(null) }
    }
  }

  const verify = async () => {
    const target = accountId
    if (!target || !canManage || busyRef.current || readPermissionSessionSnapshot()?.impersonation) return
    const wasConnected = visible?.status === 'connected'
    busyRef.current = true
    setBusy('verify')
    setActionError('')
    try {
      const res = await withRequestTimeout(api.accountEmail.verify(target))
      if (accountRef.current !== target) return
      if (!res.success) throw new Error(res.error)
      apply(target, res.data)
      watchUntilRef.current = Date.now() + RECHECK_WATCH_MS
      notifyToast(wasConnected
        ? 'お店のメールアドレスに確認メールを送りました。確認が済むまで、届いたメールはこれまでどおり受信箱に入ります。'
        : 'お店のメールアドレスに確認メールを送りました。転送されて届くと「接続済み」に変わります。', { tone: 'success' })
      pollRef.current?.wake()
    } catch (error) {
      if (accountRef.current === target) setActionError(emailConnectionFailureMessage(error, 'verify'))
    } finally {
      if (accountRef.current === target) { busyRef.current = false; setBusy(null) }
    }
  }

  const openDisconnect = () => {
    if (!accountId || !canManage || busy) return
    disconnectTicket.current = { accountId, connectionId: visible?.connectionId ?? null }
    setActionError('')
    setDisconnectOpen(true)
  }

  const closeDisconnect = () => {
    if (busy === 'disconnect') return
    disconnectTicket.current = null
    setDisconnectOpen(false)
    setActionError('')
  }

  const disconnect = async () => {
    const target = accountId
    const ticket = disconnectTicket.current
    if (!target || !canManage || busyRef.current || readPermissionSessionSnapshot()?.impersonation || !ticket || ticket.accountId !== target) return
    /* 見ている接続の id が分からないときは解除しない。読み直して、もう一度確かめてもらう。 */
    if (!ticket.connectionId) {
      setActionError('解除する接続を確かめられませんでした。読み直したので、もう一度お試しください。')
      disconnectTicket.current = null
      setDisconnectOpen(false)
      void load(true)
      return
    }
    busyRef.current = true
    setBusy('disconnect')
    setActionError('')
    try {
      const res = await withRequestTimeout(api.accountEmail.disconnect(target, ticket.connectionId))
      if (accountRef.current !== target) return
      if (!res.success) throw new Error(res.error)
      apply(target, res.data)
      disconnectTicket.current = null
      setDisconnectOpen(false)
      watchUntilRef.current = 0
      notifyToast(visible?.method === 'login' ? 'メールの連携を解除しました。' : 'メールの連携を解除しました。お店のメールの転送の設定も止めてください。', { tone: 'success' })
    } catch (error) {
      if (accountRef.current !== target) return
      /* 競合時は最新の接続を読み直して再確認を促す。 */
      if (isSaveConflict(error)) {
        disconnectTicket.current = null
        setDisconnectOpen(false)
        setActionError('メールの接続が更新されました。最新の状態を確かめて、もう一度操作してください。')
        void load(true)
        return
      }
      setActionError(emailConnectionFailureMessage(error, 'disconnect'))
    } finally {
      if (accountRef.current === target) { busyRef.current = false; setBusy(null) }
    }
  }

  const status = visible?.status ?? null
  const badge = status ? ACCOUNT_EMAIL_CONNECTION_STATUS[status] : null
  const locked = impersonating ? PERMISSION_LOCK_REASON.impersonation : canManage ? undefined : lockedReason
  const confirmation = forwardingConfirmationView(visible?.forwardingConfirmation)
  const issueCopy = emailIssueCopy(visible?.issue, { wasConnected: status === 'connected' || Boolean(visible?.checkedAt) })
  /* 窓が開いている間の失敗は窓の中、閉じているときは枠の中に出す。 */
  const cardError = actionError && !issueOpen && !disconnectOpen ? actionError : ''

  return { visible, busy, loadError, issueOpen, setIssueOpen, mailboxDraft, setMailboxDraft, mailboxError, setMailboxError, disconnectOpen, actionError, setActionError, pollStalled, inboxReceiving, mailboxDirty, leaveGuard, retry, openIssue, issue, login, verify, openDisconnect, closeDisconnect, disconnect, badge, locked, confirmation, issueCopy, cardError }
}
