import { beforeEach, expect, it, vi } from 'vitest'

/* A06：事前確認の答えと取り込みアドレスの実測から「グルメサイトと連携する」を組み立てる。 */
const state = vi.hoisted(() => ({
  answers: { coupons: true, visitStamps: true, bookingSites: true, googleBusiness: true } as Record<string, boolean> | null,
  sites: { address: true, confirmed: false } as unknown,
}))
vi.mock('@/lib/api', () => ({ api: {
  richMenuGroups: { listPage: vi.fn(async () => ({ success: true, data: { items: [], facets: { published: 1 } } })) },
  accountSettings: { getSetupPrecheck: vi.fn(async () => ({ success: true, data: { answers: state.answers, version: 1 } })) },
} }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: {
  setupProgress: vi.fn(async () => ({ success: true, data: { storeId: 'store-1', lineAccountId: 'account-1', tables: true, hours: true, menus: true, reception: true, followup: false,
    ...(state.sites === undefined ? {} : { bookingSites: state.sites }) } })),
} }))
import { loadRestaurantSetupProgress } from './restaurant-setup-progress'

beforeEach(() => {
  state.answers = { coupons: true, visitStamps: true, bookingSites: true, googleBusiness: true }
  state.sites = { address: true, confirmed: false }
})

it('つなぐと答えた店だけ手順を出し、アドレスと印がそろうまで済みにしない', async () => {
  const progress = await loadRestaurantSetupProgress('account-1', 'store-1')
  expect(progress).toMatchObject({ bookingSitesWanted: true, bookingSitesAddress: true })
  expect(progress.steps.bookingSites).toEqual({ complete: false, reason: '予約サイトの通知先に取り込みアドレスを足して、完了にしてください' })
  state.sites = { address: true, confirmed: true }
  expect((await loadRestaurantSetupProgress('account-1', 'store-1')).steps.bookingSites?.complete).toBe(true)
  state.sites = { address: false, confirmed: true }
  const noAddress = await loadRestaurantSetupProgress('account-1', 'store-1')
  expect(noAddress.steps.bookingSites).toEqual({ complete: false, reason: '取り込みアドレスを発行してください' })
  expect(noAddress.bookingSitesAddress).toBeUndefined()
})

it('つながない・未回答の店には手順を出さない', async () => {
  state.answers = { coupons: true, visitStamps: true, bookingSites: false, googleBusiness: true }
  const no = await loadRestaurantSetupProgress('account-1', 'store-1')
  expect(no.bookingSitesWanted).toBeUndefined()
  expect(no.steps.bookingSites).toBeUndefined()
  state.answers = null
  expect((await loadRestaurantSetupProgress('account-1', 'store-1')).steps.bookingSites).toBeUndefined()
})

it('サーバーが印を返さない時は済みにせず未確認にする', async () => {
  state.sites = undefined
  expect((await loadRestaurantSetupProgress('account-1', 'store-1')).steps.bookingSites).toEqual({ complete: null, reason: 'グルメサイト連携の状態を確認できませんでした' })
})
