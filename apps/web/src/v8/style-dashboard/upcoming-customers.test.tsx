// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RestaurantReservation, RestaurantUpcomingCustomer } from '@/lib/restaurant-test-api'
import { reservation, tables } from '@/v8/restaurant/booking-kit/test-data'
import { UpcomingCustomers } from './upcoming-customers'

const api = vi.hoisted(() => ({ upcomingCustomers: vi.fn(), customerHistory: vi.fn(), attendance: vi.fn() }))
const view = vi.hoisted(() => ({ friends: true }))
vi.mock('@/lib/restaurant-test-api', async (original) => ({ ...await original<typeof import('@/lib/restaurant-test-api')>(), restaurantTestApi: api }))
vi.mock('@/lib/staff-role', async (original) => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'admin' }))
vi.mock('@/lib/staff-capability', async (original) => ({ ...await original<typeof import('@/lib/staff-capability')>(), canViewFeature: (key: string) => key !== '/friends' || view.friends }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

const row = (id: string, more: Partial<RestaurantReservation> = {}) => reservation(id, { customer_name: id, customer_phone: '090-1234-5678', line_uid: null, starts_at: '2099-01-02T09:00:00Z', ends_at: '2099-01-02T11:00:00Z', attendanceWarning: null, ...more })
const person = (reservations: RestaurantReservation[], more: Partial<RestaurantUpcomingCustomer> = {}): RestaurantUpcomingCustomer => ({ key: reservations[0].id, visitCount: 0, friend: null, reservations, ...more })
const answer = (items: RestaurantUpcomingCustomer[], more = {}) => ({ success: true, data: { items, total: items.length, reservationTotal: items.length, truncated: false, limit: 20, offset: 0, ...more } })
const props = { accountId: 'a', storeId: 'store-1', tables, courses: [], role: 'admin', canWrite: true, busy: false, revision: 0, onCancelReservation: vi.fn(), onEditReservation: vi.fn(), onReloadDashboard: vi.fn() }
const list = () => screen.findByRole('table', { name: '予約済みのお客さま' })
const lastQuery = () => api.upcomingCustomers.mock.lastCall![1]

beforeEach(() => {
  vi.clearAllMocks(); view.friends = true
  api.upcomingCustomers.mockResolvedValue(answer([person([row('甲')])]))
  api.customerHistory.mockResolvedValue({ success: true, data: { visitCount: 0, visits: [] } })
})
afterEach(cleanup)

describe('予約済みのお客さま', () => {
  it('1人1行で、初めて・常連・連絡先のない人を見分け、電話は予約台帳と同じ伏せ方で出す', async () => {
    api.upcomingCustomers.mockResolvedValue(answer([
      person([row('初回')]), person([row('二回')], { visitCount: 2 }), person([row('常連客')], { visitCount: 3 }),
      person([row('通りすがり', { customer_phone: null })], { visitCount: null }),
    ]))
    render(<UpcomingCustomers {...props} />)
    const rows = within(await list()).getAllByRole('row').slice(1)
    expect(rows.map(item => item.querySelector('[data-list-person-cell]')!.textContent)).toEqual([
      expect.stringContaining('初回初めて'), expect.stringContaining('二回来店2回'), expect.stringContaining('常連客常連・来店3回'), expect.stringContaining('通りすがり来店回数は不明'),
    ])
    expect(within(rows[0]).getByText('090-****-5678')).toBeTruthy()
    expect(within(rows[3]).queryByText(/090/)).toBeNull()
  })

  it('予約が2件以上ある人だけ開けて、残りの予約も全部見え、押すとその予約の詳細が開く', async () => {
    api.upcomingCustomers.mockResolvedValue(answer([person([row('甲-1', { customer_name: '甲' }), row('甲-2', { customer_name: '甲', guest_count: 7 }), row('甲-3', { customer_name: '甲', guest_count: 8 })]), person([row('乙')])]))
    render(<UpcomingCustomers {...props} />)
    const table = await list()
    expect(within(table).getAllByRole('button', { name: /を全部見る$/ })).toHaveLength(1)
    expect(within(table).queryByText('7名')).toBeNull()
    fireEvent.click(within(table).getByRole('button', { name: '甲の予約3件を全部見る' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(within(table).getByText('8名')).toBeTruthy()
    fireEvent.click(within(table).getByText('7名').closest('tr')!)
    const dialog = await screen.findByRole('dialog', { name: /^甲.*7名/ })
    await waitFor(() => expect(api.customerHistory).toHaveBeenLastCalledWith('a', 'store-1', { reservationId: '甲-2', excludeReservationId: '甲-2' }))
    fireEvent.click(within(dialog).getByRole('button', { name: /閉じる/ }))
    fireEvent.click(within(table).getByRole('button', { name: '甲の予約3件を閉じる' }))
    expect(within(table).queryByText('7名')).toBeNull()
  })

  it('友だちだけ友だちの詳細へ進め、友だちを見られない人には一覧への入口も出さない', async () => {
    api.upcomingCustomers.mockResolvedValue(answer([person([row('友だち')], { friend: { id: 'f 1', pictureUrl: 'https://example.test/p.png' } }), person([row('電話の人')])]))
    const screenView = render(<UpcomingCustomers {...props} />)
    const table = await list()
    expect(table.querySelectorAll('img')).toHaveLength(1)
    fireEvent.click(within(table).getByRole('button', { name: '友だちのその他操作' }))
    expect((await screen.findByRole('menuitem', { name: '友だちの詳細を見る' })).getAttribute('href')).toBe('/friends/detail?id=f%201')
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    fireEvent.click(within(table).getByRole('button', { name: '電話の人のその他操作' }))
    await waitFor(() => expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['予約の詳細を見る']))
    expect(screen.getByRole('link', { name: '友だち一覧を見る →' }).getAttribute('href')).toBe('/friends')
    view.friends = false
    screenView.rerender(<UpcomingCustomers {...props} revision={1} />)
    expect(screen.queryByRole('link', { name: '友だち一覧を見る →' })).toBeNull()
  })

  it('期間と検索は先頭のページから読み直し、0件の時は条件を外せる', async () => {
    api.upcomingCustomers.mockResolvedValue(answer([person([row('甲')])], { total: 45 }))
    render(<UpcomingCustomers {...props} />)
    await list()
    expect(lastQuery()).toEqual({ storeId: 'store-1', period: 'all', search: '', limit: 20, offset: 0 })
    fireEvent.click(screen.getByRole('button', { name: '次のページ' }))
    await waitFor(() => expect(lastQuery()).toMatchObject({ offset: 20 }))
    await list()
    fireEvent.click(screen.getByRole('button', { name: '1週間' }))
    await waitFor(() => expect(lastQuery()).toMatchObject({ period: 'week', offset: 0 }))
    api.upcomingCustomers.mockResolvedValue(answer([]))
    fireEvent.change(screen.getByPlaceholderText('名前・電話番号で探す'), { target: { value: ' 山田 ' } })
    await waitFor(() => expect(lastQuery()).toMatchObject({ search: '山田', period: 'week', offset: 0 }))
    fireEvent.click(await screen.findByRole('button', { name: '条件を外す' }))
    await waitFor(() => expect(lastQuery()).toMatchObject({ search: '', period: 'all' }))
    expect(await screen.findByText('これからの予約はまだありません')).toBeTruthy()
  })

  it('失敗を0件にせず読み直せ、条件を変えた時は前の条件の人を残さない', async () => {
    api.upcomingCustomers.mockRejectedValueOnce(new Error('offline'))
    render(<UpcomingCustomers {...props} />)
    expect(await screen.findByText('予約済みのお客さまを読み込めませんでした')).toBeTruthy()
    expect(screen.queryByText('これからの予約はまだありません')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
    expect(within(await list()).getByRole('button', { name: '甲' })).toBeTruthy()
    let finish!: (value: unknown) => void
    api.upcomingCustomers.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    fireEvent.click(screen.getByRole('button', { name: '今日' }))
    expect(screen.queryByRole('button', { name: '甲' })).toBeNull()
    finish(answer([person([row('乙')])]))
    expect(within(await list()).getByRole('button', { name: '乙' })).toBeTruthy()
  })

  it('同じ条件の読み直しに失敗したら、見ていた一覧を残して知らせる', async () => {
    const screenView = render(<UpcomingCustomers {...props} />)
    await list()
    api.upcomingCustomers.mockRejectedValueOnce(new Error('offline'))
    screenView.rerender(<UpcomingCustomers {...props} revision={1} />)
    expect(await screen.findByText('最新の予約を読み込めませんでした。')).toBeTruthy()
    expect(screen.getByRole('button', { name: '甲' })).toBeTruthy()
  })

  it('閲覧のみの人は詳細を開けても変えられず、番号から探せるとは案内しない', async () => {
    render(<UpcomingCustomers {...props} role="viewer" canWrite={false} />)
    fireEvent.click(within(await list()).getByRole('button', { name: '甲' }))
    const dialog = await screen.findByRole('dialog', { name: /^甲.*2名/ })
    for (const button of within(dialog).queryAllByRole('button', { name: /来店|変更|取り消/ })) fireEvent.click(button)
    expect(api.attendance).not.toHaveBeenCalled()
    expect(props.onEditReservation).not.toHaveBeenCalled()
    expect(props.onCancelReservation).not.toHaveBeenCalled()
    expect(screen.getByPlaceholderText('名前で探す')).toBeTruthy()
  })
})
