'use client'

import ListState from '@/components/shared/list-state'
import Button from '@/components/shared/button'
import { classifyApiFailure, isForbidden, isForbiddenOrRateLimited } from '@/components/shared/api-error-message'
import { BillingForbidden } from '@/v8/hq'

/**
 * 利用料金を読めない理由。404 は利用条件がまだ無い（押しても直らない）ので、失敗の再試行ではなく
 * サポートへの道を出す。403 は統括の管理者へ頼む案内、429 は待ち秒数、通信の失敗は読み直す。
 */
export default function PricingLoadFailure({ error, onRetry, title = '利用料金を表示できませんでした' }: {
  error: unknown
  onRetry: () => void
  /** 通信の失敗のときの見出し。入口ごとに読んでいたものを名指す。 */
  title?: string
}) {
  if (classifyApiFailure(error) === 'missing') return <ListState kind="error" title="利用条件がまだ登録されていません"
    description="musuboの担当者が利用条件を登録すると、料金を選べるようになります。サポートへご連絡ください。"
    action={<Button href="/hq/support">サポートに質問する</Button>} />
  if (isForbidden(error)) return <BillingForbidden ask="hq" />
  // 429（混み合い）は共通の待ち案内に任せる。
  return <ListState kind="error" error={error} permissionScope="hq"
    title={isForbiddenOrRateLimited(error) ? undefined : title} onRetry={onRetry} />
}
