// @vitest-environment happy-dom
/* ポスターに載せる店の名前は、その経路の店だけ。登録した直後も、窓の中で経路を替えた後も同じ。 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: null, loading: false,
  accounts: [{ id: 'shibuya', name: '渋谷店' }, { id: 'shinjuku', name: '新宿店' }] }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/lib/qr-image', () => ({ qrToDataURL: async () => 'data:image/png;base64,qr' }))
vi.mock('@/components/shared/entity-select', () => import('@/test-utils/entity-select-mock'))
vi.mock('./poster-dialog', () => ({ default: ({ shopName }: { shopName: string }) => <output aria-label="ポスターの店の名前">{shopName || '（なし）'}</output> }))
const route = (id: string, name: string, lineAccountId: string | null) => ({ id, refCode: id, urlSlug: id, genre: null, name, tagId: null, scenarioId: null,
  redirectUrl: null, poolId: null, introTemplateId: null, runAccountFriendAddScenarios: true, isActive: true, lineAccountId, createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z' })
const saved = vi.hoisted(() => ({ route: null as unknown }))
vi.mock('./register-route-dialog', () => ({ default: ({ onSaved }: { onSaved: (route: unknown) => void }) => <button type="button" onClick={() => onSaved(saved.route)}>登録を終える</button> }))
import InflowList from './list'
import QrDialog from './qr-dialog'

const routes = [route('front', '渋谷の店頭', 'shibuya'), route('counter', '新宿のレジ横', 'shinjuku')]
beforeEach(() => {
  forgetStaffIdentity()
  document.documentElement.dataset.theme = 'v8'
  window.history.replaceState(null, '', '/inflow-links')
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), 'http://worker.test')
    const data = pathname === '/api/entry-routes' ? routes
      : pathname === '/api/analytics/ref-summary' ? { routes: [{ refCode: 'mail-sign', name: 'メール署名', friendCount: 3, clickCount: 9, latestAt: null }], totalFriends: 3, friendsWithRef: 3, friendsWithoutRef: 0 } : []
    return new Response(JSON.stringify({ success: true, data }), { headers: { 'Content-Type': 'application/json' } })
  })
})
afterEach(() => { cleanup(); forgetStaffIdentity(); vi.unstubAllGlobals(); document.documentElement.removeAttribute('data-theme') })

const shopOnPoster = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'ポスターを作る' }))
  return (await screen.findByLabelText('ポスターの店の名前')).textContent
}

it('流入を登録した直後の QR の窓からでも、その店の名前が載る', async () => {
  saved.route = route('mail-sign', 'メール署名', 'shinjuku')
  render(<InflowList />)
  fireEvent.click(await screen.findByRole('button', { name: '登録する' }))
  fireEvent.click(await screen.findByRole('button', { name: '登録を終える' }))
  expect(await shopOnPoster()).toBe('新宿店')
})

it('窓の中で別の店の経路に替えると、替えた先の店の名前になる', async () => {
  render(<InflowList />)
  fireEvent.click(await screen.findByRole('button', { name: '「渋谷の店頭」の操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'QRコードを見る' }))
  const picker = await screen.findByRole('combobox', { name: '流入経路' })
  fireEvent.change(picker, { target: { value: 'counter' } })
  await waitFor(() => expect((screen.getByRole('combobox', { name: '流入経路' }) as HTMLSelectElement).value).toBe('counter'))
  expect(await shopOnPoster()).toBe('新宿店')
})

it('替えた先の店の名前が分からない時は、前の店の名前を使わない', async () => {
  render(<QrDialog route={{ ...routes[0], shopName: '渋谷店' }} routes={routes} onClose={() => {}} />)
  fireEvent.change(await screen.findByRole('combobox', { name: '流入経路' }), { target: { value: 'counter' } })
  expect(await shopOnPoster()).toBe('（なし）')
})
