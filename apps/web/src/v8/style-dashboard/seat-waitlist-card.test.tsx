// @vitest-environment happy-dom
/* ダッシュボードの「今日の確認」の席のキャンセル待ち：人数の札・待っている人の行・［空きを知らせる］・「…」・すべて見る・失敗・0人・書けない人。 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StyleSchedule, StyleSnapshot } from '@line-crm/shared'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:9'
})

const fx = vi.hoisted(() => ({ listSeatWaitlist: vi.fn(), cancelSeatWaitlist: vi.fn(), toast: vi.fn() }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: { listSeatWaitlist: fx.listSeatWaitlist, cancelSeatWaitlist: fx.cancelSeatWaitlist } }))
vi.mock('@/lib/staff-role', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/staff-role')>(), useStaffIdentity: () => ({ id: 'staff-a' }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))
vi.mock('next/link', () => ({ default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a> }))
vi.mock('@/components/shared/toast', async (importOriginal) => ({ ...await importOriginal<typeof import('@/components/shared/toast')>(), notifyToast: fx.toast }))

import type { SeatWaitlistEntry } from '@/lib/restaurant-test-api'
import { SEAT_WAITLIST_NOTIFY_UNAVAILABLE, useSeatWaitlistToday } from '@/v8/restaurant/seat-waitlist/public/today/index'
import { toToday } from './adapter'
import { withSeatWaitlist } from './seat-waitlist-card'
import { TodayCheck, todayCheckBadgeText } from './today-check'

const day = '2026-10-01'
const now = new Date('2026-10-01T05:00:00Z') // 日本時間 14:00
const snapshot = { style: 'restaurant', asOf: now.toISOString(), timeZone: 'Asia/Tokyo', from: `${day}T00:00:00+09:00`, to: '2026-10-02T00:00:00+09:00', dateBasis: 'visit', range: 'today', metrics: {}, previous: {}, items: [], newBookings: [], resultId: 'qa' } as unknown as StyleSnapshot
const schedule = { style: 'restaurant', asOf: now.toISOString(), timeZone: 'Asia/Tokyo', range: 'today', display: 'list', calendarView: 'day', from: snapshot.from, to: snapshot.to, columns: [], entries: [], days: [], closures: [], availability: { status: 'available', reason: null, resources: [], slots: [], closedDates: [] } } as unknown as StyleSchedule
const sideCards = () => toToday('restaurant', snapshot, schedule, day, 'today', now).side

const entry = (id: string, status: SeatWaitlistEntry['status'], startsAt: string, extra: Partial<SeatWaitlistEntry> = {}): SeatWaitlistEntry => ({
  id, store_id: 'fixture-store', starts_at: startsAt, guest_count: 2, customer_name: `見本 ${id}`, status, hold_minutes: 30,
  table_id: null, invited_at: null, hold_expires_at: null, notified_at: null, created_at: '2026-10-01T00:00:00Z', confirmation_revision: 2, ...extra,
})
const WAITING = [
  entry('41', 'waiting', '2026-10-01T10:00:00Z'),
  entry('42', 'invited', '2026-10-01T10:30:00Z', { guest_count: 4, hold_expires_at: '2026-10-01T05:10:00Z' }),
  entry('43', 'waiting', '2026-10-01T11:00:00Z'),
]
let rows = WAITING
const serve = () => fx.listSeatWaitlist.mockImplementation((_account: string, params: { status?: string }) => Promise.resolve({ success: true, data: { waitlist: rows.filter((row) => row.status === params.status) } }))
/** 「今日の確認」は待っています・知らせた の2つを読む。 */
const LOAD = 2

function Harness({ enabled = true, onPreparing = () => {} }: { enabled?: boolean; onPreparing?: (feature: string) => void }) {
  const waitlist = useSeatWaitlistToday({ accountId: 'fixture-account', storeId: 'fixture-store', storeName: '見本 店', enabled, onPreparing })
  return (
    <>
      <TodayCheck cards={withSeatWaitlist(sideCards(), waitlist)} accountId="fixture-account" style="restaurant" canWrite={enabled} onAction={() => {}} bodies={waitlist.active ? { waitlist: waitlist.body } : undefined} />
      {waitlist.overlays}
    </>
  )
}

