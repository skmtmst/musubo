'use client'

import { useState } from 'react'
import Button from '@/components/shared/button'
import { describeApiFailure } from '@/components/shared/api-error-message'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Dialog from '@/components/shared/dialog'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import EntitySelect from '@/components/shared/entity-select'
import { ToggleField } from '@/components/shared/toggle'
import { Steps } from '@/components/templates'
import { shoppingApi, type ShoppingConnection } from '@/lib/api/helpers/shopping'
import styles from './connect-dialog.module.css'

const STEPS = ['［Shopify を開く］を押し、お店の Shopify にログインする', 'musubo が使う範囲を確かめて、インストールを押す', '売れた分にかかる musubo の利用料を確かめて、承認する', 'この画面に戻ったら、LINE で見せる商品を選んで公開する']

const RETURNED: Record<string, string> = {
  denied: 'Shopify でインストールされませんでした。つなぐ時は、もう一度［Shopify を開く］を押してください。',
  in_use: 'この Shopify のお店は、ほかのアカウントでつないでいます。先にそちらで解除してください。',
  failed: 'Shopify とつなげませんでした。もう一度［Shopify を開く］を押してください。',
}

/** お店の Shopify をログインでつなぎ、LINE の中のショッピングで見せる商品を決める。 */
export default function ShopifyConnect({ accountId, connection, returned, onChanged, onClose, canManage, lockedReason }: {
  canManage: boolean
  lockedReason: string
  accountId: string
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

  const settled = connection.connected && !connection.unreadable
  const canPublish = connection.billingApproved && connection.legalNotice

  const run = async (label: string, work: () => Promise<void>) => {
    if (!canManage) return
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (cause) {
      setError(describeApiFailure(cause, label))
      setBusy(false)
    }
  }
  const finish = () => { onChanged(); onClose() }
  const start = () => run('Shopify を開く操作', async () => window.location.assign((await shoppingApi.install(accountId)).data.installUrl))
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
      title={settled ? 'Shopify' : 'Shopify をつなぐ'}
      description="Shopify の商品を、LINE の中のショッピングで見せて売ります。商品・在庫・配送・返金は、今までどおり Shopify で行います。"
      designWidth={600}
      footerAlign="center"
      cancelLabel="閉じる"
      busy={busy}
      error={error || undefined}
      confirmLockedReason={!canManage ? lockedReason : undefined}
      confirmLabel={settled ? '保存する' : 'Shopify を開く'}
      onConfirm={() => void (settled ? save() : start())}
      onCancel={onClose}
    >
      {!canManage ? <ReadOnlyNotice need="manager" /> : null}
      {settled ? (
        <div className={styles.body}>
          <Notice tone="success">{connection.shopName} とつながっています。</Notice>
          {!connection.billingApproved ? <Notice tone="warn" action={connection.billingUrl ? <Button size="compact" href={connection.billingUrl}>Shopify で承認する</Button> : undefined}>利用料の承認がまだです。承認すると公開できます。</Notice>
            : !connection.legalNotice ? <Notice tone="warn" action={connection.adminUrl ? <Button size="compact" href={`${connection.adminUrl}/settings/legal`} external>Shopify で登録する</Button> : undefined}>特定商取引法に基づく表示がまだありません。登録すると公開できます。</Notice> : null}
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
          {connection.unreadable ? <Notice tone="warn" action={<Button size="compact" variant="danger-outline" lockedReason={!canManage ? lockedReason : undefined} onClick={() => { if (canManage) setStopping(true) }}>連携を解除する</Button>}>{connection.shopName} の情報を読めませんでした。時間をおいても変わらない時は、つなぎ直してください。</Notice> : null}
          <Steps label="Shopify をつなぐ手順" layout="guidance" steps={STEPS.map((label) => ({ label, state: 'todo' }))} />
          <p className={styles.text}>売れた分に応じて、musubo の利用料がかかります。率と上限は、Shopify の承認の画面に出ます。請求は Shopify にまとまります。</p>
        </div>
      )}
    </Dialog>
  )
}
