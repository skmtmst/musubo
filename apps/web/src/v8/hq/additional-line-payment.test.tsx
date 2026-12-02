// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { deferred } from '@/test-utils/race'
import AdditionalLinePayment from './additional-line-payment'

vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/api', () => ({ api: { lineAccounts: { get: vi.fn(async () => ({ success: false })) } } }))

afterEach(cleanup)

it('支払い状態を重複確認せず、保留中の照会があっても期限切れの操作を出す', async () => {
  const pending = deferred<void>()
  const refresh = vi.fn(() => pending.promise)
  const { rerender } = render(<AdditionalLinePayment state="waiting" onRefresh={refresh} />)
  fireEvent.click(screen.getByRole('button', { name: '状態を再確認' }))
  expect(screen.getByRole('heading', { name: 'お支払いを確認しています' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: '状態を再確認' })).toBeNull()
  expect(refresh).toHaveBeenCalledOnce()

  rerender(<AdditionalLinePayment state="expired" />)
  expect(screen.getByRole('heading', { name: 'お支払いの期限が切れました' })).toBeTruthy()
  expect(screen.getByRole('link', { name: '追加料金を確認する' }).getAttribute('href')).toBe('/hq/billing/line-addition')

  await act(async () => pending.resolve())
  expect(screen.getByRole('heading', { name: 'お支払いの期限が切れました' })).toBeTruthy()
})
