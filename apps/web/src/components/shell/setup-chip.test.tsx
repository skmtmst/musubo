// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => ({ pathname: '/' }))
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }))

import { GuideSharedProvider, type SharedGuide } from '@/v8/onboarding/public/guide-shared/index'
import { SETUP_CHIP_REOPEN_EVENT } from '@/v8/onboarding/public/setup-chip/index'
import { SetupChip } from './setup-chip'

const makeGuide = (phase: SharedGuide['guide']['phase']): SharedGuide['guide'] => ({ phase, stepKey:null, procedureIndex:1, anchor:null, pausedAnchor:null, start:vi.fn(), pause:vi.fn(), resume:vi.fn(), reset:vi.fn(), advanceProcedure:vi.fn() })
const value = (done: number, total: number, dismissed: boolean | null, guide = makeGuide('idle')): SharedGuide => ({ guide, dismissed, summary: { steps:[], done, total }, setup: { accountId: 'acc-a' } as SharedGuide['setup'] })
beforeEach(() => { nav.pathname = '/'; sessionStorage.clear() })
afterEach(cleanup)

/* 札を押すと開店準備のポップアップを開き直す。全画面で同じ動き。 */
describe('開店準備の札', () => {
  it('ダッシュボードで押すと、その場でポップアップを開き直す合図を（今の店の ID 付きで）出す', () => {
    const heard = vi.fn((event: Event) => (event as CustomEvent<{ accountId: string | null }>).detail?.accountId)
    try {
      window.addEventListener(SETUP_CHIP_REOPEN_EVENT, heard)
      render(<GuideSharedProvider value={value(2, 6, false)}><SetupChip /></GuideSharedProvider>)
      const chip = screen.getByRole('link', { name:'開店準備 2/6。開店準備を開く' })
      /* その場で開き直すので、画面は移らない（リンクの既定の動きを止める）。 */
      expect(fireEvent.click(chip)).toBe(false)
      expect(heard).toHaveBeenCalledOnce()
      expect(heard.mock.results[0]?.value).toBe('acc-a')
      expect(sessionStorage.getItem('lh:v8:setup-chip-reopen-pending')).toBeNull()
    } finally { window.removeEventListener(SETUP_CHIP_REOPEN_EVENT, heard) }
  })
  it('ほかの画面で押すと、開き直す印を残してダッシュボードへ移る（はじめの設定の画面へは移らない）', () => {
    nav.pathname = '/broadcasts'
    render(<GuideSharedProvider value={value(2, 6, false)}><SetupChip /></GuideSharedProvider>)
    const chip = screen.getByRole('link', { name:'開店準備 2/6。開店準備を開く' })
    expect(chip.getAttribute('href')).toBe('/')
    fireEvent.click(chip)
    expect(sessionStorage.getItem('lh:v8:setup-chip-reopen-pending')).toBe('acc-a')
  })
  it('ガイドの一時停止中は、押すと同じ手順からガイドを再開する', () => {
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
