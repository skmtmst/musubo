import { expect, it } from 'vitest'
import { BOOKING_SITES_HREF, stepsForStyle, type StepResult, type StyleSetupProgress } from './steps'

/* A06：事前確認で「グルメサイト・予約サイトとつなぐ」と答えた飲食店だけ「グルメサイトと連携する」を足す。 */
const base = (): StepResult[] => (['accounts', 'attributes', 'friendAdd', 'scenario', 'firstMessage'] as const).map((key, index) => ({
  key, ordinal: String(index + 1), title: key, sub: key, state: 'todo',
  condition: key, next: key, action: { label: '開く', href: '/' }, blockedReason: null,
}))
const progress = (extra: Partial<StyleSetupProgress> = {}, bookingSites?: { complete: boolean | null; reason?: string }): StyleSetupProgress => ({
  style: 'restaurant', ...extra,
  steps: { attributes: { complete: true }, friendAdd: { complete: true }, scenario: { complete: true }, followup: { complete: false }, richMenu: { complete: true }, precheck: { complete: true }, ...(bookingSites ? { bookingSites } : {}) },
})

it('つなぐと答えた店だけ、予約枠と在庫の後に7番目として足し、全10手順にする', () => {
  const without = stepsForStyle(base(), 'restaurant', progress())
  expect(without.map(step => step.key)).not.toContain('bookingSites')
  expect(without).toHaveLength(9)
  const result = stepsForStyle(base(), 'restaurant', progress({ bookingSitesWanted: true }, { complete: false, reason: '取り込みアドレスを発行してください' }))
  expect(result).toHaveLength(10)
  expect(result.map(step => step.key).slice(5, 8)).toEqual(['scenario', 'bookingSites', 'followup'])
  expect(result[6]).toMatchObject({ ordinal: '7', title: 'グルメサイトと連携する', state: 'todo', action: { label: '開く', href: BOOKING_SITES_HREF } })
  expect(result.at(-1)?.key).toBe('firstMessage')
})

it('アドレスと［完了して次へ］の印がそろうと済み、読めない時は未確認にする', () => {
  const done = stepsForStyle(base(), 'restaurant', progress({ bookingSitesWanted: true }, { complete: true }))
  expect(done.find(step => step.key === 'bookingSites')?.state).toBe('done')
  const unknown = stepsForStyle(base(), 'restaurant', progress({ bookingSitesWanted: true }, { complete: null, reason: 'グルメサイト連携の状態を確認できませんでした' }))
  expect(unknown.find(step => step.key === 'bookingSites')).toMatchObject({ state: 'unknown', next: 'グルメサイト連携の状態を確認できませんでした' })
})

it('管理者でない人には開かせず、頼む先だけを出す', () => {
  const input = base()
  input[1] = { ...input[1], state: 'forbidden', action: null, blockedReason: '操作する権限がありません' }
  const step = stepsForStyle(input, 'restaurant', progress({ bookingSitesWanted: true }, { complete: false })).find(item => item.key === 'bookingSites')
  expect(step).toMatchObject({ state: 'forbidden', action: null, blockedReason: '管理者に頼んでください' })
})
