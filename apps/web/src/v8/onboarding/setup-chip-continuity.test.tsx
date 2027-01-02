// @vitest-environment happy-dom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountStyle } from '@line-crm/shared'

/*
  画面を直接開いた時、一度出した「はじめの設定」の札を、新しい数が届くまで消さない。
  答えの届く順を変えながら、画面の移り変わりを1つずつ記録して確かめる。
*/
const nav = vi.hoisted(() => ({ accountId: 'acc-1', role: 'owner' }))
const net = vi.hoisted(() => ({ steps: vi.fn(), style: vi.fn(), progress: vi.fn(), store: vi.fn(), guide: vi.fn() }))

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: nav.accountId, loading: false }),
  useOptionalAccount: () => ({ selectedAccountId: nav.accountId, selectedAccount: { basicId: '@test' }, refreshAccounts: vi.fn() }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => nav.role,
  useStaffIdentity: () => ({ id: 'staff-1', role: nav.role, readOnly: nav.role === 'viewer' }),
}))
vi.mock('@/lib/staff-identity-state', async (original) => ({
  ...await original<typeof import('@/lib/staff-identity-state')>(),
  readStaffIdentity: () => ({ id: 'staff-1', role: nav.role }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, gettingStarted: { ...actual.api.gettingStarted, get: net.steps, guide: { ...actual.api.gettingStarted.guide, get: net.guide, save: vi.fn() } } } }
})
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: { get: net.style } }))
vi.mock('@/lib/restaurant-selected-store', () => ({ readSelectedRestaurantStore: net.store }))
vi.mock('./style-setup-progress', async (original) => ({
  ...await original<typeof import('./style-setup-progress')>(), loadStyleSetupProgress: net.progress,
}))

import { SetupChip } from '@/components/shell/setup-chip'
import { markLineAccountEntryReady } from '@/lib/line-account-entry'
import { GuideHost } from './guide-host'
import { unknownStyleSetupProgress } from './style-setup-progress'

const keys = ['accounts', 'featureSet', 'attributes', 'friendAdd', 'scenario', 'firstMessage']
const stepsAnswer = (dismissed = false) => ({ success: true, data: { dismissed, steps: keys.map((key, index) => ({ key, state: index < 2 ? 'done' : 'todo', href: `/${key}`, reason: null })) } })
const answers = (style: AccountStyle) => ({
  steps: stepsAnswer(),
  style: { success: true, data: { style, styleSelected: true, version: 1 } },
  progress: { ...unknownStyleSetupProgress(style), readFailed: false },
})
type Step = keyof ReturnType<typeof answers>
const Shell = () => <GuideHost><SetupChip /><main>作業画面</main></GuideHost>
const chip = () => document.querySelector('[data-setup-chip]')
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
let clearEntries: Array<() => void> = []
let observer: MutationObserver | null = null

/** 画面が変わるたびに札の形を記録する。無い時は null。 */
function record() {
  const seen: Array<string | null> = []
  const note = () => { const now = chip()?.getAttribute('data-setup-chip') ?? null; if (!seen.length || seen.at(-1) !== now) seen.push(now) }
  observer = new MutationObserver(note)
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
  return seen
}

function hold() {
  const release = {} as Record<Step, (value: unknown) => void>
  for (const key of ['steps', 'style', 'progress'] as const) net[key].mockImplementation(() => new Promise(resolve => { release[key] = resolve }))
  return async (key: Step, value: unknown) => { await waitFor(() => expect(release[key]).toBeTruthy()); await act(async () => { release[key](value) }); await settle() }
}

/** 一度最後まで読み、端末の控えだけを残してタブを開き直す。 */
async function openedBefore(style: AccountStyle) {
  const ready = answers(style)
  for (const key of ['steps', 'style', 'progress'] as const) net[key].mockResolvedValue(ready[key])
  render(<Shell />)
  await waitFor(() => expect(chip()?.getAttribute('data-setup-chip')).toBe('open'))
  await settle()
  cleanup(); window.sessionStorage.clear()
}

beforeEach(() => {
  window.localStorage.clear(); window.sessionStorage.clear()
  nav.accountId = 'acc-1'; nav.role = 'owner'
  clearEntries = [markLineAccountEntryReady('acc-1')]
  net.guide.mockResolvedValue({ success: true, data: { phase: 'idle', stepKey: null, procedureIndex: 1 } })
  net.store.mockResolvedValue({ success: true, data: { selectedStore: { id: 'store-1' } } })
})
afterEach(() => { observer?.disconnect(); cleanup(); for (const clear of clearEntries) clear() })

const orders: Step[][] = [['steps', 'style', 'progress'], ['style', 'steps', 'progress'], ['style', 'progress', 'steps']]
for (const style of ['standard', 'salon', 'restaurant'] as const) {
  for (const order of orders) {
    it(`${style}：${order.join('→')}の順に届いても、前回の札を消さずに新しい数へ変える`, async () => {
      await openedBefore(style)
      const answer = hold(), ready = answers(style)
      const seen = record()
      render(<Shell />)
      await waitFor(() => expect(chip()?.getAttribute('data-setup-chip')).toBe('previous'))
      for (const key of order) await answer(key, ready[key])
      await waitFor(() => expect(chip()?.getAttribute('data-setup-chip')).toBe('open'))
      expect(seen.slice(seen.indexOf('previous'))).toEqual(['previous', 'open'])
    })
  }
}

it('業種を待つ間でも、閉じた人・業種を読めない時には前回の数を出し続けない', async () => {
  for (const end of ['dismissed', 'styleError'] as const) {
    window.localStorage.clear()
    await openedBefore('salon')
    const answer = hold()
    if (end === 'styleError') { window.localStorage.removeItem('musubo:account-style:acc-1'); net.style.mockRejectedValue(new Error('offline')) }
    render(<Shell />)
    await answer('steps', stepsAnswer(end === 'dismissed'))
    await waitFor(() => expect(chip()).toBeNull())
    cleanup()
  }
})

it('業種を待つ間に、別の店・閲覧のみの人へ前回の数を出さない', async () => {
  await openedBefore('salon')
  for (const change of [() => { nav.accountId = 'acc-2' }, () => { nav.accountId = 'acc-1'; nav.role = 'viewer' }]) {
    change(); hold(); clearEntries.push(markLineAccountEntryReady(nav.accountId))
    net.steps.mockResolvedValue(stepsAnswer())
    const seen = record()
    render(<Shell />)
    await settle(); await settle()
    expect(seen.filter(Boolean)).toEqual([])
    observer?.disconnect(); cleanup()
  }
})
