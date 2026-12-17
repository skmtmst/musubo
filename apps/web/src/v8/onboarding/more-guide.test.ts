import { describe, expect, it } from 'vitest'
import { moreGuideSteps, moreGuideSummary } from './more-guide'

const none = { friendAddUrl: false, couponPublished: false, visitStampCard: false, reviewRequest: false }

describe('もっと使いこなすの行', () => {
  it('友だち追加URLを1番目に、4つを決まった順で出し、済みは実際の設定から決める', () => {
    const steps = moreGuideSteps({ ...none, friendAddUrl: true, reviewRequest: true }, null)
    expect(steps?.map(step => [step.label, step.href, step.done])).toEqual([
      ['友だち追加URLを作る', '/inflow-links', true],
      ['クーポンを作ってリッチメニューに出す', '/coupons', false],
      ['来店スタンプの特典を決める', '/visit-stamps', false],
      ['口コミのお願いを送る', '/restaurant-test/line-followup', true],
    ])
    expect(moreGuideSummary(steps)).toEqual({ done: 2, total: 4 })
  })
  it('事前確認でクーポン・来店スタンプを使わないと答えた店には、その行を出さない', () => {
    const steps = moreGuideSteps(none, { coupons: false, visitStamps: false })
    expect(steps?.map(step => step.key)).toEqual(['friendAddUrl', 'reviewRequest'])
    expect(moreGuideSummary(steps)).toEqual({ done: 0, total: 2 })
  })
  it('全部済んだら数を返さない（カードも札も出さない）。読めなかったときは行も無し', () => {
    expect(moreGuideSummary(moreGuideSteps({ friendAddUrl: true, couponPublished: true, visitStampCard: true, reviewRequest: true }, null))).toBeNull()
    expect(moreGuideSteps(undefined, null)).toBeUndefined()
    expect(moreGuideSummary(undefined)).toBeNull()
  })
})
