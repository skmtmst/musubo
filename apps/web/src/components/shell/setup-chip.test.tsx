// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => ({ pathname: '/' }))
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }))
vi.mock('next/link', () => ({
  default: ({ children, prefetch, ...props }: React.ComponentProps<'a'> & { prefetch?: boolean | null }) => (
    <a {...props} data-prefetch-mode={String(prefetch)}>{children}</a>
  ),
}))

import { GuideSharedProvider, type SharedGuide } from '@/v8/onboarding/public/guide-shared/index'
import { SETUP_CHIP_REOPEN_EVENT } from '@/v8/onboarding/public/setup-chip/index'
import { SetupChip } from './setup-chip'

const makeGuide = (phase: SharedGuide['guide']['phase']): SharedGuide['guide'] => ({ phase, stepKey:null, procedureIndex:1, anchor:null, pausedAnchor:null, start:vi.fn(), pause:vi.fn(), resume:vi.fn(), reset:vi.fn(), advanceProcedure:vi.fn() })
const value = (done: number, total: number, dismissed: boolean | null, guide = makeGuide('idle')): SharedGuide => ({ guide, dismissed, summary: { steps:[], done, total }, setup: { accountId: 'acc-a' } as SharedGuide['setup'] })
beforeEach(() => { nav.pathname = '/'; sessionStorage.clear() })
afterEach(cleanup)

describe('開店準備の札', () => {
  it.each(['/', '/tags', '/friends', '/broadcasts', '/getting-started'])('%s の札からはじめの設定へ移り、ホームのポップアップを開き直さない', (pathname) => {
    nav.pathname = pathname
    const heard = vi.fn()
    try {
      window.addEventListener(SETUP_CHIP_REOPEN_EVENT, heard)
      render(<GuideSharedProvider value={value(2, 6, false)}><SetupChip /></GuideSharedProvider>)
      const chip = screen.getByRole('link', { name:'開店準備 2/6。開店準備を開く' })
      expect(chip.getAttribute('href')).toBe('/getting-started')
      expect(chip.getAttribute('data-prefetch-mode')).toBe('false')
      fireEvent.click(chip)
      expect(heard).not.toHaveBeenCalled()
      expect(sessionStorage.getItem('lh:v8:setup-chip-reopen-pending')).toBeNull()
    } finally { window.removeEventListener(SETUP_CHIP_REOPEN_EVENT, heard) }
  })
  it('別画面で一時停止中の札を押しても、その場で再開せずはじめの設定へ移る', () => {
    nav.pathname = '/friends'
    const guide = makeGuide('paused')
    render(<GuideSharedProvider value={value(2, 6, false, guide)}><SetupChip /></GuideSharedProvider>)
    const chip = screen.getByRole('link', { name:'開店準備 2/6。開店準備を開く' })
    expect(chip.getAttribute('href')).toBe('/getting-started')
    fireEvent.click(chip)
    expect(guide.resume).not.toHaveBeenCalled()
  })
  it('はじめの設定へ移った後は、同じ手順からガイドを再開する', () => {
    nav.pathname = '/getting-started'
    const guide = makeGuide('paused')
    render(<GuideSharedProvider value={value(2, 6, false, guide)}><SetupChip /></GuideSharedProvider>)
    fireEvent.click(screen.getByRole('button', { name:'開店準備 2/6。ガイドを再開する' }))
    expect(guide.resume).toHaveBeenCalledOnce()
  })
  it('ガイドの案内中は、押せない札にする', () => {
    render(<GuideSharedProvider value={value(2, 6, false, makeGuide('active'))}><SetupChip /></GuideSharedProvider>)
    expect(screen.getByText('開店準備 2/6')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
  })
  it.each([[6,6,false],[2,6,true],[2,6,null],[0,0,false]] as const)('完了・非表示・未取得の札を出さない', (done, total, dismissed) => {
    render(<GuideSharedProvider value={value(done, total, dismissed)}><SetupChip /></GuideSharedProvider>)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByText(/開店準備/)).toBeNull()
  })
  /*
    統括の画面は店をまたぐ所。選択中の店（保存値から戻ることがある）の札を出すと、
    押した先が店の「はじめの設定」になってしまう。どの状態の札も統括では出さない。
  */
  const refreshing = (state: 'refreshing' | 'failed') => ({ state, retry: vi.fn() })
  const hqStates: Array<[string, SharedGuide]> = [
    ['開ける札', value(2, 6, false)],
    ['案内中の札', value(2, 6, false, makeGuide('active'))],
    ['一時停止中の札', value(2, 6, false, makeGuide('paused'))],
    ['確認中の札', { ...value(2, 6, false), refresh: refreshing('refreshing') }],
    ['読み込めない札', { ...value(2, 6, false), refresh: refreshing('failed') }],
    ['一時停止中に確認中の札', { ...value(2, 6, false, makeGuide('paused')), refresh: refreshing('refreshing') }],
    ['はじめの設定の札', { ...value(2, 5, false), style: 'standard' }],
  ]
  it.each(['/hq', '/hq/templates', '/hq/templates/detail', '/hq/banners', '/hq/broadcasts', '/accounts/new'])('統括の画面 %s では、店の札をどの状態でも出さない', (pathname) => {
    nav.pathname = pathname
    for (const [, shared] of hqStates) {
      const view = render(<GuideSharedProvider value={shared}><SetupChip /></GuideSharedProvider>)
      expect(view.container.textContent).toBe('')
      expect(view.container.querySelector('[data-setup-chip]')).toBeNull()
      view.unmount()
    }
  })
  it('統括から店の画面へ戻ると、店の札がまた出る', () => {
    nav.pathname = '/hq/templates'
    const view = render(<GuideSharedProvider value={value(2, 6, false)}><SetupChip /></GuideSharedProvider>)
    expect(screen.queryByText(/開店準備/)).toBeNull()
    nav.pathname = '/templates'
    view.rerender(<GuideSharedProvider value={value(2, 6, false)}><SetupChip /></GuideSharedProvider>)
    expect(screen.getByRole('link', { name: '開店準備 2/6。開店準備を開く' }).getAttribute('href')).toBe('/getting-started')
    nav.pathname = '/hq'
    view.rerender(<GuideSharedProvider value={value(2, 6, false)}><SetupChip /></GuideSharedProvider>)
    expect(screen.queryByText(/開店準備/)).toBeNull()
  })
  it('標準では「はじめの設定」、飲食店とECでは「開店準備」を札に出す', () => {
    const view = render(<GuideSharedProvider value={{ ...value(2, 5, false), style: 'standard' }}><SetupChip /></GuideSharedProvider>)
    expect(screen.getByRole('link', { name: 'はじめの設定 2/5。はじめの設定を開く' })).toBeTruthy()
    expect(screen.queryByText(/開店準備/)).toBeNull()
    view.rerender(<GuideSharedProvider value={{ ...value(2, 8, false), style: 'restaurant' }}><SetupChip /></GuideSharedProvider>)
    expect(screen.getByRole('link', { name: '開店準備 2/8。開店準備を開く' })).toBeTruthy()
    view.rerender(<GuideSharedProvider value={{ ...value(2, 6, false), style: 'ec' }}><SetupChip /></GuideSharedProvider>)
    expect(screen.getByRole('link', { name: '開店準備 2/6。開店準備を開く' })).toBeTruthy()
  })
})

