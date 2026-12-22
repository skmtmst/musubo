// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ViewDrawer } from './settings-panels'

afterEach(cleanup)
const base = { open: true, industry: 'restaurant' as const, busy: false, onClose: () => {}, onSave: () => {}, onReset: () => {}, onChangeStyle: () => {} }

it('表示の設定を読み込む間は、空の窓ではなく読めた後と同じ並びの形で待つ（12/21 健太の点検 2 番）', async () => {
  render(<ViewDrawer {...base} layout={null} />)
  const waiting = await screen.findByLabelText('表示の設定を読み込んでいます')
  expect(waiting.getAttribute('aria-busy')).toBe('true')
  expect(waiting.textContent).toContain('数の帯')
  expect(waiting.textContent).toContain('カード')
  expect((screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement).disabled).toBe(true)
})

it('読み込めなかったときは理由と「読み直す」を出す', () => {
  const onRetry = vi.fn()
  render(<ViewDrawer {...base} layout={null} failed onRetry={onRetry} />)
  expect(screen.getByText('表示の設定を読み込めませんでした。読み直してください。')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '読み直す' }))
  expect(onRetry).toHaveBeenCalledTimes(1)
})
