// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/* リッチメニューを選んだら、その場で公開まで行う（A02）。予約枠の後では案内しない。 */

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), path: '/', query: '' }))
const state = vi.hoisted(() => ({
  guide: { phase: 'active' as string, stepKey: 'richMenu' as string | null, procedureIndex: 1, anchor: null, pausedAnchor: null, start: vi.fn(), startAt: vi.fn(), pause: vi.fn(), resume: vi.fn(), reset: vi.fn(), advanceProcedure: vi.fn() },
  steps: [] as { key: string; label: string; href: string; done: boolean }[],
  published: false,
  draft: false,
  refresh: vi.fn(),
}))
const steps = (menuDone: boolean, slotsDone = true) => [
  { key: 'accounts', label: 'LINEアカウントをつなぐ', href: '/accounts', done: true },
  { key: 'scenario', label: '予約枠と在庫を設定する', href: '/restaurant-test/inventory', done: slotsDone },
  { key: 'richMenu', label: 'リッチメニューを選ぶ', href: '/?guide=richMenu', done: menuDone },
  { key: 'firstMessage', label: '最初の1通を受け取る', href: '/?guide=firstMessage', done: false },
]

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: nav.push, replace: nav.replace }), usePathname: () => nav.path, useSearchParams: () => new URLSearchParams(nav.query) }))
vi.mock('@/contexts/account-context', () => ({ useOptionalAccount: () => ({ selectedAccountId: 'account-1' }) }))
vi.mock('@/hooks/use-account-style', () => ({ ACCOUNT_STYLE_UPDATED: 'musubo:account-style-updated', useAccountStyle: () => ({ status: 'ready', stale: false, reload: vi.fn(), data: { style: 'restaurant', styleSelected: true, version: 1 } }) }))
vi.mock('@/lib/staff-role', () => ({ canManageRole: (role: string | null) => role === 'owner', useStaffRole: () => 'owner' }))
vi.mock('@/lib/staff-identity-state', () => ({ readStaffIdentity: () => ({ id: 'staff-1' }) }))
vi.mock('@/lib/line-account-entry', () => ({ isLineAccountEntryReady: () => true, subscribeLineAccountEntry: () => () => {}, resolveLineAccountEntry: vi.fn().mockResolvedValue({ destination: 'dashboard' }) }))
vi.mock('@/v8/dashboard/public/first-steps-model/index', () => ({
  useFirstSteps: () => ({
    status: 'ready', guide: state.guide, summary: { steps: state.steps, done: state.steps.filter(step => step.done).length, total: state.steps.length },
    dismissed: false, refresh: state.refresh, reload: vi.fn(), markStale: vi.fn(), invalidate: vi.fn(),
    progress: { richMenuPublished: state.published, richMenuDraft: state.draft },
  }),
}))
vi.mock('./guide-overlay', () => ({ GuideOverlay: ({ active }: { active: boolean }) => active ? <div data-testid="guide-overlay" /> : null }))
vi.mock('./guide-menu-picker', () => ({ GuideMenuPicker: ({ onSaved }: { onSaved: () => void }) => <button type="button" onClick={onSaved}>型を選んだ</button> }))
vi.mock('./guide-publish-menu', () => ({ GuidePublishMenu: ({ onLater, onPublished, onDone }: { onLater: () => void; onPublished: () => void; onDone: () => void }) => <div data-testid="publish-menu">
  <button type="button" onClick={onLater}>あとで</button><button type="button" onClick={onPublished}>公開する</button><button type="button" onClick={onDone}>次へ</button></div> }))

import { GuideHost } from './guide-host'

beforeEach(() => {
  vi.clearAllMocks()
  nav.path = '/'; nav.query = ''
  state.guide.phase = 'active'; state.guide.stepKey = 'richMenu'; state.guide.procedureIndex = 1
  state.published = false; state.draft = false
  state.steps = steps(false)
})
afterEach(cleanup)

it('まだ選んでいないときは型を選ぶ窓を出し、選ぶと次の手順へ進まずに公開の案内へ切り替える', async () => {
  render(<GuideHost><main /></GuideHost>)
  expect(screen.queryByTestId('publish-menu')).toBeNull()
  fireEvent.click(await screen.findByRole('button', { name: '型を選んだ' }))
  await waitFor(() => expect(screen.getByTestId('publish-menu')).toBeTruthy())
  expect(screen.queryByRole('button', { name: '型を選んだ' })).toBeNull()
  expect(state.guide.advanceProcedure).not.toHaveBeenCalled()
})

it('下書きだけがある店には型を選ぶ窓ではなく公開の確認を出し、［あとで］で次の手順へ進む', async () => {
  state.draft = true
  render(<GuideHost><main /></GuideHost>)
  fireEvent.click(await screen.findByRole('button', { name: 'あとで' }))
  expect(screen.queryByRole('button', { name: '型を選んだ' })).toBeNull()
  expect(state.guide.advanceProcedure).toHaveBeenCalledTimes(1)
  expect(nav.push).not.toHaveBeenCalled()
})

it('公開できたら数え直し、済みになっても窓を残して［次へ］で進む', async () => {
  state.draft = true
  const view = render(<GuideHost><main /></GuideHost>)
  fireEvent.click(await screen.findByRole('button', { name: '公開する' }))
  await waitFor(() => expect(state.refresh).toHaveBeenCalled())
  state.published = true; state.draft = false; state.steps = steps(true)
  view.rerender(<GuideHost><main /></GuideHost>)
  expect(screen.getByTestId('publish-menu')).toBeTruthy()
  expect(state.guide.advanceProcedure).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '次へ' }))
  expect(state.guide.advanceProcedure).toHaveBeenCalledTimes(1)
})

it('もう公開している店でも、型を選んだ直後は入れ替えの確認を出す', async () => {
  state.steps = steps(false)
  const view = render(<GuideHost><main /></GuideHost>)
  fireEvent.click(await screen.findByRole('button', { name: '型を選んだ' }))
  state.published = true; state.steps = steps(true)
  view.rerender(<GuideHost><main /></GuideHost>)
  await waitFor(() => expect(screen.getByTestId('publish-menu')).toBeTruthy())
  expect(state.guide.advanceProcedure).not.toHaveBeenCalled()
})

it('もう公開している店には公開の確認を出さず、次の手順へ進める', async () => {
  state.steps = steps(true)
  state.published = true
  render(<GuideHost><main /></GuideHost>)
  await waitFor(() => expect(state.guide.advanceProcedure).toHaveBeenCalled())
  expect(screen.queryByTestId('publish-menu')).toBeNull()
  expect(screen.queryByRole('button', { name: '型を選んだ' })).toBeNull()
})

it('予約枠と在庫の手順では、済んでも公開の案内を出さない', async () => {
  state.guide.stepKey = 'scenario'; state.guide.procedureIndex = 2
  nav.path = '/restaurant-test/inventory'
  render(<GuideHost><main /></GuideHost>)
  await waitFor(() => expect(screen.getByTestId('guide-overlay')).toBeTruthy())
  expect(screen.queryByTestId('publish-menu')).toBeNull()
})
