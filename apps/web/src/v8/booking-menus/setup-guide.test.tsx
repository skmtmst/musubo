// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import BookingSetupGuide from './setup-guide'
afterEach(cleanup)
it('3手順から既存のタブ変更口を使い、未完了時は畳まない', () => {
  const onSelect = vi.fn()
  render(<BookingSetupGuide tab="menus" ready={[false, false, false]} onSelect={onSelect} />)
  fireEvent.click(screen.getByRole('button', { name: /担当スタッフ/ }))
  expect(onSelect).toHaveBeenCalledWith('staff')
  fireEvent.click(screen.getByRole('button', { name: /受付枠/ }))
  expect(onSelect).toHaveBeenCalledWith('hours')
  expect(screen.queryByRole('button', { name: '手順を畳む' })).toBeNull()
})
it('3手順の設定がそろったら畳めて、あとから開き直せる', () => {
  render(<BookingSetupGuide tab="menus" ready={[true, true, true]} onSelect={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '手順を畳む' }))
  expect(screen.queryByRole('table', { name: '予約受付を始める3手順' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '手順を見る' }))
  expect(screen.getByRole('table', { name: '予約受付を始める3手順' })).toBeTruthy()
})
it('未取得の設定を済みにせず、確認中と伝える', () => {
  render(<BookingSetupGuide tab="menus" ready={[true, null, null]} onSelect={vi.fn()} />)
  expect(screen.getByText(/設定状況を確認しています/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: '手順を畳む' })).toBeNull()
})

it('取得失敗を確認中のままにしない', () => {
 render(<BookingSetupGuide tab="menus" ready={[null, null, null]} failed onSelect={vi.fn()} />)
 expect(screen.getByText(/設定状況を読み込めませんでした/)).toBeTruthy()
 expect(screen.queryByText('設定状況を確認しています。')).toBeNull()
 expect(screen.queryByText('0/3 済み')).toBeNull()
 expect(screen.getByText('— / 3（取得失敗）')).toBeTruthy()
})
