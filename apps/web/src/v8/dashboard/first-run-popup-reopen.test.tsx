// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { firstRunPopupDismissedKey, useFirstRunPopup } from './first-run-popup'
import { markSetupChipReopenPending, requestSetupChipReopen } from '@/v8/onboarding/public/setup-chip/index'

/* はじめの設定のポップアップは、閉じたあとも上の帯の札から開き直せる。 */
const summary = { steps: [], done: 2, total: 6 }
const optionsFor = (accountId: string | null, guidePhase = 'idle') => ({ accountId, canManage: true, summary, guidePhase }) as never
const PENDING = 'lh:v8:setup-chip-reopen-pending'
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear()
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

it('ガイドの案内中・一時停止中は、札を押しても重ねて開かない', () => {
  const { result } = renderHook(() => useFirstRunPopup(optionsFor('acc-a', 'paused')))
  act(() => { requestSetupChipReopen('acc-a') })
  expect(result.current.open).toBe(false)
})
