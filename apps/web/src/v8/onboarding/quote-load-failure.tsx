'use client'

import ListState from '@/components/shared/list-state'
import TargetMissing from '@/components/shared/target-missing'
import { classifyApiFailure, isForbidden, isForbiddenOrRateLimited } from '@/components/shared/api-error-message'
import { BillingForbidden } from '@/v8/hq'

/** URL にお見積もりの指定が無い。メールのリンクから開く案内と、今の見積もりへ進める料金の確認へ戻す。 */
export function QuoteLinkMissing() {
  return <TargetMissing kind="unspecified" title="開くお見積もりが指定されていません"
    description="メールで受け取ったお見積もりのリンクから開いてください。リンクが無い時は、利用料金の確認から進めます。"
    backHref="/hq/onboarding/pricing" backLabel="利用料金の確認へ" />
}

/**
 * お見積もりを読めない理由。404 は押しても直らないので再試行ではなく開き直す案内、
 * 403 は統括の管理者へ頼む1枚、429（混み合い）は共通の言い分け、通信の失敗だけ読み直す。
 */
export default function QuoteLoadFailure({ error, onRetry, title }: {
  error: unknown
  onRetry: () => void
  /** 通信の失敗のときの見出し。 */
  title: string
}) {
  if (classifyApiFailure(error) === 'missing') return <TargetMissing kind="not-found" title="お見積もりが見つかりませんでした"
    description="リンクが古いか、取り消されたお見積もりです。メールで受け取った最新のお見積もりのリンクから開き直してください。"
    backHref="/hq/support" backLabel="サポートに質問する" />
  if (isForbidden(error)) return <BillingForbidden ask="hq" />
  return <ListState kind="error" error={error} permissionScope="hq"
    title={isForbiddenOrRateLimited(error) ? undefined : title} onRetry={onRetry} />
}
