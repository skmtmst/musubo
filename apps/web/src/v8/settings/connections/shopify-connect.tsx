'use client'

import { useState } from 'react'
import Button from '@/components/shared/button'
import { describeApiFailure } from '@/components/shared/api-error-message'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Dialog from '@/components/shared/dialog'
import { Field } from '@/components/shared/form-controls'
import { ApiError } from '@/lib/api'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import EntitySelect from '@/components/shared/entity-select'
import { ToggleField } from '@/components/shared/toggle'
import { Steps } from '@/components/templates'
import { shoppingApi, type ShoppingConnection } from '@/lib/api/helpers/shopping'
import styles from './connect-dialog.module.css'

const STEPS = ['［Shopify を開く］を押して、musubo のアプリを入れる', 'アプリの画面で［musubo と連携する］を押す', '利用料を承認して、商品を公開する']

const RETURNED: Record<string, string> = {
  denied: 'アプリが入りませんでした。もう一度［Shopify を開く］を押してください。',
  in_use: 'このお店は、ほかのアカウントと連携しています。先に、そちらを解除してください。',
  other_shop: 'このアカウントは、別のお店と連携しています。先に、そちらを解除してください。',
  currency: '日本円で販売しているお店だけ、連携できます。',
  failed: '連携できませんでした。もう一度［Shopify を開く］を押してください。',
}

/** アカウントを替えた時など、状態を読み終わるまで窓を消さずに待つ。 */
export function ShopifyWaiting({ failed, onRetry, onClose }: { failed: boolean; onRetry: () => void; onClose: () => void }) {
  return (
    <Dialog open title="Shopify と連携する" description="Shopify の商品を、LINE の中で売ります。" designWidth={600} footerAlign="center" cancelLabel="閉じる" confirmLabel="連携する" confirmDisabled onConfirm={() => undefined} onCancel={onClose}>
      {failed ? <ListState kind="error" title="読み込めませんでした" description="時間をおいて、もう一度お試しください。" onRetry={onRetry} /> : <ListState kind="loading" title="読み込んでいます" />}
    </Dialog>
  )
}

