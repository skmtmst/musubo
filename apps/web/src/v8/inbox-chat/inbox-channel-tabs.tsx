'use client'

import { useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Tabs } from '@/components/shared/tabs'
import Notice, { NoticeStack } from '@/components/shared/notice'
import Button from '@/components/shared/button'
import { useAccount } from '@/contexts/account-context'
import { api } from '@/lib/api'
import { canManageRole, useStaffRole } from '@/lib/staff-role'

export type InboxTabChannel = 'all' | 'line' | 'instagram' | 'email'
export type UnconfiguredInboxChannel = 'instagram' | 'email' | null
type Connection = 'idle' | 'loading' | 'connected' | 'permission_required' | 'disconnected' | 'error'

export function useInboxChannelTabs() {
  const params = useSearchParams()
  const router = useRouter()
  const role = useStaffRole()
  const { selectedAccountId, selectedAccount, loading, error, refreshAccounts } = useAccount()
  const requested = params.get('channel')
  const requestedInstagram = requested === 'instagram'
  const requestedEmail = requested === 'email'
  const [connection, setConnection] = useState<Connection>('idle')
  const [attempt, setAttempt] = useState(0)
  const [pending, setPending] = useState<'instagram' | null>(null)
  const [message, setMessage] = useState('')

  useEffect(() => { setConnection('idle'); setPending(null); setMessage('') }, [selectedAccountId])
  useEffect(() => { setMessage('') }, [requested])

  useEffect(() => {
    if (pending !== 'instagram' && !requestedInstagram) return
    if (!selectedAccountId) return
    let active = true
    setConnection('loading')
    void api.instagram.inboxStatus(selectedAccountId).then(result => {
      if (!active) return
      const state = result.success ? result.data?.state : undefined
      setConnection(state === 'ready' ? 'connected' : state === 'permission_required' || state === 'disconnected' ? state : 'error')
    }).catch(() => { if (active) setConnection('error') })
    return () => { active = false }
  }, [selectedAccountId, pending === 'instagram' || requestedInstagram, attempt])

  const select = (channel: InboxTabChannel) => {
    const query = new URLSearchParams(params.toString())
    if (channel === 'all') query.delete('channel'); else query.set('channel', channel)
    const queryString = query.toString()
    setPending(null); setMessage('')
    router.push(`${window.location.pathname}${queryString ? `?${queryString}` : ''}`)
  }

  useEffect(() => {
    if (pending !== 'instagram' && !requestedInstagram) return
    if ((connection === 'connected' || connection === 'permission_required') && pending === 'instagram') {
      select('instagram')
    }
    if (connection === 'disconnected' && pending === 'instagram') {
      select('instagram')
    }
  // 最新の接続状態に対して保留中のタブ選択を反映する。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, requestedInstagram, connection])

  const emailError = requestedEmail && !loading && Boolean(selectedAccountId)
    && (Boolean(error) || !selectedAccount || selectedAccount.emailInboxEnabled === undefined && selectedAccount.accountEmailInboxEnabled === undefined)
  const emailDisconnected = requestedEmail && !loading && Boolean(selectedAccountId)
    && !error && Boolean(selectedAccount) && !selectedAccount?.emailInboxEnabled && !selectedAccount?.accountEmailInboxEnabled

  useEffect(() => {
    if (emailError) setMessage('メールの接続状態を読み込めませんでした。')
  }, [emailError])

  const unconfiguredChannel: UnconfiguredInboxChannel =
    requestedInstagram && connection === 'disconnected'
      ? 'instagram'
      : emailDisconnected
        ? 'email'
        : null

  const current: InboxTabChannel =
    requested === 'line'
      ? 'line'
      : requestedEmail
        ? 'email'
        : requestedInstagram
          ? 'instagram'
          : 'all'

  const choose = (channel: InboxTabChannel) => {
    setMessage('')
    if (channel === 'instagram') {
      if (loading || !selectedAccountId) { setMessage(loading ? '接続状態を確認しています。' : 'LINE アカウントを選んでください。'); return }
      if (connection === 'connected' || connection === 'permission_required') select('instagram')
      else if (connection === 'disconnected') select('instagram')
      else { setPending('instagram'); if (connection === 'error') setAttempt(value => value + 1) }
      return
    }
    if (channel === 'email') {
      if (error) { setMessage('メールの接続状態を読み込めませんでした。'); return }
      if (loading || !selectedAccountId) { setMessage('接続状態を確認しています。'); return }
      if (!selectedAccount || selectedAccount.emailInboxEnabled === undefined && selectedAccount.accountEmailInboxEnabled === undefined) { setMessage('メールの接続状態を読み込めませんでした。'); return }
      select('email')
      return
    }
    select(channel)
  }

  return {
    current,
    canManage: canManageRole(role),
    openSettings: () => router.push('/settings/sns'),
    unconfiguredChannel,
    choose,
    pending,
    requestedInstagram,
    connection,
    retryInstagram: () => setAttempt(value => value + 1),
    message,
    error,
    refreshAccounts,
  }
}

export type InboxChannelTabsState = ReturnType<typeof useInboxChannelTabs>

function InboxChannelTabsView({ state }: { state: InboxChannelTabsState }) {
  const notices = [
    (state.pending === 'instagram' || state.requestedInstagram) && state.connection === 'loading'
      ? <Notice key="ig-loading" tone="info" message="Instagram の接続状態を確認しています。" /> : null,
    (state.pending === 'instagram' || state.requestedInstagram) && state.connection === 'error'
      ? <Notice key="ig-error" tone="warn" message="Instagram の接続状態を読み込めませんでした。" action={<Button variant="text" size="inline" onClick={state.retryInstagram}>読み直す</Button>} /> : null,
    state.requestedInstagram && state.connection === 'permission_required'
      ? <Notice key="ig-perm" tone="warn" message={state.canManage ? "Instagram の DM 権限がありません。設定で Instagram をつなぎ直してください。" : "Instagram の DM 権限がありません。管理者につなぎ直しを依頼してください。"} action={state.canManage ? <Button variant="text" size="inline" onClick={state.openSettings}>設定へ</Button> : undefined} /> : null,
    state.message
      ? <Notice key="channel-message" tone="info" message={state.message} action={(state.error || state.message === 'メールの接続状態を読み込めませんでした。') ? <Button variant="text" size="inline" onClick={() => void state.refreshAccounts()}>読み直す</Button> : undefined} /> : null,
  ].filter(Boolean)

  return <>
    <Tabs label="受信経路" size="compact" items={([
      ['all', 'すべて'], ['line', 'LINE'], ['instagram', 'Instagram'], ['email', 'メール'],
    ] as const).map(([id, label]) => ({ label, current: state.current === id, onClick: () => state.choose(id) }))} />
    {notices.length > 0 ? <NoticeStack>{notices}</NoticeStack> : null}
  </>
}

function StandaloneInboxChannelTabs() {
  const state = useInboxChannelTabs()
  return <InboxChannelTabsView state={state} />
}

export function InboxChannelTabs({ state }: { state?: InboxChannelTabsState } = {}) {
  return state ? <InboxChannelTabsView state={state} /> : <StandaloneInboxChannelTabs />
}
