// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ query: 'tab=passes', replace: vi.fn(), list: vi.fn(), canEdit: true, accountStyle: 'salon' as 'salon' | 'restaurant' }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: state.replace }), useSearchParams: () => new URLSearchParams(state.query), usePathname: () => '/booking/menus' }))
vi.mock('@/lib/use-same-page-url', () => ({ useSamePageUrl: () => ({ replace: state.replace, push: vi.fn() }) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccount: null }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('./lib/edit-permission', () => ({ useBookingEdit: () => state.canEdit }))
vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: (accountId: string | null | undefined) =>
    accountId
      ? { data: { style: state.accountStyle, styleSelected: true, version: 1 }, error: null, reload: () => {}, stale: false, status: 'ready' as const }
      : { data: null, error: null, reload: () => {}, stale: false, status: 'idle' as const },
}))
vi.mock('@/lib/api/helpers/gap3', () => ({ bookingPassPlansApi: { list: state.list, holders: async () => ({ success: true, data: { total: 0, items: [] } }) } }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, staff: { ...actual.api.staff, list: async () => ({ success: true, data: [] }) } }, bookingApi: { ...actual.bookingApi, listMenus: async () => ({ menus: [] }), getSettings: async () => ({ settings: null }), listStaff: async () => ({ staff: [] }) } }
})
import Settings from './settings'
beforeEach(() => {
  state.replace.mockClear()
  state.canEdit = true
  state.accountStyle = 'salon'
  state.list.mockResolvedValue({ success: true, data: { items: [], total: 0, summary: { onSale: 0, holders: 0, expiringIn30d: 0, billingFailed: 0 } } })
})
afterEach(cleanup)
it.each(['passes', 'tickets'])('%s で同じ回数券・月謝の商品一覧と案内が開く', async tab => {
  state.query = `tab=${tab}&keep=1`
  render(<Settings accountId="a" />)
  expect(screen.getAllByRole('tab', { name: '回数券・月謝' })).toHaveLength(1)
  expect(screen.getByRole('tab', { name: '回数券・月謝' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('tab', { name: 'お支払い' })).toBeTruthy()
  expect(await screen.findByText('まだ回数券・月謝がありません')).toBeTruthy()
  expect(screen.getByText(/回数券・月謝は、お客さまごとに入れます（/).textContent).toContain('友だちの詳細の「回数券・月謝」タブから')
  expect(screen.getByText(/回数券や月謝を作ると/).textContent).toContain('紙の回数券の引き継ぎ')
  expect(screen.getAllByRole('link', { name: '回数券・月謝を作る' }).length).toBeGreaterThan(0)
  expect(screen.queryByRole('button', { name: 'LINEでの見え方を見る' })).toBeNull()
  if (tab === 'tickets') await waitFor(() => expect(state.replace).toHaveBeenCalledWith('?tab=passes&keep=1'))
  else expect(state.replace).not.toHaveBeenCalled()
})


it('閲覧のみでは回数券の作成入口を止める', async () => {
  state.query = 'tab=passes'
  state.canEdit = false
  render(<Settings accountId="a" />)
  await screen.findByText('まだ回数券・月謝がありません')
  const buttons = screen.getAllByRole('button', { name: '回数券・月謝を作る' }) as HTMLButtonElement[]
  expect(buttons).toHaveLength(2)
  for (const b of buttons) {
    expect(b.disabled || b.getAttribute('aria-disabled') === 'true').toBe(true)
    expect(b.getAttribute('href')).toBeNull()
  }
})

it('飲食店スタイルでは題を「回数券・月謝」にし、予約受付を始める3手順と予約設定のタブを出さない', async () => {
  state.query = 'tab=passes'
  state.accountStyle = 'restaurant'
  render(<Settings accountId="acc-restaurant" />)

  expect(screen.getByRole('heading', { level: 1, name: '回数券・月謝' })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: '予約設定' })).toBeNull()
  expect(screen.queryByText('予約受付を始める3手順')).toBeNull()
  expect(screen.queryByRole('tablist', { name: '予約設定のタブ' })).toBeNull()
  expect(screen.queryByRole('tab', { name: '受付枠' })).toBeNull()
  expect(screen.queryByRole('tab', { name: '担当スタッフ' })).toBeNull()
  expect(await screen.findByText('まだ回数券・月謝がありません')).toBeTruthy()
})

it('飲食店以外の業種（サロンなど）では題「予約設定」・予約受付を始める3手順・予約設定のタブをそのまま出す', async () => {
  state.query = 'tab=passes'
  state.accountStyle = 'salon'
  render(<Settings accountId="acc-salon" />)

  expect(screen.getByRole('heading', { level: 1, name: '予約設定' })).toBeTruthy()
  expect(screen.getByText('予約受付を始める3手順')).toBeTruthy()
  const tablist = screen.getByRole('tablist', { name: '予約設定のタブ' })
  expect(tablist).toBeTruthy()
  expect(screen.getByRole('tab', { name: '受付枠' })).toBeTruthy()
  expect(screen.getByRole('tab', { name: '担当スタッフ' })).toBeTruthy()
  expect(screen.getByRole('tab', { name: '回数券・月謝' }).getAttribute('aria-selected')).toBe('true')
  expect(await screen.findByText('まだ回数券・月謝がありません')).toBeTruthy()
})

it.each(['salon', 'restaurant'] as const)('%s：一覧の型で出し、作るボタンは見出しの右ではなく探す欄の左に置く', async (style) => {
  state.query = 'tab=passes'
  state.accountStyle = style
  const { container } = render(<Settings accountId={`acc-layout-${style}`} />)
  await screen.findByText('まだ回数券・月謝がありません')

  expect(container.querySelector('[data-page-template]')!.getAttribute('data-page-template')).toBe('list')
  const heading = container.querySelector('[data-template-region="heading"]')!
  expect(heading.querySelector('a[href="/booking/passes/new"]')).toBeNull()
  const toolbar = container.querySelector('[data-template-region="toolbar"]')!
  const create = toolbar.querySelector('a[href="/booking/passes/new"]')!
  const search = toolbar.querySelector('input')!
  expect(Boolean(create.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
})
