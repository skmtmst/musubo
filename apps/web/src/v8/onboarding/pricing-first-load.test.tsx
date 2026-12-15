// @vitest-environment happy-dom
import React, { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_MUSUBO_PRICE_SCHEDULE } from '@line-crm/shared'
import MusuboOnboardingPricingPage from '@/app/hq/onboarding/pricing/page'
import { forgetStaffIdentity, staffIdentityGeneration } from '@/lib/staff-identity-state'
import type { MusuboOnboardingPricingState } from '@/lib/api/features/musubo-onboarding-pricing'
import { isPricingConditionReady } from './pricing-condition-ready'

vi.hoisted(() => { process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test' })

const fixture = vi.hoisted(() => ({
  get: vi.fn(), accept: vi.fn(), identity: null as null | { id?: string; tenantId?: string },
  identityFailed: false, retryIdentity: vi.fn(),
  router: { push: vi.fn(), replace: vi.fn() },
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(), useRouter: () => fixture.router,
}))
vi.mock('@/lib/api', () => ({ api: { musuboOnboardingPricing: { get: fixture.get, accept: fixture.accept } } }))
vi.mock('@/lib/staff-role', () => ({ useStaffIdentityLoad: () => ({ identity: fixture.identity, failed: fixture.identityFailed, retry: fixture.retryIdentity }) }))
const state = (): MusuboOnboardingPricingState => ({ condition: { name: '通常条件', trialPeriod: { unit: 'days', value: 30 },
  lineBasicDiscountPercent: 0, schedule: DEFAULT_MUSUBO_PRICE_SCHEDULE, discountEndsOn: null },
  selection: null, consentedAt: null, status: 'awaiting_first_line', quoteId: null })
let host: HTMLDivElement
let root: Root
let commits: string[]
beforeEach(() => {
  vi.resetAllMocks()
  commits = []
  fixture.identity = { id: 'owner', tenantId: 'tenant' }
  fixture.identityFailed = false
  forgetStaffIdentity()
  localStorage.clear()
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })
function PricingProbe() {
  useLayoutEffect(() => { commits.push(host.innerHTML) })
  return <MusuboOnboardingPricingPage />
}
const render = async () => { await act(async () => { root.render(<PricingProbe />) }) }

const invalidNumbers = [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '5900', null, undefined]
const scheduleKeys = [...Object.keys(DEFAULT_MUSUBO_PRICE_SCHEDULE), 'eleventhAndLaterLineYen', 'friendAllowanceForElevenOrMore']
const invalidScheduleCases = scheduleKeys.flatMap(key => invalidNumbers
  .filter(value => value !== undefined || key in DEFAULT_MUSUBO_PRICE_SCHEDULE)
  .map(value => ({ key, value })))
it.each(invalidScheduleCases)('料金表の不正な整数を描画前に拒む ($key=$value)', ({ key, value }) => {
  expect(isPricingConditionReady({ ...state().condition, schedule: { ...DEFAULT_MUSUBO_PRICE_SCHEDULE, [key]: value } })).toBe(false)
})

it.each([0, ...invalidNumbers])('友だち超過の単位は1以上の安全な整数だけを受け付ける (%s)', value => {
  expect(isPricingConditionReady({ ...state().condition, schedule: { ...DEFAULT_MUSUBO_PRICE_SCHEDULE, extraFriendBlockSize: value } })).toBe(false)
})

it.each([101, ...invalidNumbers])('割引率は0から100の安全な整数だけを受け付ける (%s)', value => {
  expect(isPricingConditionReady({ ...state().condition, lineBasicDiscountPercent: value })).toBe(false)
})

it.each(['days', 'months'])('無料期間の%sは1以上の安全な整数だけを受け付ける', unit => {
  for (const value of [0, ...invalidNumbers]) {
    expect(isPricingConditionReady({ ...state().condition, trialPeriod: { unit, value } })).toBe(false)
  }
})

it('0円・割引率の両端・1単位の無料期間と友だち枠を受け付ける', () => {
  const schedule = Object.fromEntries(scheduleKeys.map(key => [key, key === 'extraFriendBlockSize' ? 1 : 0]))
  for (const lineBasicDiscountPercent of [0, 100]) {
    for (const unit of ['days', 'months']) {
      expect(isPricingConditionReady({ ...state().condition, schedule, lineBasicDiscountPercent, trialPeriod: { unit, value: 1 } })).toBe(true)
    }
  }
})

it.each([{ id: 'owner' }, { tenantId: 'tenant' }, { id: '', tenantId: 'tenant' }, { id: 'owner', tenantId: '' }])(
  '本人の識別子が欠けた成功応答は失敗案内にし、本人を破棄してから読み直す (%j)', async identity => {
    fixture.identity = identity
    fixture.get.mockResolvedValue({ success: true, data: state() })
    await render()
    expect(host.querySelector('[data-list-state="error"]')).not.toBeNull()
    expect(host.querySelector('[data-list-state="loading"]')).toBeNull()
    expect(fixture.get).not.toHaveBeenCalled()
    const generation = staffIdentityGeneration()
    fixture.retryIdentity.mockImplementation(() => {
      expect(staffIdentityGeneration()).toBe(generation + 1)
      fixture.identity = { id: 'owner', tenantId: 'tenant' }
    })
    const retry = Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes('もう一度読み込む'))!
    await act(async () => { retry.click() })
    expect(fixture.retryIdentity).toHaveBeenCalledTimes(1)
    await render()
    expect(host.querySelector('#friend-count')).not.toBeNull()
    expect(fixture.get).toHaveBeenCalledTimes(1)
  },
)

it('本人確認の失敗は案内を出し、もう一度読み込むで本人のAPIを再試行する', async () => {
  fixture.identity = null
  fixture.identityFailed = true
  await render()
  expect(host.querySelector('[data-list-state="error"]')).not.toBeNull()
  expect(host.querySelector('[data-list-state="loading"]')).toBeNull()
  expect(fixture.get).not.toHaveBeenCalled()
  const retry = Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes('もう一度読み込む'))!
  await act(async () => { retry.click() })
  expect(fixture.retryIdentity).toHaveBeenCalledTimes(1)
})

