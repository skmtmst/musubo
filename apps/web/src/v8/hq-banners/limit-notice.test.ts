import { describe, expect, it } from 'vitest'
import type { BannerUsage } from '@/lib/hq-banners'
import { bannerLimitWords } from './limit-notice'

const reached = (month: Partial<BannerUsage['month']>): BannerUsage => ({
  month: { used: 30, limit: 30, remaining: 0, ...month },
  today: { used: 30 },
  paused: false,
  pausedReason: null,
})

describe('月の上限に達した時の知らせ', () => {
  it('契約中は1アカウントあたりの上限を添える', () => {
    const words = bannerLimitWords(reached({ basis: 'accounts', accountCount: 1 }))
    expect(words).toMatchObject({ kind: 'month', title: '今月の生成上限（30 枚）に達しました' })
    expect(words?.body).toMatch(/^来月1日（\d+\/1）に戻ります。1アカウントの月の上限は30枚です。$/)
    expect(bannerLimitWords(reached({ used: 90, limit: 90, basis: 'accounts', accountCount: 3 }))?.body).toContain('1アカウントの月の上限は30枚です。')
  })

  it('トライアル中はトライアルの上限を添える', () => {
    const words = bannerLimitWords(reached({ used: 10, limit: 10, basis: 'trial', accountCount: null }))
    expect(words?.body).toMatch(/^来月1日（\d+\/1）に戻ります。トライアル中の月の上限は10枚です。$/)
  })

  it('運営用の統括には何も足さない', () => {
    const words = bannerLimitWords(reached({ used: 150, limit: 150, basis: 'exempt', accountCount: null }))
    expect(words?.body).toMatch(/^来月1日（\d+\/1）に戻ります。$/)
  })

  it('今日たくさん作っていても、月の残りがあれば知らせを出さない', () => {
    expect(bannerLimitWords({ ...reached({}), month: { used: 29, limit: 30, remaining: 1, basis: 'accounts', accountCount: 1 } })).toBeNull()
  })
})
