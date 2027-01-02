'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import { useFeatureVisibility } from '@/lib/use-feature-visibility'
import { useFeatureAccess } from '@/lib/use-feature-access'
import Notice from '@/components/shared/notice'
import Button from '@/components/shared/button'

type LoadStatus = 'loading' | 'ready' | 'error'
type Result = { scope: string; count: number | null; error: 'network' | 'forbidden' | 'disabled' | null }

/** 別機能でも同じきっかけで動く。権限不足・未取得を0件と扱わない。 */
export default function TriggerOverlapNotice({ accountId, eventType, automationCount, automationStatus = automationCount === null ? 'loading' : 'ready', onRetryAutomations }: {
  accountId: string | null; eventType: string; automationCount: number | null
  automationStatus?: LoadStatus; onRetryAutomations?: () => void
}) {
  const canView = useFeatureAccess(eventType === 'friend_add' ? 'friendAdd' : 'autoReplies', 'view')
  const visibility = useFeatureVisibility(accountId)
  const peerEnabled = visibility.status === 'ready' && visibility.enabled(eventType === 'friend_add' ? 'friend_add_routing' : 'auto_replies')
  const [attempt, setAttempt] = useState(0)
  const scope = JSON.stringify([accountId, eventType, canView, visibility.status, peerEnabled, attempt])
  const [result, setResult] = useState<Result | null>(null)
  const relevant = eventType === 'friend_add' || eventType === 'message_received'
  useEffect(() => {
    if (!accountId || !relevant || !canView || !peerEnabled) return
    let current = true
    const load = async () => {
      if (eventType === 'friend_add') {
        const response = await api.friendAddRules.list(accountId, 'first_time', { status: 'published', limit: 1, suppressFeatureDisabledEvent: true })
        const active = response.success ? response.data.summary?.active : null
        if (typeof active !== 'number' || !Number.isInteger(active) || active < 0) throw new Error('unavailable')
        return active
      }
      const response = await api.autoReplies.list({ accountId, suppressFeatureDisabledEvent: true })
      if (!response.success || !Array.isArray(response.data)) throw new Error('unavailable')
      return response.data.filter(rule => rule.isActive).length
    }
    void load().then(count => { if (current) setResult({ scope, count, error: null }) })
      .catch((error: unknown) => {
        if (current) setResult({ scope, count: null, error: (error as { code?: string })?.code === 'FEATURE_DISABLED' ? 'disabled' : (error as { status?: number })?.status === 403 ? 'forbidden' : 'network' })
      })
    return () => { current = false }
  }, [accountId, eventType, scope, relevant, canView, peerEnabled])
  if (!accountId || !relevant) return null
  const current = result?.scope === scope ? result : null
  const peerOff = (visibility.status === 'ready' && !peerEnabled) || current?.error === 'disabled'
  const name = eventType === 'friend_add' ? '友だち追加URLの決まり' : '自動応答'
  const href = eventType === 'friend_add' ? '/inflow-links/common/rules' : '/auto-replies'
  const denied = !canView || current?.error === 'forbidden'
  const networkFailed = current?.error === 'network' || visibility.status === 'error' || automationStatus === 'error'
  const failed = denied || networkFailed
  const overlap = (current?.count ?? 0) > 0 || (automationStatus === 'ready' && (automationCount ?? 0) > 0)
  const peerLabel = peerOff ? '機能オフ（停止中）' : denied ? '閲覧権限がないため確認できません' : current?.error || visibility.status === 'error' ? '確認できません' : !current ? '確認中' : `${current.count}件`
  const automationLabel = automationStatus === 'loading' ? '確認中' : automationStatus === 'error' ? '確認できません' : `${automationCount}件`
  const retryPeer = canView && peerEnabled && current?.error === 'network'
  const retryAutomations = automationStatus === 'error' && Boolean(onRetryAutomations)
  const canOpenPeer = !denied && peerEnabled && !peerOff
  return <Notice tone={overlap || failed ? 'warn' : 'info'} heading="同じきっかけで動く、ほかの設定"
    footer={canOpenPeer || retryPeer || retryAutomations ? <>
      {canOpenPeer ? <Button href={href}>{name}を確認する</Button> : null}
      {retryPeer || retryAutomations ? <Button onClick={() => { if (retryPeer) setAttempt(value => value + 1); if (retryAutomations) onRetryAutomations?.() }}>もう一度読み込む</Button> : null}
    </> : undefined}>
    {`${name}：${peerLabel} ／ オートメーション：${automationLabel}。`}
    {denied ? '確認できない設定があります。閲覧できる担当者に確認を依頼してください。' : visibility.status === 'error' ? '機能の有効状態を確認できません。各画面で確認してください。' : networkFailed ? '件数を読み込めない設定があります。もう一度読み込むか、各画面で確認してください。' : visibility.status !== 'ready' ? '機能の有効状態を確認しています。' : (!current && !peerOff) || automationStatus === 'loading' ? '設定を確認しています。' : overlap ? 'このルールを動かすと、ほかの設定もそれぞれ動く場合があります。同じメッセージを重ねて送らないか確認してください。' : peerOff ? 'この機能からの自動送信は停止しています。' : '登録済みの個別ルールは0件です。'}
    {eventType === 'friend_add' && !peerOff ? denied ? '共通の初回案内もあわせて担当者へ確認してください。' : '共通の初回案内は件数に含めていません。友だち追加URLの決まりで内容を確認してください。' : null}
  </Notice>
}
