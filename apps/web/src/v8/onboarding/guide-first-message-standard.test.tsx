// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FirstMessageState } from '@/lib/first-message-api'

/*
  標準の店でも、はじめにやることの「最初の1通を受け取る」は、ダッシュボードの上の窓で受け取る。
  窓では送信先の本人確認・送信結果が分からない時の表示を保ち、閉じても札からはじめの設定へ移り、同じ段を再開できる。
*/

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), path: '/', style: 'standard' as string }))
const state = vi.hoisted(() => ({
  guide: { phase: 'active' as string, stepKey: 'firstMessage' as string | null, procedureIndex: 1, anchor: null, pausedAnchor: null, start: vi.fn(), startAt: vi.fn(), pause: vi.fn(), resume: vi.fn(), reset: vi.fn(), advanceProcedure: vi.fn() },
  summary: {
    steps: [
      { key: 'accounts', label: 'LINEアカウントをつなぐ', href: '/accounts', done: true },
      { key: 'attributes', label: '友だちの分け方を決める', href: '/tags?tab=tags', done: true },
      { key: 'friendAdd', label: '友だち追加時の配信を作る', href: '/friend-add-settings', done: true },
      { key: 'scenario', label: 'シナリオを作る', href: '/scenarios', done: true },
      { key: 'firstMessage', label: '最初の1通を受け取る', href: '/getting-started#first-message', done: false },
    ],
    done: 4,
    total: 5,
  },
  refresh: vi.fn(),
}))
const api = vi.hoisted(() => ({ status: vi.fn(), send: vi.fn(), identity: vi.fn() }))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: nav.push, replace: nav.replace }), usePathname: () => nav.path, useSearchParams: () => new URLSearchParams() }))
vi.mock('@/contexts/account-context', () => ({ useOptionalAccount: () => ({ selectedAccountId: 'account-1', selectedAccount: { name: '試験店' } }) }))
vi.mock('@/hooks/use-account-style', () => ({ ACCOUNT_STYLE_UPDATED: 'musubo:account-style-updated', useAccountStyle: () => ({ status: 'ready', data: { style: nav.style, styleSelected: true, version: 1 } }) }))
vi.mock('@/lib/staff-role', () => ({ canManageRole: (role: string | null) => role === 'owner', useStaffRole: () => 'owner' }))
vi.mock('@/lib/staff-identity-state', () => ({ readStaffIdentity: () => ({ id: 'staff-1' }) }))
vi.mock('@/lib/line-account-entry', () => ({ isLineAccountEntryReady: () => true, subscribeLineAccountEntry: () => () => {}, resolveLineAccountEntry: vi.fn() }))
vi.mock('@/lib/first-message-api', () => ({ firstMessageApi: api }))
vi.mock('@/lib/qr-image', () => ({ qrToDataURL: vi.fn(async () => 'data:image/png;base64,AAAA') }))
vi.mock('@/v8/dashboard/public/first-steps-model/index', () => ({
  useFirstSteps: () => ({
    status: 'ready', guide: state.guide, summary: state.summary, dismissed: false,
    refresh: state.refresh, reload: vi.fn(), markStale: vi.fn(), invalidate: vi.fn(),
  }),
}))
vi.mock('./guide-overlay', () => ({ GuideOverlay: ({ active }: { active: boolean }) => active ? <div data-testid="guide-overlay" /> : null }))

import { SetupChip } from '@/components/shell/setup-chip'
import { GuideHost } from './guide-host'

const message = (status: FirstMessageState['status'], overrides: Partial<FirstMessageState> = {}): FirstMessageState => ({
  status, accountName: '試験店', friendUrl: 'https://line.me/R/ti/p/%40fake', retryAt: null, verificationPending: false, ...overrides,
})

function Shell() {
  return <GuideHost><SetupChip /><p>ダッシュボード</p></GuideHost>
}

beforeEach(() => {
  nav.push.mockClear()
  nav.replace.mockClear()
  nav.path = '/'
  nav.style = 'standard'
  state.refresh.mockClear()
  state.guide = { ...state.guide, phase: 'active', stepKey: 'firstMessage', procedureIndex: 1 }
  state.guide.pause = vi.fn(() => { state.guide = { ...state.guide, phase: 'paused' } })
  state.guide.resume = vi.fn(() => { state.guide = { ...state.guide, phase: 'active' } })
  api.status.mockReset().mockResolvedValue(message('ready'))
  api.send.mockReset()
  api.identity.mockReset()
})
afterEach(() => { cleanup(); localStorage.clear() })