describe('もっと使いこなすの札（A08）', () => {
  const more = (style: 'restaurant' | 'salon', moreGuide: unknown): SharedGuide => ({ ...value(9, 9, true), style, setup: { accountId: 'acc-a', progress: { progress: { style, steps: {}, moreGuide } } } as unknown as SharedGuide['setup'] })
  const steps = [
    { key: 'friendAddUrl', label: '友だち追加URLを作る', href: '/inflow-links', done: true },
    { key: 'reviewRequest', label: '口コミのお願いを送る', href: '/restaurant-test/line-followup', done: false },
  ]
  it('はじめにやることが全部済んだ飲食店は、残りがある間だけ「もっと使いこなす」の札からダッシュボードのカードへ', () => {
    render(<GuideSharedProvider value={more('restaurant', steps)}><SetupChip /></GuideSharedProvider>)
    expect(screen.getByRole('link', { name: 'もっと使いこなす 1/2。ダッシュボードで開く' }).getAttribute('href')).toBe('/#more-guide')
  })
  it('全部済んだ店・飲食店でない店・読めなかった店には札を出さない', () => {
    const done = steps.map(step => ({ ...step, done: true }))
    for (const shared of [more('restaurant', done), more('salon', steps), more('restaurant', undefined)]) {
      const { container, unmount } = render(<GuideSharedProvider value={shared}><SetupChip /></GuideSharedProvider>)
      expect(container.textContent).toBe('')
      unmount()
    }
  })
})
