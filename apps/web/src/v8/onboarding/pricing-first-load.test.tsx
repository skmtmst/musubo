// @vitest-environment happy-dom
import React, { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_MUSUBO_PRICE_SCHEDULE } from '@line-crm/shared'
import MusuboOnboardingPricingPage from '@/app/hq/onboarding/pricing/page'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'

vi.hoisted(() => { process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test' })

const fixture = vi.hoisted(() => ({
  get: vi.fn(), accept: vi.fn(), identity: null as null | { id: string; tenantId: string },
  router: { push: vi.fn(), replace: vi.fn() },
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(), useRouter: () => fixture.router,
}))
vi.mock('@/lib/api', () => ({ api: { musuboOnboardingPricing: { get: fixture.get, accept: fixture.accept } } }))
vi.mock('@/lib/staff-role', () => ({ useStaffIdentityLoad: () => ({ identity: fixture.identity, failed: false, retry: vi.fn() }) }))
const state = () => ({ condition: { name: '通常条件', trialPeriod: { unit: 'days', value: 30 },
  lineBasicDiscountPercent: 0, schedule: DEFAULT_MUSUBO_PRICE_SCHEDULE }, selection: null, quoteId: null })
let host: HTMLDivElement
let root: Root
let commits: string[]
beforeEach(() => {
  vi.resetAllMocks()
  commits = []
  fixture.identity = { id: 'owner', tenantId: 'tenant' }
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

it.each([null, { ...state().condition, schedule: null }, { ...state().condition, trialPeriod: null }])(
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
