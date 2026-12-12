// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ get: vi.fn(), account: 'a' as string | null }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: state.account }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/api', () => ({ bookingApi: { getSalesSummary: state.get } }))
import BookingSalesPage from './page'
afterEach(() => { cleanup(); vi.clearAllMocks(); state.account = 'a' })
const data = { total: { revenue: 1000, bookings: 1, cancelRate: 0, noshowRate: 0, noshow: 0 }, previous: { revenue: 0, bookings: 0, cancelRate: 0, noshowRate: 0 }, menus: [], weekdays: [], revenueSource: 'menu' }
it.each(['reject', 'failure'])('集計失敗 %s でも題と期間を保ち、選んだ期間を再試行できる', async mode => {
  if (mode === 'reject') state.get.mockRejectedValueOnce(new Error('offline'))
  else state.get.mockResolvedValueOnce({ success: false, error: 'unavailable' })
  state.get.mockResolvedValue({ success: true, data })
  render(<BookingSalesPage />)
  expect(await screen.findByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: '予約からの売上' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '今週' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
  await waitFor(() => expect(state.get).toHaveBeenCalledTimes(2))
  expect(await screen.findByText('¥1,000')).toBeTruthy()
})

it('店舗を替えたら前の金額と明細を消し、前の遅い応答を捨てる', async () => {
  let resolveB!: (value: unknown) => void
  state.get.mockResolvedValueOnce({ success: true, data })
  const view = render(<BookingSalesPage />)
  fireEvent.click(await screen.findByRole('button', { name: /売上（確定した予約）/ }))
  state.get.mockImplementationOnce(() => new Promise(resolve => { resolveB = resolve }))
  state.account = 'b'; view.rerender(<BookingSalesPage />)
  expect(screen.queryByText('¥1,000')).toBeNull()
  expect(screen.queryByRole('heading', { name: 'メニュー別の売上' })).toBeNull()
  state.get.mockResolvedValueOnce({ success: true, data: { ...data, total: { ...data.total, revenue: 3000 } } })
  state.account = 'c'; view.rerender(<BookingSalesPage />)
  expect(await screen.findByText('¥3,000')).toBeTruthy()
  resolveB({ success: true, data: { ...data, total: { ...data.total, revenue: 2000 } } })
  await waitFor(() => expect(screen.queryByText('¥2,000')).toBeNull())
})

it('今週へ切り替えた後の再試行も同じ期間を問い合わせる', async () => {
  state.get.mockResolvedValueOnce({ success: true, data })
  render(<BookingSalesPage />)
  await screen.findByText('¥1,000')
  state.get.mockRejectedValueOnce(new Error('offline'))
  fireEvent.click(screen.getByRole('button', { name: '今週' }))
  const retry = await screen.findByRole('button', { name: 'もう一度読み込む' })
  const args = state.get.mock.calls[1]
  state.get.mockResolvedValueOnce({ success: true, data })
  fireEvent.click(retry)
  await screen.findByText('¥1,000')
  expect(state.get.mock.calls[2]).toEqual(args)
})