const section = () => screen.getByRole('button', { name: '席のキャンセル待ち' }).closest('section') as HTMLElement
const rowOf = (name: string) => within(section()).getByText(name).closest('li') as HTMLElement

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  window.localStorage.clear()
  rows = WAITING
  serve()
  fx.cancelSeatWaitlist.mockResolvedValue({ success: true, data: { status: 'cancelled' } })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('今日の確認：席のキャンセル待ち', () => {
  it('待っている人がいれば開いて、人数の札と、名前・人数・希望の時間・状態の行を希望の早い順に出す', async () => {
    render(<Harness />)
    await within(section()).findByText('見本 41さま')
    expect(fx.listSeatWaitlist.mock.calls.map(([account, params]) => [account, params.storeId, params.status])).toEqual([
      ['fixture-account', 'fixture-store', 'waiting'], ['fixture-account', 'fixture-store', 'invited'],
    ])
    expect(screen.getByRole('button', { name: '席のキャンセル待ち' }).getAttribute('aria-expanded')).toBe('true')
    expect(within(section()).getByText('3人')).toBeTruthy()
    expect(within(section()).getAllByRole('listitem').map((row) => row.querySelector('span')?.textContent)).toEqual(['見本 41さま', '見本 42さま', '見本 43さま'])
    expect(rowOf('見本 41さま').textContent).toContain('2名・19:00〜')
    expect(within(rowOf('見本 41さま')).getByText('待っています')).toBeTruthy()
    expect(within(rowOf('見本 42さま')).getByText('知らせた（14:10まで）')).toBeTruthy()
    expect(rowOf('見本 42さま').textContent).toContain('4名・19:30〜')
  })

  it('［空きを知らせる］は待っています の行だけ。手で送る口はまだ無いので押せない形で理由を出し、準備中の窓へも渡さない', async () => {
    const onPreparing = vi.fn()
    render(<Harness onPreparing={onPreparing} />)
    await within(section()).findByText('見本 41さま')
    expect(within(rowOf('見本 42さま')).queryByRole('button', { name: '空きを知らせる' })).toBeNull()
    const notify = within(rowOf('見本 41さま')).getByRole('button', { name: '空きを知らせる' })
    expect(notify.getAttribute('aria-disabled')).toBe('true')
    fireEvent.focus(notify)
    expect((await screen.findByRole('tooltip')).textContent).toBe(SEAT_WAITLIST_NOTIFY_UNAVAILABLE)
    fireEvent.click(notify)
    expect(onPreparing).not.toHaveBeenCalled()
    fireEvent.click(within(rowOf('見本 43さま')).getByRole('button', { name: '見本 43さまの操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '予約にする' }))
    expect(onPreparing).toHaveBeenLastCalledWith('予約にする')
    expect(fx.cancelSeatWaitlist).not.toHaveBeenCalled()
  })
  it('［すべて見る］は開いた時は行の下にあり、同じ店のキャンセル待ちの一覧へ移る', async () => {
    render(<Harness />)
    await within(section()).findByText('見本 41さま')
    const link = within(section()).getByRole('link', { name: /すべて見る/ })
    expect(link.getAttribute('href')).toBe('/restaurant-test/reservations/waitlist?store=fixture-store')
    expect(link.closest('[data-disclosure-action]')?.getAttribute('data-disclosure-action')).toBe('foot')
  })

  it('4人以上は3人まで出し、残りの人数を添える。閉じた時の要約と、カードを畳んだ時の札にも人数を出す', async () => {
    rows = [...WAITING, entry('44', 'waiting', '2026-10-01T12:00:00Z')]
    serve()
    render(<Harness />)
    await within(section()).findByText('ほか 1 人は一覧で見られます')
    expect(within(section()).getAllByRole('listitem')).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: '席のキャンセル待ち' }))
    expect(within(section()).getByText('4人・見本 41さま 19:00〜')).toBeTruthy()
    expect(within(section()).getByText('4人')).toBeTruthy()
    const [card] = withSeatWaitlist(sideCards().filter((item) => item.id === 'waitlist'), { active: true, count: 4, summary: { text: '' }, href: '' })
    expect(todayCheckBadgeText(card)).toBe('キャンセル待ち 4')
  })

  it('「…」の取り消すは確かめの窓を開き、開いた時の版で送り、読み直す', async () => {
    render(<Harness />)
    await within(section()).findByText('見本 41さま')
    fireEvent.click(within(rowOf('見本 41さま')).getByRole('button', { name: '見本 41さまの操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '取り消す' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'キャンセル待ちを取り消しますか？' })
    expect(dialog.textContent).toContain('店舗')
    const before = fx.listSeatWaitlist.mock.calls.length
    fireEvent.click(within(dialog).getByRole('button', { name: '取り消す', exact: true }))
    await waitFor(() => expect(fx.listSeatWaitlist.mock.calls.length).toBe(before + LOAD))
    expect(fx.cancelSeatWaitlist).toHaveBeenCalledExactlyOnceWith('fixture-account', '41', 2)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('読めない時は理由ともう一度読み込むを出し、読み直せたら行を出す', async () => {
    fx.listSeatWaitlist.mockRejectedValueOnce(new TypeError('network'))
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: '席のキャンセル待ち' }))
    await within(section()).findByText('キャンセル待ちを読み込めませんでした。')
    serve()
    fireEvent.click(within(section()).getByRole('button', { name: 'もう一度読み込む' }))
    await within(section()).findByText('見本 41さま')
    expect(within(section()).queryByText('キャンセル待ちを読み込めませんでした。')).toBeNull()
  })

  it('待っている人が0人なら閉じたまま要約は「なし」、開くと「待っている人はいません」で、札は出さない', async () => {
    rows = []
    serve()
    render(<Harness />)
    await waitFor(() => expect(within(section()).getByText('なし')).toBeTruthy())
    expect(screen.getByRole('button', { name: '席のキャンセル待ち' }).getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: '席のキャンセル待ち' }))
    expect(within(section()).getByText('待っている人はいません')).toBeTruthy()
    expect(within(section()).queryByText(/^\d+人$/)).toBeNull()
  })

  it('書けない人（閲覧のみ・役割の確認中）は口を呼ばず「—」のまま。［空きを知らせる］は出さず、すべて見るは残す', async () => {
    render(<Harness enabled={false} />)
    fireEvent.click(screen.getByRole('button', { name: '席のキャンセル待ち' }))
    expect(within(section()).getByText('待っている人')).toBeTruthy()
    expect(within(section()).queryByRole('button', { name: '空きを知らせる' })).toBeNull()
    expect(within(section()).getByRole('link', { name: /すべて見る/ }).getAttribute('href')).toBe('/restaurant-test/reservations/waitlist')
    await Promise.resolve()
    expect(fx.listSeatWaitlist).not.toHaveBeenCalled()
  })
})