/** お店の Shopify をログインでつなぎ、LINE の中のショッピングで見せる商品を決める。 */
export default function ShopifyConnect({ accountId, accounts, onAccount, link, canManage, lockedReason, connection, returned, onChanged, onClose }: {
  accountId: string
  accounts: Array<{ id: string; name: string }>
  onAccount: (id: string) => void
  /** Shopify の中の musubo の画面から来た時の、お店の証明。 */
  link?: string | null
  canManage: boolean
  lockedReason?: string
  connection: ShoppingConnection
  /** Shopify から戻った時の結果。 */
  returned?: string | null
  onChanged: () => void
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(() => connection.connected && !connection.unreadable ? '' : RETURNED[returned ?? ''] ?? '')
  const [stopping, setStopping] = useState(false)
  const [published, setPublished] = useState(connection.published)
  const [collectionId, setCollectionId] = useState(connection.collectionId ?? '')

  const shop = link?.split('~')[0]
  /** 選んだアカウントが、もう別のお店と連携している。 */
  const taken = Boolean(shop) && connection.connected && !connection.unreadable && connection.adminUrl !== `https://${shop}/admin`
  const settled = connection.connected && !connection.unreadable && !taken
  const canPublish = connection.billingApproved && connection.legalNotice

  const run = async (label: string, work: () => Promise<void>) => {
    if (!canManage) return
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 410 ? '時間が切れました。Shopify の画面から、もう一度［musubo と連携する］を押してください。' : describeApiFailure(cause, label))
      setBusy(false)
    }
  }
  const finish = () => { onChanged(); onClose() }
  const start = () => run('Shopify を開く操作', async () => window.location.assign((await shoppingApi.install(accountId, link ?? undefined)).data.installUrl))
  const save = () => run('保存', async () => { await shoppingApi.save(accountId, { published, collectionId: collectionId || null }); finish() })
  const stop = () => run('解除', async () => { await shoppingApi.disconnect(accountId); finish() })

  if (stopping) {
    return (
      <ConfirmDialog
        open
        title="Shopify の連携を解除しますか？"
        description="LINE のショッピングが見られなくなります。商品と、これまでの注文は Shopify に残ります。お客さまが保存したお届け先は消えます。"
        confirmLabel="連携を解除する" confirmLockedReason={!canManage ? lockedReason : undefined}
        destructive
        busy={busy}
        error={error || undefined}
        onConfirm={() => void stop()}
        onCancel={() => { if (!busy) setStopping(false) }}
      />
    )
  }
  return (
    <Dialog
      open
      title={settled ? 'Shopify' : 'Shopify と連携する'}
      description="Shopify の商品を、LINE の中で売ります。"
      designWidth={600}
      footerAlign="center"
      cancelLabel="閉じる"
      busy={busy}
      error={error || undefined}
      confirmLabel={settled ? '保存する' : shop ? '連携する' : 'Shopify を開く'}
      confirmLockedReason={canManage ? undefined : lockedReason}
      confirmDisabled={!connection.ready || taken}
      confirmDisabledReason={taken ? undefined : 'いまは連携できません。時間をおいて、もう一度開いてください。'}
      onConfirm={() => void (settled ? save() : start())}
      onCancel={onClose}
    >
      {!canManage ? <ReadOnlyNotice need="manager" /> : null}
      {settled ? (
        <div className={styles.body}>
          <Notice tone="success">{connection.shopName} と連携しています。</Notice>
          {!connection.billingApproved ? <Notice tone="warn" action={connection.billingUrl ? <Button size="compact" href={connection.billingUrl}>Shopify で承認する</Button> : undefined}>利用料を承認すると、公開できます。</Notice>
            : !connection.legalNotice ? <Notice tone="warn" action={connection.adminUrl ? <Button size="compact" href={`${connection.adminUrl}/settings/legal`} external>Shopify で登録する</Button> : undefined}>特定商取引法に基づく表示を登録すると、公開できます。</Notice> : null}
          <ToggleField checked={published} disabled={!canManage || !canPublish} disabledReason={!canManage ? lockedReason : undefined} description="オフの間は、お客さまが開いても商品は出ません" onChange={setPublished}>LINE のショッピングを公開する</ToggleField>
          <Field label="見せる商品" optional={false}>
            <EntitySelect
              aria-label="見せる商品"
              disabled={!canManage}
              disabledReason={!canManage ? lockedReason : undefined}
              noun="商品のまとまり"
              value={collectionId}
              onChange={setCollectionId}
              options={[{ value: '', label: 'すべての商品' }, ...connection.collections.map((item) => ({ value: item.id, label: `${item.name}（${item.productCount}点）` }))]}
            />
          </Field>
          <div className={styles.actions}>
            <Button href="/rich-menus">リッチメニューに置く</Button>
            {connection.adminUrl ? <Button href={connection.adminUrl} external>Shopify の管理画面を開く</Button> : null}
            <Button variant="danger-outline" lockedReason={!canManage ? lockedReason : undefined} onClick={() => { if (canManage) setStopping(true) }}>連携を解除する</Button>
          </div>
        </div>
      ) : (
        <div className={styles.body}>
          {connection.unreadable ? <Notice tone="warn" action={<Button size="compact" variant="danger-outline" lockedReason={!canManage ? lockedReason : undefined} onClick={() => { if (canManage) setStopping(true) }}>連携を解除する</Button>}>{connection.shopName} の情報を読めませんでした。もう一度連携してください。</Notice> : null}
          {shop ? <>
            <dl className={styles.pair}><div><dt>Shopify のお店</dt><dd>{shop}</dd></div></dl>
            <Field label="LINE 公式アカウント" optional={false}>
              <EntitySelect aria-label="LINE 公式アカウント" noun="アカウント" value={accountId} onChange={onAccount} disabled={busy} options={accounts.map((item) => ({ value: item.id, label: item.name }))} />
            </Field>
            {taken ? <Notice tone="warn">このアカウントは、別のお店（{connection.shopName}）と連携しています。別のアカウントを選んでください。</Notice>
              : <p className={styles.text}>{canManage ? 'このあと、Shopify で利用料を確かめて承認します。' : '連携できるのは、オーナーと管理者だけです。'}</p>}
          </> : <>
            <Steps label="Shopify と連携する手順" layout="guidance" steps={STEPS.map((label) => ({ label, state: 'todo' }))} />
            <p className={styles.text}>利用料がかかるのは、売れた分だけです。率と上限は、承認の前に出ます。</p>
          </>}
        </div>
      )}
    </Dialog>
  )
}
