// @vitest-environment happy-dom
/* 来店スタンプのタブは、機能がオフと確かめられた店だけ出さない。確かめられない間は、オフとも0個とも言わない。 */
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({ tab: 'stamps', status: 'ready', on: true }))
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(`id=f-1&tab=${fx.tab}`), useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }), usePathname: () => '/friends/detail' }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [] }) }))
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({ status: fx.status, enabled: (key: string) => fx.status === 'ready' && (key !== 'visit_stamps' || fx.on) }) }))
vi.mock('./stamps-tab', () => ({ default: () => <div>見本のスタンプ</div> }))
vi.mock('./use-friend-store', () => ({ useFriendStore: () => ({ state: { status: 'ready', lineAccountId: 'acc-1' }, reload: vi.fn() }) }))
vi.mock('./use-friend-detail', () => ({ useFriendDetail: () => ({ loading: false, error: '', fields: [], values: {}, mileageStatus: 'ready', friend: { id: 'f-1', lineAccountId: 'acc-1', displayName: '見本', pictureUrl: null, createdAt: '2026-10-01T00:00:00.000Z', support: null, tags: [] } }) }))
vi.mock('./permissions', () => ({ useFriendDetailPermissions: () => ({ manage: true, editSupport: true, saveFields: true, canEditField: () => true, viewOnly: false }) }))
vi.mock('./dialogs', () => ({ useScenarioPicker: () => ({ dialog: null }), useSupportEditor: () => ({ dialog: null }) }))
vi.mock('@/lib/use-customer-deletion', () => ({ useCustomerDeletion: () => ({ target: null, busy: false, blocked: false, error: null, open: vi.fn(), close: vi.fn(), confirm: vi.fn() }) }))
import FriendDetailV8 from './detail'

const tabs = () => within(screen.getByRole('tablist', { name: '友だち詳細の中身' })).queryAllByRole('tab').map((tab) => tab.textContent)
afterEach(cleanup)

it('使っている店では、マイルの隣に出して中身を開く', () => {
  Object.assign(fx, { status: 'ready', on: true })
  render(<FriendDetailV8 />)
  expect(tabs()[tabs().indexOf('マイル') + 1]).toBe('来店スタンプ')
  expect(screen.getByText('見本のスタンプ')).toBeTruthy()
})

it('オフの店ではタブを出さず、直接開いても機能オフの案内だけを出す', () => {
  Object.assign(fx, { status: 'ready', on: false })
  render(<FriendDetailV8 />)
  expect(tabs()).not.toContain('来店スタンプ')
  expect(document.querySelector('[data-feature-disabled="visit_stamps"]')).toBeTruthy()
  expect(screen.queryByText('見本のスタンプ')).toBeNull()
})

it.each(['loading', 'error'])('機能の設定が %s の間は、オフの案内も中身も出さない', (status) => {
  Object.assign(fx, { status, on: true })
  render(<FriendDetailV8 />)
  expect(tabs()).toContain('来店スタンプ')
  expect(document.querySelector('[data-feature-disabled]')).toBeNull()
  expect(screen.queryByText('見本のスタンプ')).toBeNull()
})
