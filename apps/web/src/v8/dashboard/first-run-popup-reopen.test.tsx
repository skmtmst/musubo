// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FirstRunPopup, firstRunPopupDismissedKey, useFirstRunPopup } from './first-run-popup'
import { markSetupChipReopenPending, requestSetupChipReopen } from '@/v8/onboarding/public/setup-chip/index'
import { useSetupWizard } from '@/v8/onboarding/use-setup-wizard'
import type { StyleState } from '@/v8/onboarding/model'

const nav = vi.hoisted(() => ({ search: '', replace: vi.fn() }))
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(nav.search) }))
vi.mock('@/components/shared/list-navigation', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a>,
  useListNavigationRouter: () => ({ replace: nav.replace }),
}))
vi.mock('@/v8/onboarding/wizard', () => ({
  default: ({ onClose }: { onClose: (changed: boolean) => void }) => (
    <div role="dialog" aria-label="使い方のスタイルを選ぶ">
      <button type="button" onClick={() => onClose(false)}>スタイル窓を閉じる</button>
    </div>
  ),
}))

/* はじめの設定のポップアップは、閉じたあとも上の帯の札から開き直せる。 */
const summary = { steps: [], done: 2, total: 6 }
const optionsFor = (accountId: string | null, guidePhase = 'idle') => ({ accountId, canManage: true, summary, guidePhase }) as never
const PENDING = 'lh:v8:setup-chip-reopen-pending'
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear()
  nav.search = ''
  nav.replace.mockReset()
  for (const id of ['acc-a', 'acc-b']) localStorage.setItem(firstRunPopupDismissedKey(id), '1')
})
afterEach(cleanup)

it('一度閉じたポップアップを、ダッシュボードで札を押すと開き直し、閉じるとまた閉じる', () => {
  const { result } = renderHook(() => useFirstRunPopup(optionsFor('acc-a')))
  expect(result.current.open).toBe(false)
  act(() => { requestSetupChipReopen('acc-a') })
  expect(result.current.open).toBe(true)
  act(() => { result.current.close() })
  expect(result.current.open).toBe(false)
})

it('ダッシュボードで別の店の合図が来ても開かない', () => {
  const { result } = renderHook(() => useFirstRunPopup(optionsFor('acc-a')))
  act(() => { requestSetupChipReopen('acc-b') })
  expect(result.current.open).toBe(false)
})

it('ほかの画面で店 A の札を押して移った先が店 A なら開き、印は一度だけ使う', () => {
  markSetupChipReopenPending('acc-a')
  const first = renderHook(() => useFirstRunPopup(optionsFor('acc-a')))
  expect(first.result.current.open).toBe(true)
  expect(sessionStorage.getItem(PENDING)).toBeNull()
  first.unmount()
  const second = renderHook(() => useFirstRunPopup(optionsFor('acc-a')))
  expect(second.result.current.open).toBe(false)
})

it('店 A で札を押して、移った先が店 B なら開かない（印は消す）', () => {
  markSetupChipReopenPending('acc-a')
  const { result } = renderHook(() => useFirstRunPopup(optionsFor('acc-b')))
  expect(result.current.open).toBe(false)
  expect(sessionStorage.getItem(PENDING)).toBeNull()
})

it('店が決まるまで印を残して待ち、店 A に決まったら開く', () => {
  markSetupChipReopenPending('acc-a')
  const { result, rerender } = renderHook(({ accountId }) => useFirstRunPopup(optionsFor(accountId)), { initialProps: { accountId: null as string | null } })
  expect(result.current.open).toBe(false)
  expect(sessionStorage.getItem(PENDING)).toBe('acc-a')
  rerender({ accountId: 'acc-a' })
  expect(result.current.open).toBe(true)
  expect(sessionStorage.getItem(PENDING)).toBeNull()
})

it('ガイドの案内中・一時停止中・読み込み中は、初回でも札を押しても重ねて開かない', () => {
  localStorage.removeItem(firstRunPopupDismissedKey('acc-a'))
  for (const phase of ['paused', 'active', 'loading']) {
    const { result, unmount } = renderHook(() => useFirstRunPopup(optionsFor('acc-a', phase)))
    expect(result.current.open).toBe(false)
    act(() => { requestSetupChipReopen('acc-a') })
    expect(result.current.open).toBe(false)
    unmount()
  }
})

it('ダッシュボードでスタイル選択の窓を開いている間は「はじめの設定」を重ねず、閉じたあとに1枚だけ出す', async () => {
  localStorage.removeItem(firstRunPopupDismissedKey('acc-a'))
  nav.search = 'setup=0&setupReturn=dashboard'
  nav.replace.mockImplementation((href: string) => {
    nav.search = href.includes('?') ? href.split('?')[1] ?? '' : ''
  })
  const styleState: StyleState = { style: 'restaurant', styleSelected: true, version: 1, answers: {} }

  function DashboardDialogs({ loadedState, loadFailed }: { loadedState: StyleState | null; loadFailed?: boolean }) {
    const wizard = useSetupWizard('acc-a', loadedState, 'owner', () => {}, loadFailed)
    const popup = useFirstRunPopup({
      accountId: 'acc-a',
      canManage: true,
      summary: summary as never,
      guidePhase: wizard.dialog || wizard.open ? 'loading' : 'idle',
    })
    return (
      <>
        {popup.open ? <FirstRunPopup summary={summary as never} onStartGuide={() => {}} onClose={popup.close} /> : null}
        {wizard.dialog}
      </>
    )
  }

  // スタイル設定の応答待ちの間も「はじめの設定」を先に出さない
  const view = render(<DashboardDialogs loadedState={null} />)
  expect(screen.queryByRole('dialog', { name: 'はじめの設定を始めましょう' })).toBeNull()

  // 応答が失敗したら、出せないスタイルの窓のために「はじめの設定」を止め続けない
  view.rerender(<DashboardDialogs loadedState={null} loadFailed />)
  expect(screen.getByRole('dialog', { name: 'はじめの設定を始めましょう' })).toBeTruthy()

  // スタイル選択の窓が開いている間は、その1枚だけが出る
  view.rerender(<DashboardDialogs loadedState={styleState} />)
  expect(await screen.findByRole('dialog', { name: '使い方のスタイルを選ぶ' })).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: 'はじめの設定を始めましょう' })).toBeNull()
  expect(screen.getAllByRole('dialog')).toHaveLength(1)

  // スタイル選択の窓を閉じると「はじめの設定を始めましょう」が1枚だけ出る
  fireEvent.click(screen.getByRole('button', { name: 'スタイル窓を閉じる' }))
  view.rerender(<DashboardDialogs loadedState={styleState} />)
  expect(screen.queryByRole('dialog', { name: '使い方のスタイルを選ぶ' })).toBeNull()
  expect(screen.getByRole('dialog', { name: 'はじめの設定を始めましょう' })).toBeTruthy()
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
})