it('ログイン直後は本人の確認と料金取得を待ち、取得後に料金を表示する', async () => {
  fixture.identity = null
  fixture.get.mockResolvedValue({ success: true, data: state() })
  await render()
  expect(host.querySelector('#friend-count')).toBeNull()
  expect(host.querySelector('[data-list-state="loading"]')).not.toBeNull()
  expect(fixture.get).not.toHaveBeenCalled()
  fixture.identity = { id: 'owner', tenantId: 'tenant' }
  await render()
  expect(host.querySelector('#friend-count')).not.toBeNull()
})

it.each([null, { ...state().condition, schedule: null }, { ...state().condition, trialPeriod: null },
  { ...state().condition, schedule: { ...DEFAULT_MUSUBO_PRICE_SCHEDULE, extraFriendBlockSize: 0 } },
  { ...state().condition, trialPeriod: { unit: 'days', value: 0 } },
  { ...state().condition, lineBasicDiscountPercent: 101 }])(
  '料金条件が欠けた応答でも描画で落ちず、その場で読み直して復帰できる (%j)', async condition => {
    fixture.get.mockResolvedValueOnce({ success: true, data: { ...state(), condition } })
      .mockResolvedValueOnce({ success: true, data: state() })
    await render()
    expect(host.querySelector('#friend-count')).toBeNull()
    const retry = Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes('もう一度読み込む'))
    expect(retry).toBeDefined()
    await act(async () => { retry!.click() })
    expect(host.querySelector('#friend-count')).not.toBeNull()
  },
)

