'use client'

import { useCallback, useEffect, useState } from 'react'
import Button from '@/components/shared/button'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import TextLink from '@/components/shared/text-link'
import { shoppingApi, type ShoppingConnection } from '@/lib/api/helpers/shopping'

export const SHOPPING_ACTION = { kind: 'shopping', label: 'ショッピング', description: 'Shopify の商品を LINE の中で見せて売る' } as const
export const shoppingUrl = (liffId: string) => `https://liff.line.me/${liffId}/?page=shopping`
export const isShoppingUrl = (uri: string) => /^https:\/\/liff\.line\.me\/[^/?]+\/\?page=shopping$/.test(uri)

export function useShoppingConnection(accountId: string | null) {
  const [loaded, setLoaded] = useState<{ accountId: string; data: ShoppingConnection | null; failed: boolean } | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!accountId) return
    let active = true
    void shoppingApi.connection(accountId).then(({ data }) => { if (active) setLoaded({ accountId, data, failed: false }) })
      .catch(() => { if (active) setLoaded({ accountId, data: null, failed: true }) })
    return () => { active = false }
  }, [accountId, attempt])
  const reload = useCallback(() => setAttempt((value) => value + 1), [])
  const current = loaded && loaded.accountId === accountId ? loaded : null
  return { connection: current?.data ?? null, failed: current?.failed ?? false, reload }
}

/** 「ショッピング」を選んだ時の中身。つないでいるお店と、公開しているかを見せる。 */
export default function ShoppingAction({ connection, failed, onReload }: { connection: ShoppingConnection | null; failed: boolean; onReload: () => void }) {
  if (failed) return <Notice tone="danger" density="compact" actionLayout="stack-on-narrow" action={<Button variant="secondary" onClick={onReload}>もう一度読み込む</Button>}>Shopify の状態を読み込めませんでした。</Notice>
  if (!connection) return <p role="status" className="text-ink-secondary text-xs">Shopify の状態を読み込んでいます。</p>
  const link = <TextLink inline href="/settings/connections">連携を開く</TextLink>
  if (!connection.connected) return <Notice tone="warn" density="compact">Shopify とつながっていません。お客さまが押すと「ただいま準備中です」と出ます。{link}</Notice>
  return (
    <div className="border-hairline min-w-0 space-y-3 border-t pt-3">
      <Field label="つないでいるお店" optional={false}><p className="text-ink text-sm font-semibold">{connection.shopName}</p></Field>
      {connection.published ? <p className="text-ink-secondary text-xs">押すと、LINE の中で商品の一覧が開きます。</p>
        : <Notice tone="warn" density="compact">ショッピングをまだ公開していません。{link}</Notice>}
    </div>
  )
}