describe('標準の店の最初の1通', () => {
  it('ダッシュボードの上で窓が開き、案内のページへ移らない', async () => {
    render(<Shell />)
    const dialog = await screen.findByRole('dialog', { name: /最初の1通を受け取る/ })
    expect(dialog.textContent).toContain('5/5')
    expect(dialog.textContent).toContain('LINEアカウント')
    expect(dialog.textContent).not.toContain('お店のLINE')
    expect(screen.queryByTestId('guide-overlay')).toBeNull()
    expect(nav.push).not.toHaveBeenCalled()
    expect(nav.replace).not.toHaveBeenCalled()
  })

  it('別の画面で始めた時はダッシュボードへ移って窓を開く', () => {
    nav.path = '/friends'
    render(<Shell />)
    expect(nav.push).toHaveBeenCalledWith('/')
    expect(screen.queryByRole('dialog', { name: /最初の1通を受け取る/ })).toBeNull()
  })

  it('送信先の本人確認を窓の中で求め、確認が済むまでテスト送信しない', async () => {
    api.status.mockResolvedValueOnce(message('identity_required')).mockResolvedValue(message('identity_required', { verificationPending: true }))
    api.identity.mockResolvedValue({ verificationUrl: 'https://line.me/R/oaMessage/%40fake/?fake-code' })
    render(<Shell />)
    const dialog = await screen.findByRole('dialog', { name: /最初の1通を受け取る/ })
    expect(await screen.findByText('本人のLINEの確認が必要です')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '自分のLINEを確認' }))
    expect(await screen.findByRole('img', { name: '本人確認用のQRコード' })).toBeTruthy()
    expect(api.identity).toHaveBeenCalledWith('account-1')
    expect(api.send).not.toHaveBeenCalled()
    expect(dialog.isConnected).toBe(true)
  })

  it('送信結果が分からない時はその旨を出し、送り直さずに確かめられる', async () => {
    api.send.mockRejectedValue(new Error('connection closed'))
    render(<Shell />)
    fireEvent.click(await screen.findByRole('button', { name: '自分のLINEにテスト送信' }))
    expect(await screen.findByText('送信結果を確認できませんでした')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '送信結果を確認する' }))
    await waitFor(() => expect(api.status).toHaveBeenCalledTimes(2))
    expect(api.send).toHaveBeenCalledOnce()
  })

  it.each(['/', '/friends', '/settings'])('閉じたあとは%sの札からはじめの設定へ移り、同じ段を再開して窓へ戻れる', async from => {
    const view = render(<Shell />)
    const dialog = await screen.findByRole('dialog', { name: /最初の1通を受け取る/ })
    fireEvent.click(screen.getByRole('button', { name: 'あとで' }))
    expect(state.guide.pause).toHaveBeenCalledOnce()
    view.rerender(<Shell />)
    expect(dialog.isConnected).toBe(false)
    expect(screen.queryByRole('dialog', { name: /最初の1通を受け取る/ })).toBeNull()

    nav.path = from
    view.rerender(<Shell />)
    const chip = screen.getByRole('link', { name: 'はじめの設定 4/5。はじめの設定を開く' })
    expect(chip.getAttribute('href')).toBe('/getting-started')
    fireEvent.click(chip)
    expect(state.guide.resume).not.toHaveBeenCalled()
    expect(state.guide).toMatchObject({ phase: 'paused', stepKey: 'firstMessage', procedureIndex: 1 })
    expect(screen.queryByRole('dialog', { name: /最初の1通を受け取る/ })).toBeNull()

    nav.path = chip.getAttribute('href')!
    view.rerender(<Shell />)
    fireEvent.click(screen.getByRole('button', { name: 'はじめの設定 4/5。ガイドを再開する' }))
    expect(state.guide.resume).toHaveBeenCalledOnce()
    expect(state.guide).toMatchObject({ phase: 'active', stepKey: 'firstMessage', procedureIndex: 1 })
    view.rerender(<Shell />)
    await waitFor(() => expect(nav.push).toHaveBeenCalledExactlyOnceWith('/'))
    expect(screen.queryByRole('dialog', { name: /最初の1通を受け取る/ })).toBeNull()

    nav.path = '/'
    view.rerender(<Shell />)
    expect((await screen.findByRole('dialog', { name: /最初の1通を受け取る/ })).textContent).toContain('5/5')
    await act(async () => { await Promise.resolve() })
    expect(nav.push).toHaveBeenCalledExactlyOnceWith('/')
  })

  it('窓を出さない使い方では、今までどおり案内のページで受け取る', () => {
    nav.style = 'lesson'
    render(<Shell />)
    expect(screen.queryByRole('dialog', { name: /最初の1通を受け取る/ })).toBeNull()
    expect(nav.push).toHaveBeenCalledWith('/getting-started#first-message')
  })
})