it('セッションが切り替わったら前の料金応答と下書きを表示しない', async () => {
  let resolveOld!: (value: unknown) => void
  fixture.get.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve }))
    .mockResolvedValueOnce({ success: true, data: state() })
  await render()
  forgetStaffIdentity()
  fixture.identity = { id: 'other', tenantId: 'other-tenant' }
  await render()
  await act(async () => { resolveOld({ success: true, data: { ...state(), selection: { lineCount: 1,
    friendCountExcludingBlocked: 999, googleBusinessCount: 1, instagramCount: 1, interval: 'year' } } }) })
  expect(host.querySelector<HTMLInputElement>('#friend-count')?.value).toBe('')
})

it('料金取得中は入力を出さず、取得後は本人の下書きだけを保存して閉じる', async () => {
  let resolve!: (value: unknown) => void
  fixture.get.mockImplementation(() => new Promise(done => { resolve = done }))
  localStorage.setItem('musubo-onboarding-pricing-draft:old-tenant:old-owner', JSON.stringify({
    lineCount: 1, friendCountExcludingBlocked: 999, googleBusinessCount: 1, instagramCount: 1, interval: 'year',
  }))
  await render()
  expect(host.querySelector('[data-list-state="loading"]')).not.toBeNull()
  expect(host.querySelector('#friend-count')).toBeNull()
  await act(async () => { resolve({ success: true, data: state() }) })
  expect(host.querySelector<HTMLInputElement>('#friend-count')?.value).toBe('')
  const save = Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes('保存して閉じる'))!
  await act(async () => { save.click() })
  expect(JSON.parse(localStorage.getItem('musubo-onboarding-pricing-draft:tenant:owner')!)).toEqual({
    lineCount: 1, friendCountExcludingBlocked: null, googleBusinessCount: 1, instagramCount: 1, interval: 'month',
  })
  expect(fixture.router.push).toHaveBeenCalledWith('/hq/onboarding/line?resume=pricing')
  expect(fixture.accept).not.toHaveBeenCalled()
})

it('取得後も同意するまで進めず、同意後は同じ選択を保存してカード登録へ進む', async () => {
  fixture.get.mockResolvedValue({ success: true, data: { ...state(), selection: {
    lineCount: 1, friendCountExcludingBlocked: 2800, googleBusinessCount: 1, instagramCount: 1, interval: 'month',
  } } })
  fixture.accept.mockResolvedValue({ success: true, data: { next: '/hq/onboarding/card' } })
  await render()
  expect(host.textContent).toContain('月 ¥5,900')
  const next = Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes('カード登録へ進む'))!
  await act(async () => { next.click() })
  expect(fixture.accept).not.toHaveBeenCalled()
  expect(fixture.router.push).not.toHaveBeenCalled()
  await act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click() })
  await act(async () => { next.click() })
  expect(fixture.accept).toHaveBeenCalledWith({ lineCount: 1, friendCountExcludingBlocked: 2800,
    googleBusinessCount: 1, instagramCount: 1, interval: 'month' })
  expect(fixture.router.push).toHaveBeenCalledWith('/hq/onboarding/card')
})

it('同じ本人でも再ログイン後は前の料金と失敗表示を引き継がない', async () => {
  fixture.get.mockRejectedValueOnce(new Error('previous session failure'))
    .mockImplementationOnce(() => new Promise(() => {}))
  await render()
  expect(host.querySelector('[data-list-state="error"]')).not.toBeNull()
  commits = []
  forgetStaffIdentity()
  await render()
  expect(host.querySelector('[data-list-state="error"]')).toBeNull()
  expect(host.querySelector('[data-list-state="loading"]')).not.toBeNull()
  expect(fixture.get).toHaveBeenCalledTimes(2)
  expect(commits.length).toBeGreaterThan(0)
  expect(commits.every(html => !html.includes('data-list-state="error"'))).toBe(true)
})
