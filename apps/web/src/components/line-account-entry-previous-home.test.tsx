// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import type { StaffMember } from '@line-crm/shared'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/* 登録と業種の確認を待つ間に前回の画面を出すのは、同じ本人・同じ権限・同じアカウントの時だけ。 */
const net = vi.hoisted(() => ({ entry: vi.fn(), style: vi.fn() }))
const nav = vi.hoisted(() => ({ replace: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: nav.replace, push: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, lineAccounts: { ...actual.api.lineAccounts, accountEntry: net.entry } } }
})
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: { get: net.style } }))
const account = vi.hoisted(() => ({ loading: false, error: null, accounts: [{ id: 'acc-1' }, { id: 'acc-2' }], selectedAccountId: 'acc-1', refreshAccounts: vi.fn() }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => account }))
vi.mock('@/v8/dashboard/index', () => ({ DashboardV8: () => <div>共通の画面</div> }))
vi.mock('@/v8/style-dashboard/style-dashboard', () => ({ default: ({ style }: { style: string }) => <div>業種の画面 {style}</div> }))

import LineAccountEntryGate from './line-account-entry-gate'
import HomeDashboard from '@/v8/style-dashboard/home'
import { ApiError } from '@/lib/api/transport/errors'
import { clearCommonCaches } from '@/lib/common-caches'
import { isLineAccountEntryReady } from '@/lib/line-account-entry'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { accountStyleUpdated } from '@/hooks/use-account-style'

const staff = (over: Partial<StaffMember> = {}) => ({ id: 'staff-1', tenantId: 't-1', role: 'owner', permissionKeys: ['a', 'b'], ...over }) as StaffMember
const styleOf = (style: string) => ({ success: true, data: { style, styleSelected: true, version: 1 } })
const never = () => new Promise(() => {})
const open = (id = 'acc-1') => { account.selectedAccountId = id; return render(<LineAccountEntryGate accountId={id} previousHome><HomeDashboard /></LineAccountEntryGate>) }
const shown = () => screen.queryByText('業種の画面 restaurant')

/** 1回ふつうに開き、確かめ終わった印を残してから閉じる。次は通信が返らない。 */
async function openedBefore() {
  const view = open()
  await screen.findByText('業種の画面 restaurant')
  view.unmount()
  net.entry.mockImplementation(never)
  net.style.mockImplementation(never)
}

beforeEach(() => {
  localStorage.clear(); nav.replace.mockReset()
  account.selectedAccountId = 'acc-1'
  net.entry.mockReset().mockResolvedValue({ success: true, data: { destination: 'dashboard', canResume: false } })
  net.style.mockReset().mockImplementation(async () => styleOf('restaurant'))
  rememberStaffIdentity(staff())
})
afterEach(() => { cleanup(); forgetStaffIdentity() })

it('同じ本人が前に開けたアカウントは、通信を待たずに前の業種の画面を組む。確かめた印はまだ付けない', async () => {
  await openedBefore()
  open()
  expect(await screen.findByText('業種の画面 restaurant')).toBeTruthy()
  expect(isLineAccountEntryReady('acc-1')).toBe(false)
})

it('初めての端末では、確かめ終わるまで出さない', async () => {
  net.entry.mockImplementation(never)
  open()
  await act(async () => {})
  expect(shown()).toBeNull()
})

it.each([
  ['別の人', staff({ id: 'staff-2' })],
  ['別の会社', staff({ tenantId: 't-2' })],
  ['役割が変わった', staff({ role: 'staff' })],
  ['閲覧のみになった', staff({ readOnly: true })],
  ['任された機能が変わった', staff({ permissionKeys: ['a'] })],
  ['見られる店が変わった', staff({ accountScope: 'accounts', scopedLineAccountIds: ['acc-1'] })],
])('%s時は、前の画面を一度も出さない', async (_name, next) => {
  await openedBefore()
  rememberStaffIdentity(next)
  open()
  await act(async () => {})
  expect(shown()).toBeNull()
})

it('本人を確かめ終わるまで・別のアカウント・ログアウトの後は出さない', async () => {
  await openedBefore()
  forgetStaffIdentity()
  const unknown = open()
  await act(async () => {})
  expect(shown()).toBeNull()
  unknown.unmount()

  rememberStaffIdentity(staff())
  const other = open('acc-2')
  await act(async () => {})
  expect(shown()).toBeNull()
  other.unmount()

  clearCommonCaches()
  open()
  await act(async () => {})
  expect(shown()).toBeNull()
})

it('登録が途中に戻っていた時は登録へ送り、次からは前の画面を出さない', async () => {
  await openedBefore()
  net.entry.mockResolvedValue({ success: true, data: { destination: 'registration', canResume: true } })
  const view = open()
  await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/accounts/new?resume=acc-1'))
  view.unmount()
  net.entry.mockImplementation(never)
  open()
  await act(async () => {})
  expect(shown()).toBeNull()
})

it('開いたまま業種を変えた後の読み直しでは、前の業種の画面へ戻さない', async () => {
  await openedBefore()
  net.entry.mockResolvedValue({ success: true, data: { destination: 'dashboard', canResume: false } })
  net.style.mockImplementation(async () => styleOf('restaurant'))
  open()
  await waitFor(() => expect(isLineAccountEntryReady('acc-1')).toBe(true))
  net.style.mockImplementation(never)
  act(() => accountStyleUpdated('acc-1'))
  expect(shown()).toBeNull()
})

it.each(['entry', 'style'] as const)('%s が権限なしを返したら、このアカウントの控えを全部捨て、次に開いても前の画面を出さない', async (name) => {
  rememberStaffIdentity(staff({ id: `denied-${name}` }))
  await openedBefore()
  localStorage.setItem('lh:device-snapshot:dashboard:acc-1|x', '{}')
  localStorage.setItem('lh:device-snapshot:dashboard:acc-2|x', '{}')
  if (name === 'style') net.entry.mockResolvedValue({ success: true, data: { destination: 'dashboard', canResume: false } })
  net[name].mockRejectedValue(new ApiError(403, '権限がありません'))
  const view = open()
  await waitFor(() => expect(localStorage.getItem('lh:device-snapshot:dashboard:acc-1|x')).toBeNull())
  expect(localStorage.getItem('lh:device-snapshot:dashboard:acc-2|x')).toBe('{}')
  view.unmount()
  net.entry.mockImplementation(never)
  net.style.mockImplementation(never)
  open()
  await act(async () => {})
  expect(shown()).toBeNull()
})
