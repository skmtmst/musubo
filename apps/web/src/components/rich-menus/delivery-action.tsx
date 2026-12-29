'use client'

import { useCallback, useEffect, useState } from 'react'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import TextLink from '@/components/shared/text-link'
import { lineDeliveryApi } from '@/lib/api/helpers/line-delivery'

export const DELIVERY_ACTION = { kind: 'delivery', label: 'デリバリー', description: 'LINE の中で注文を受けて、料理をお届けする' } as const
export const deliveryUrl = (liffId: string) => `https://liff.line.me/${liffId}/?page=delivery`
export const isDeliveryUrl = (uri: string) => /^https:\/\/liff\.line\.me\/[^/?]+\/\?page=delivery$/.test(uri)

type State = { connected: boolean; accepting: boolean }

/** Uber Direct につないでいるかと、LINE で注文を受けているか。 */
export function useDeliveryState(accountId: string | null) {
  const [loaded, setLoaded] = useState<{ accountId: string; state: State | null; failed: boolean } | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!accountId) return
    let active = true
    const read = async (): Promise<State> => {
      const { data } = await lineDeliveryApi.connection(accountId)
      return { connected: data.connected, accepting: data.connected && (await lineDeliveryApi.settings(accountId)).data.accepting }
    }
    void read().then((state) => { if (active) setLoaded({ accountId, state, failed: false }) })
      .catch(() => { if (active) setLoaded({ accountId, state: null, failed: true }) })
    return () => { active = false }
  }, [accountId, attempt])
  const reload = useCallback(() => setAttempt((value) => value + 1), [])
  const current = loaded && loaded.accountId === accountId ? loaded : null
  return { state: current?.state ?? null, failed: current?.failed ?? false, reload }
}

/** 「デリバリー」を選んだ時の中身。押すと何が開くかと、いま注文を受けられるかを見せる。 */
export default function DeliveryAction({ state, failed, onReload }: { state: State | null; failed: boolean; onReload: () => void }) {
  if (failed) return <Notice tone="danger" density="compact" actionLayout="stack-on-narrow" action={<Button variant="secondary" onClick={onReload}>もう一度読み込む</Button>}>デリバリーの状態を読み込めませんでした。</Notice>
  if (!state) return <p role="status" className="text-ink-secondary text-xs">デリバリーの状態を読み込んでいます。</p>
  if (!state.connected) return <Notice tone="warn" density="compact">Uber Direct とつながっていません。お客さまが押しても、注文できません。<TextLink inline href="/settings/connections">連携を開く</TextLink></Notice>
  if (!state.accepting) return <Notice tone="warn" density="compact">LINE の注文がオフです。お客さまには「ただいま受け付けていません」と出ます。<TextLink inline href="/restaurant-test/delivery?view=settings">設定を開く</TextLink></Notice>
  return <p className="text-ink-secondary text-xs">押すと、LINE の中でデリバリーのメニューが開きます。</p>
}
