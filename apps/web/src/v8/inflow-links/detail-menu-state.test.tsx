// @vitest-environment happy-dom
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'

const fixture = vi.hoisted(() => ({ active: true, role: 'owner', update: vi.fn(), requests: [] as Array<{ method: string; path: string }> }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams('id=menu-route'), usePathname: () => '/inflow-links/detail',
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', accounts: [{ id: 'account-a', name: '確認用LINE' }] }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/api', async load => {
  const actual = await load<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, entryRoutes: { ...actual.api.entryRoutes, update: fixture.update } } }
})
import Detail from './detail'

const route = () => ({
  id: 'menu-route', refCode: 'menu-fixture', urlSlug: 'menu-slug', genre: null, name: '確認用リンク', tagId: null, scenarioId: null,
  redirectUrl: null, poolId: null, introTemplateId: null, runAccountFriendAddScenarios: false, isActive: fixture.active,
  stoppedAt: fixture.active ? null : '2026-11-01T00:00:00.000Z', stoppedReason: null, lineAccountId: 'account-a',
  createdAt: '2026-10-31T03:00:00.000Z', updatedAt: '2026-10-31T03:00:00.000Z',
})
const json = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  forgetStaffIdentity()
  fixture.active = true
  fixture.role = 'owner'
  fixture.requests = []
  fixture.update.mockReset().mockResolvedValue({ success: true })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(input instanceof Request ? input.url : String(input), 'http://worker.test')
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    fixture.requests.push({ method, path: u.pathname })
    if (!['GET', 'HEAD'].includes(method)) throw new Error('Unexpected transport mutation')
    if (u.pathname === '/api/staff/me') return json({
      id: 'operator', role: fixture.role === 'viewer' ? 'staff' : fixture.role,
      readOnly: fixture.role === 'viewer', roleBundle: fixture.role === 'viewer' ? 'view_only' : undefined,
      permissionKeys: fixture.role === 'staff' ? ['/inflow-links'] : [], permissionViewKeys: ['/inflow-links'],
    })
    if (u.pathname === '/api/entry-routes') return json([route()])
    if (u.pathname === '/api/entry-routes/menu-route') return json(route())
    if (u.pathname === '/api/entry-routes/menu-route/funnel') return json({ click_count: 0, friend_add_count: 0, form_submission_count: 0, cv_count: 0 })
    if (u.pathname === '/api/analytics/ref/menu-fixture') return json({ friends: [] })
    if (u.pathname.includes('features/visibility')) return json({ features: {} })
    return json([])
  }))
})
afterEach(() => {
  cleanup()
  forgetStaffIdentity()
  expect(fixture.requests.filter(r => !['GET', 'HEAD'].includes(r.method))).toEqual([])
  vi.unstubAllGlobals()
})

async function openMenu(active: boolean, role: string) {
  const opener = await screen.findByRole('button', { name: 'この経路の操作', exact: true })
  await waitFor(() => expect(opener.getAttribute('aria-disabled')).not.toBe('true'))
  fireEvent.click(opener)
  const menu = await screen.findByRole('menu', { name: 'この経路の操作', exact: true })
  const labels = within(menu).getAllByRole('menuitem').map(item => item.getAttribute('title')).sort()
  expect(labels).toEqual([active ? '受付を止める' : '受付を再開する', '別リンクへ送る', ...(role === 'owner' || role === 'admin' ? ['削除する'] : [])].sort())
  return menu
}
const closeMenu = async () => {
  fireEvent.keyDown(document, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
}
const resume = async (menu: HTMLElement) => act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: '受付を再開する', exact: true })) })

const cases = ['owner', 'admin', 'staff', 'viewer'].flatMap(role => [true, false].map(active => ({ role, active })))
describe('経路の状態と「…」の項目', () => {
  it.each(cases)('$role active=$active で札と項目が一致する', async ({ role, active }) => {
    fixture.role = role
    fixture.active = active
    render(<Detail />)
    await screen.findByText(active ? '受付中' : '停止中', { exact: true })
    if (role === 'viewer') {
      await screen.findByText('閲覧のみで見ています。変えたい時はオーナーか管理者に頼んでください。', { exact: true })
      const opener = screen.getByRole('button', { name: 'この経路の操作', exact: true })
      expect(opener.getAttribute('aria-disabled')).toBe('true')
      fireEvent.click(opener)
      expect(screen.queryByRole('menu')).toBeNull()
    } else {
      await openMenu(active, role)
      await closeMenu()
    }
    expect(fixture.update).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('再開が成功すると札と項目が受付中へ戻る', async () => {
    fixture.active = false
    render(<Detail />)
    await resume(await openMenu(false, 'owner'))
    await screen.findByText('受付中', { exact: true })
    await openMenu(true, 'owner')
    expect(fixture.update).toHaveBeenCalledExactlyOnceWith('menu-route', { isActive: true, expectedUpdatedAt: '2026-10-31T03:00:00.000Z' })
  })

  it('再開が失敗すると停止中のまま、もう一度試せる', async () => {
    fixture.active = false
    fixture.update.mockRejectedValue(new Error('再開の確認用失敗'))
    render(<Detail />)
    await resume(await openMenu(false, 'owner'))
    expect(screen.getByText('停止中', { exact: true })).toBeTruthy()
    await openMenu(false, 'owner')
    expect(fixture.update).toHaveBeenCalledExactlyOnceWith('menu-route', { isActive: true, expectedUpdatedAt: '2026-10-31T03:00:00.000Z' })
  })
})

it.each(['owner', 'viewer'])('%s は保存ずみの末尾のURLをコピーでき、頭には「…」だけを置く', async role => {
  fixture.role = role
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  const { container } = render(<Detail />)
  const copy = await screen.findByRole('button', { name: 'URLをコピー', exact: true })
  expect([...container.querySelectorAll('[data-page-heading-actions] button')].map(button => button.getAttribute('aria-label'))).toEqual(['この経路の操作'])
  // 書きかけの末尾は、配る物へ混ぜない。
  if (role === 'owner') fireEvent.change(document.getElementById('route-slug')!, { target: { value: 'not-saved' } })
  fireEvent.click(copy)
  await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/r\/menu-slug$/)))
  fireEvent.click(screen.getByRole('button', { name: 'QRを保存', exact: true }))
  const dialog = await screen.findByRole('dialog')
  expect(dialog.querySelector('textarea')?.value).toMatch(/\/r\/menu-slug$/)
})
