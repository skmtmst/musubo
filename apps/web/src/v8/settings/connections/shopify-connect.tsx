'use client'

import { useState } from 'react'
import Button from '@/components/shared/button'
import { describeApiFailure } from '@/components/shared/api-error-message'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Dialog from '@/components/shared/dialog'
import { Field } from '@/components/shared/form-controls'
import { ApiError } from '@/lib/api'
import Notice from '@/components/shared/notice'
import EntitySelect from '@/components/shared/entity-select'
import { ToggleField } from '@/components/shared/toggle'
import { Steps } from '@/components/templates'
import { shoppingApi, type ShoppingConnection } from '@/lib/api/helpers/shopping'
import styles from './connect-dialog.module.css'

const STEPS = ['［Shopify を開く］を押し、お店の Shopify に musubo のアプリを入れる', 'Shopify に出た musubo の画面で、［musubo と連携する］を押す', '連携する LINE 公式アカウントを確かめて、［連携する］を押す', '利用料を確かめて承認し、LINE で見せる商品を選んで公開する']
const LINK_STEPS = ['［連携する］を押す。Shopify で確かめる画面が出たら、進む', '売れた分にかかる musubo の利用料を確かめて、承認する', 'この画面に戻ったら、LINE で見せる商品を選んで公開する']

const RETURNED: Record<string, string> = {
  denied: 'Shopify でインストールされませんでした。連携する時は、もう一度［Shopify を開く］を押してください。',
  in_use: 'この Shopify のお店は、ほかのアカウントと連携しています。先に、そちらで連携を解除してください。',
  other_shop: 'このアカウントは、別の Shopify のお店と連携しています。先に、このアカウントで連携を解除してください。',
  currency: '連携できるのは、日本円で販売しているお店だけです。Shopify の「ストア通貨」が日本円か確かめてください。',
  failed: 'Shopify と連携できませんでした。もう一度［Shopify を開く］を押してください。',
}

/** お店の Shopify をログインでつなぎ、LINE の中のショッピングで見せる商品を決める。 */
export default function ShopifyConnect({ accountId, accountName, link, canManage, lockedReason, connection, returned, onChanged, onClose }: {
  accountId: string
  accountName: string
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
  const settled = connection.connected && !connection.unreadable
  const canPublish = connection.billingApproved && connection.legalNotice

  const run = async (label: string, work: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 410 ? '連携の準備の時間が切れました。Shopify で musubo のアプリを開き直して、もう一度［musubo と連携する］を押してください。' : describeApiFailure(cause, label))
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
        confirmLabel="解除する"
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
      description="Shopify の商品を、LINE の中のショッピングで見せて売ります。商品・在庫・配送・返金は、今までどおり Shopify で行います。"
      designWidth={600}
      footerAlign="center"
      cancelLabel="閉じる"
      busy={busy}
      error={error || undefined}
      confirmLabel={settled ? '保存する' : shop ? '連携する' : 'Shopify を開く'}
      confirmLockedReason={canManage ? undefined : lockedReason}
      confirmDisabled={!connection.ready}
      confirmDisabledReason="Shopify との連携は、いま準備中です。"
      onConfirm={() => void (settled ? save() : start())}
      onCancel={onClose}
    >
      {settled ? (
        <div className={styles.body}>
          {shop ? <Notice tone="warn">このアカウントは、もう {connection.shopName} と連携しています。{shop} と連携する時は、この窓を閉じて、画面の上で別のアカウントを選んでください。</Notice> : <Notice tone="success">{connection.shopName} と連携しています。</Notice>}
          {!connection.billingApproved ? <Notice tone="warn" action={connection.billingUrl ? <Button size="compact" href={connection.billingUrl}>Shopify で承認する</Button> : undefined}>利用料の承認がまだです。承認すると公開できます。</Notice>
            : !connection.legalNotice ? <Notice tone="warn" action={connection.adminUrl ? <Button size="compact" href={`${connection.adminUrl}/settings/legal`} external>Shopify で登録する</Button> : undefined}>特定商取引法に基づく表示がまだありません。登録すると公開できます。</Notice> : null}
          <ToggleField checked={published} disabled={!canPublish} description="オフの間は、お客さまが開いても商品は出ません" onChange={setPublished}>LINE のショッピングを公開する</ToggleField>
          <Field label="見せる商品" optional={false}>
            <EntitySelect
              aria-label="見せる商品"
              noun="商品のまとまり"
              value={collectionId}
              onChange={setCollectionId}
              options={[{ value: '', label: 'すべての商品' }, ...connection.collections.map((item) => ({ value: item.id, label: `${item.name}（${item.productCount}点）` }))]}
            />
          </Field>
          <div className={styles.actions}>
            <Button href="/rich-menus">リッチメニューに置く</Button>
            {connection.adminUrl ? <Button href={connection.adminUrl} external>Shopify の管理画面を開く</Button> : null}
            <Button variant="danger-outline" onClick={() => setStopping(true)}>連携を解除</Button>
          </div>
        </div>
      ) : (
        <div className={styles.body}>
          {connection.unreadable ? <Notice tone="warn" action={<Button size="compact" variant="danger-outline" onClick={() => setStopping(true)}>連携を解除</Button>}>{connection.shopName} の情報を読めませんでした。時間をおいても変わらない時は、もう一度連携してください。</Notice> : null}
          {shop ? <dl className={styles.pair}>
            <div><dt>Shopify のお店</dt><dd>{shop}</dd></div>
            <div><dt>LINE 公式アカウント</dt><dd>{accountName}</dd></div>
          </dl> : null}
          {shop ? <p className={styles.text}>ほかのアカウントと連携する時は、この窓を閉じて、画面の上でアカウントを選び直してください。</p> : null}
          <Steps label="Shopify と連携する手順" layout="guidance" steps={(shop ? LINK_STEPS : STEPS).map((label) => ({ label, state: 'todo' }))} />
          <p className={styles.text}>売れた分に応じて、musubo の利用料がかかります。率と上限は、Shopify の承認の画面に出ます。請求は Shopify にまとまります。</p>
        </div>
      )}
    </Dialog>
  )
}
