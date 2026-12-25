'use client'

import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import { nextMonthResetLabel, type BannerUsage } from '@/lib/hq-banners'

export type BannerLimitKind = 'blocked' | 'paused' | 'month'

/** 止まっている理由（管理画面 の limit-state と同じ判定）。止まっていなければ null。 */
export function bannerLimitKind(usage: BannerUsage | null): BannerLimitKind | null {
  if (!usage) return null
  if (usage.blocked) return 'blocked'
  if (usage.paused) return 'paused'
  if (usage.month.remaining <= 0) return 'month'
  return null
}

/** 月の上限の決まり。上限の決め方ごとに違い、運営用の統括には何も足さない。 */
function monthLimitRule(usage: BannerUsage): string {
  const { basis, accountCount, limit } = usage.month
  if (basis === 'accounts' && accountCount) return `1アカウントの月の上限は${Math.round(limit / accountCount)}枚です。`
  if (basis === 'trial') return `トライアル中の月の上限は${limit}枚です。`
  return ''
}

/** 題と本文（管理画面 と同じ文）。数が取れないときは「—」。 */
export function bannerLimitWords(usage: BannerUsage | null): { kind: BannerLimitKind; title: string; body: string } | null {
  const kind = bannerLimitKind(usage)
  if (!kind || !usage) return null
  const title =
    kind === 'blocked'
      ? usage.planState === 'canceled' ? '契約が終了しているため、生成は止まっています' : '無料トライアルが終了したため、生成は止まっています'
      : kind === 'paused' ? '失敗が続いたため一時停止しています' : `今月の生成上限（${usage.month.limit} 枚）に達しました`
  const body =
    kind === 'blocked'
      ? usage.blockedReason ?? '再開するときは、請求の画面からお問い合わせください。'
      : kind === 'paused'
        ? usage.pausedReason ?? '15分ほど待ってから、もう一度お試しください。何度も続く場合はお問い合わせから知らせてください。'
        : `来月1日（${nextMonthResetLabel()}）に戻ります。${monthLimitRule(usage)}`
  return { kind, title, body }
}

/** 一覧の上に出す、止まっているときの帯（止まっていなければ何も出さない）。 */
export default function BannerLimitNotice({ usage }: { usage: BannerUsage | null }) {
  const words = bannerLimitWords(usage)
  if (!words) return null
  return (
    <Notice
      tone="warn"
      message={`${words.title}。${words.body}`}
      action={words.kind === 'blocked' || words.kind === 'month' ? <Button href="/hq/billing">課金プランを見る</Button> : undefined}
    />
  )
}
