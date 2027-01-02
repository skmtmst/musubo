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
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { clearCommonCaches } from '@/lib/common-caches'
import { isLineAccountEntryConfirmed, isLineAccountEntryReady, resolveLineAccountEntry } from '@/lib/line-account-entry'
import { isPreviousViewDenied } from '@/lib/previous-view-denied'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { accountStyleUpdated } from '@/hooks/use-account-style'

const staff = (over: Partial<StaffMember> = {}) => ({ id: 'staff-1', tenantId: 't-1', role: 'owner', permissionKeys: ['a', 'b'], ...over }) as StaffMember
const styleOf = (style: string) => ({ success: true, data: { style, styleSelected: true, version: 1 } })
const never = () => new Promise(() => {})
const open = (id = 'acc-1') => { account.selectedAccountId = id; return render(<LineAccountEntryGate accountId={id} previousHome><HomeDashboard /></LineAccountEntryGate>) }
const shown = () => screen.queryByText('業種の画面 restaurant')

/* 登録の状態を確かめた控えは30秒だけ使い回す。使えない控えの3つの形では、次に開いた時に必ず確かめ直す。 */
const expireEntry = {
  '控えが無い': async () => { await resolveLineAccountEntry('acc-2') },
  '控えの期限が切れた': async () => { const later = Date.now() + 30_000; vi.spyOn(Date, 'now').mockImplementation(() => later) },
  'ログインや保存で世代が変わった': async () => { clearApiReadCache() },
}
type EntryState = keyof typeof expireEntry
const unusableEntries = Object.keys(expireEntry) as EntryState[]

/** 1回ふつうに開き、確かめ終わった印を残してから閉じる。次は通信が返らない。entry が 'fresh' の時だけ、確かめた控えを使える形で残す。 */
async function openedBefore(entry: EntryState | 'fresh' = '控えの期限が切れた') {
  const view = open()
  await screen.findByText('業種の画面 restaurant')
  view.unmount()
  if (entry !== 'fresh') await expireEntry[entry]()
  expect(isLineAccountEntryConfirmed('acc-1')).toBe(entry === 'fresh')
  net.entry.mockClear()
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
afterEach(() => { cleanup(); vi.restoreAllMocks(); clearApiReadCache(); forgetStaffIdentity() })

it.each(unusableEntries)('%s時も、同じ本人が前に開けたアカウントは通信を待たずに前の業種の画面を組む。確かめ直し、確かめた印はまだ付けない', async (entry) => {
  await openedBefore(entry)
  open()
  expect(await screen.findByText('業種の画面 restaurant')).toBeTruthy()
  expect(net.entry).toHaveBeenCalledTimes(1)
  expect(isLineAccountEntryReady('acc-1')).toBe(false)
})

it('確かめたばかりの控えがある時は、確かめ直さずに開き、確かめた印も付ける。控えの期限は延びず、切れたら確かめ直す', async () => {
  await openedBefore('fresh')
  const view = open()
  expect(await screen.findByText('業種の画面 restaurant')).toBeTruthy()
  expect(net.entry).not.toHaveBeenCalled()
  expect(isLineAccountEntryReady('acc-1')).toBe(true)
  view.unmount()
  await expireEntry['控えの期限が切れた']()
  net.entry.mockRejectedValue(new ApiError(403, '権限がありません'))
  open()
  expect(await screen.findByText('登録を再開できませんでした')).toBeTruthy()
  expect(net.entry).toHaveBeenCalledTimes(1)
  expect(shown()).toBeNull()
})

it('確かめたばかりでも、ほかの口が権限なしを返した後は控えを使わず、確かめ直す', async () => {
  rememberStaffIdentity(staff({ id: 'denied-fresh' }))
  await openedBefore('fresh')
  net.style.mockRejectedValue(new ApiError(403, '権限がありません'))
  const view = open()
  await waitFor(() => expect(isPreviousViewDenied('acc-1')).toBe(true))
  view.unmount()
  net.entry.mockRejectedValue(new ApiError(403, '権限がありません'))
  open()
  expect(await screen.findByText('登録を再開できませんでした')).toBeTruthy()
  expect(net.entry).toHaveBeenCalledTimes(1)
})

it('先に始めた確認の「開いてよい」が、後の「権限なし」より遅れて届いても、控えに残さない', async () => {
  let late: (value: unknown) => void = () => {}
  net.entry.mockImplementationOnce(() => new Promise(resolve => { late = resolve })).mockRejectedValueOnce(new ApiError(403, '権限がありません'))
  const first = resolveLineAccountEntry('acc-1')
  expect(await resolveLineAccountEntry('acc-1')).toEqual({ destination: 'unavailable' })
  late({ success: true, data: { destination: 'dashboard', canResume: false } })
  await first
  expect(isLineAccountEntryConfirmed('acc-1')).toBe(false)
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

it.each(unusableEntries)('%s時に登録が途中へ戻っていたら登録へ送り、次からは前の画面を出さない', async (entry) => {
  await openedBefore(entry)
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

it.each(unusableEntries.flatMap(entry => (['entry', 'style'] as const).map(name => [name, entry] as const)))('%s が権限なしを返したら（%s時）、このアカウントの控えを全部捨て、次に開いても前の画面を出さない', async (name, entry) => {
  rememberStaffIdentity(staff({ id: `denied-${name}-${entry}` }))
  await openedBefore(entry)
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
