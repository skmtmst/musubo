// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableIframePageLoading":true,"handleDisabledFileLoadingAsSuccess":true}}
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// 日付の見本を作る前に日本時間で固定し、待ち合わせのタイマーは動かす。
vi.hoisted(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
})

const fixture = vi.hoisted(() => ({ snapshot: vi.fn(), createMenu: vi.fn(), updateMenu: vi.fn() }))
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))
const fetchApi = vi.hoisted(() => vi.fn())

const account = vi.hoisted(() => ({ id: 'account-1' }))
vi.mock('@/components/shared/allergy-field', () => ({ default: () => null }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: account.id, accounts: [] }) }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => role.value, canManageRole: (r: string | null) => r === 'owner' || r === 'admin', canAdministerRole: (r: string | null) => r === 'owner' || r === 'admin' }))
vi.mock('@/lib/api', async (load) => ({ ...(await load<typeof import('@/lib/api')>()), fetchApi }))
const nav = vi.hoisted(() => ({ push: vi.fn(), params: new URLSearchParams() }))
const chromeTitle = vi.hoisted(() => vi.fn())
vi.mock('@/components/shell/page-chrome', async load => ({ ...(await load<typeof import('@/components/shell/page-chrome')>()), usePageTitle: chromeTitle }))
vi.mock('next/navigation', async (load) => ({
  ...(await load<typeof import('next/navigation')>()),
  useRouter: () => ({ push: nav.push, replace: nav.push, back: vi.fn(), prefetch: vi.fn(), refresh: vi.fn(), forward: vi.fn() }),
  useSearchParams: () => nav.params,
  usePathname: () => '/restaurant-test/menu',
}))

import MenuEditPage from './edit'
import { MENU_PREVIEW_VIEW } from '@line-crm/shared'
import { snapshotOf } from '../booking-kit/test-data'

beforeEach(() => {
  account.id = 'account-1'
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
  role.value = verifiedStaffRole('owner')
  nav.params = new URLSearchParams()
  fixture.snapshot.mockResolvedValue({ data: snapshotOf() })
  fixture.createMenu.mockResolvedValue({ success: true })
  fixture.updateMenu.mockResolvedValue({ success: true })
  fetchApi.mockResolvedValue({ success: true })
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: true, data: {} })))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); vi.unstubAllGlobals(); verifiedStaffRole(null) })

/** 見本の枠へ送られた内容の最後の1つ。 */
function watchFrame() {
  const frame = screen.getAllByTitle('お客さまのメニューの見本')[0] as HTMLIFrameElement
  const child = { postMessage: vi.fn() }
  Object.defineProperty(frame, 'contentWindow', { value: child })
  fireEvent.load(frame)
  return { child, last: () => child.postMessage.mock.calls.at(-1)?.[0] }
}

it('入力するとその場で見本へ届き、枠は作り直さない', async () => {
  nav.params = new URLSearchParams('store=store-1')
  render(<MenuEditPage />)
  const name = await screen.findByLabelText('メニュー名')
  const frame = screen.getAllByTitle('お客さまのメニューの見本')[0]
  const { last } = watchFrame()
  expect(last().item).toMatchObject({ kind: 'course', name: 'コースの名前', price: null, description: null })
  expect(screen.getAllByText('説明か写真を入れると、押して詳細を見られます。').length).toBeGreaterThan(0)
  fireEvent.change(name, { target: { value: '春のコース' } })
  fireEvent.change(screen.getByLabelText('価格（税込）'), { target: { value: '5000' } })
  fireEvent.change(screen.getByLabelText('メニューの説明'), { target: { value: '全8品' } })
  expect(last().item).toMatchObject({ name: '春のコース', price: 5000, description: '全8品' })
  expect(screen.queryByText('説明か写真を入れると、押して詳細を見られます。')).toBeNull()
  expect(screen.getAllByTitle('お客さまのメニューの見本')[0]).toBe(frame)
})

it('一覧と詳細を切り替えられ、見本の中で閉じると切り替えも戻る', async () => {
  nav.params = new URLSearchParams('id=m1')
  render(<MenuEditPage />)
  await screen.findByLabelText('価格（税込）')
  const { child, last } = watchFrame()
  fireEvent.click(screen.getByRole('tab', { name: '押した時の詳細' }))
  expect(last().view).toBe('detail')
  const tell = (source: unknown, origin: string) => act(() => { window.dispatchEvent(new MessageEvent('message', { source: source as Window, origin, data: { type: MENU_PREVIEW_VIEW, view: 'list' } })) })
  tell(window, 'null'); tell(child, 'https://example.test')
  expect(last().view).toBe('detail')
  tell(child, 'null')
  expect(last().view).toBe('list')
})

it('説明の欄は写真より上にあり、何を書くかを例で示す', async () => {
  nav.params = new URLSearchParams('store=store-1')
  render(<MenuEditPage />)
  const field = await screen.findByLabelText('メニューの説明')
  expect(field.compareDocumentPosition(screen.getByText('写真')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(field.getAttribute('placeholder')).toContain('全8品')
  fireEvent.click(screen.getByRole('button', { name: 'メニューの説明の説明' }))
  expect(document.body.textContent).toContain('コースの内容・品数・何名から、などを書けます')
})
