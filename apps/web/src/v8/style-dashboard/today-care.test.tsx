// @vitest-environment happy-dom
/* ダッシュボードの「今日気をつけること」：予約台帳と同じ予約・同じ数え方で出し、読めない物・古い物・ほかの店の物を「なし」や今の物に見せない。 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StyleDashboardSidebar } from '@line-crm/shared'
import type { RestaurantReservation } from '@/lib/restaurant-test-api'
import { reservation, store } from '@/v8/restaurant/booking-kit/test-data'
import { resolveTodayCare, TodayCareBody, todayCareSummary, useTodayCare, withTodayCare } from './today-care'
import { TodayCheck } from './today-check'

vi.mock('@/lib/staff-role', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/staff-role')>(), useStaffIdentity: () => ({ id: 'staff-a' }) }))

const DAY = '2026-10-02'
const at = (time: string) => `${DAY}T${time}:00+09:00`
const row = (id: string, name: string, time: string, over: Record<string, unknown> = {}) => reservation(id, { customer_name: name, starts_at: at(time), ends_at: at('23:00'), allergies: [], friend_allergy: null, friend_allergy_status: 'ready', ...over }) as unknown as RestaurantReservation
const NONE = { allergies: [{ kind: 'option', value: 'なし' }], allergy_note: 'なし' }
const ROWS = [
  row('late', '見本 佐藤', '20:00', { friend_allergy: '["そば"]' }),
  row('early', '見本 山田', '18:00', { allergies: [{ kind: 'option', value: 'えび' }], allergy_note: 'えび', friend_allergy: '["卵"]' }),
  row('none', '見本 鈴木', '19:00', NONE),
  row('unset', '見本 高橋', '19:30'),
]
type Source = Parameters<typeof resolveTodayCare>[0]
const day = (rows: RestaurantReservation[], over: Record<string, unknown> = {}) => ({ accountId: 'account-1', storeId: 'store-1', day: DAY, rows, readAt: new Date(at('12:00')), previous: false, ...over })
const sourceOf = (rows: RestaurantReservation[] | null, over: Record<string, unknown> = {}): Source['store'] => ({ accountId: 'account-1', store: store as never, loading: false, error: null, dayReservations: rows ? day(rows) : null, dayReservationsFailed: false, ...over })
const careOf = (source: Source['store'], over: Partial<Source> = {}) => resolveTodayCare({ store: source, courses: [], today: DAY, access: true, ...over })
const textOf = (...args: Parameters<typeof careOf>) => todayCareSummary(careOf(...args)).text
const bodyOf = (...args: Parameters<typeof careOf>) => render(<TodayCareBody care={careOf(...args)} onRetry={vi.fn()} />).container

beforeEach(() => { window.localStorage.clear(); vi.useFakeTimers(); vi.setSystemTime(new Date(at('12:00'))) })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('読めた時', () => {
  it('閉じていても件数と全員の名前が来店順で分かり、赤い点を付ける', () => {
    expect(todayCareSummary(careOf(sourceOf(ROWS)))).toEqual({ text: 'アレルギー 2件（見本 山田さま・見本 佐藤さま）', tone: 'danger' })
  })
  it('開くと予約で答えた物と友だち情報を合わせ、出どころを分けて出す', () => {
    const cards = within(bodyOf(sourceOf(ROWS))).getAllByRole('listitem')
    expect(cards).toHaveLength(2)
    expect(cards[0].textContent).toContain('18:00 見本 山田さま・2名')
    expect(cards[0].textContent).toContain('アレルギー：えび・卵')
    expect(within(cards[0]).getByText('予約で答えた')).toBeTruthy()
    expect(within(cards[0]).getByText('友だち情報')).toBeTruthy()
    expect(screen.getByText('ほかの予約のアレルギー：なし 1件・未回答 1件')).toBeTruthy()
  })
  it('「なし」と「未回答」を分け、未回答があれば「ありません」と言い切らない', () => {
    expect(textOf(sourceOf([ROWS[2]]))).toBe('アレルギーはありません')
    expect(todayCareSummary(careOf(sourceOf([ROWS[2], ROWS[3]])))).toMatchObject({ text: 'アレルギー：なし 1件・未回答 1件', empty: false })
    expect(textOf(sourceOf([]))).toBe('今日の予約はありません')
  })
  it('取消・無断・仮押さえは数えず、来店中と退店済みは数える（台帳と同じ）', () => {
    const allergy = { friend_allergy: '["えび"]' }
    const rows = [
      row('c', '見本 取消', '18:00', { ...allergy, status: 'cancelled' }), row('n', '見本 無断', '18:00', { ...allergy, status: 'no_show' }),
      row('h', '見本 押さえ', '18:00', { ...allergy, status: 'pending', hold_expires_at: at('19:00') }),
      row('v', '見本 来店', '18:10', { ...allergy, status: 'visited' }), row('d', '見本 退店', '18:20', { ...allergy, status: 'completed', departed_at: at('19:00') }),
    ]
    expect(textOf(sourceOf(rows))).toBe('アレルギー 2件（見本 来店さま・見本 退店さま）')
  })
  it('友だち情報を読めない予約は「なし」にせず、誰の分かを出す', () => {
    const source = sourceOf([row('u', '見本 伊藤', '18:00', { friend_allergy_status: 'unreadable' })])
    expect(textOf(source)).toBe('アレルギー 1件（見本 伊藤さま）・うち友だち情報を確認できません 1件（見本 伊藤さま）')
    expect(bodyOf(source).textContent).toContain('友だち情報を確認できません')
  })
  it('媒体など別の読み取りだけが失敗しても、読めた予約のアレルギーは今の物として出す', () => {
    expect(textOf(sourceOf(ROWS, { error: new Error('media') }))).toMatch(/^アレルギー 2件/)
  })
})

describe('読めない・確認中', () => {
  const never = (text: string) => expect(text).not.toMatch(/なし|ありません|0 ?件|—/)
  it('読み込み中・失敗・役割の確認中・権限なしは、どれも「なし」「0件」「—」にしない', () => {
    const cases: [Parameters<typeof careOf>, RegExp][] = [
      [[sourceOf(null, { store: null, loading: true })], /確認しています/], [[sourceOf(null)], /確認しています/],
      [[sourceOf(null, { dayReservationsFailed: true })], /確認できません/], [[sourceOf(null, { store: null, error: new Error('x') })], /確認できません/],
      [[sourceOf(null, { store: null })], /確認できません/], [[sourceOf(ROWS), { access: null }], /確認しています/],
    ]
    for (const [args, expected] of cases) {
      expect(textOf(...args)).toMatch(expected); never(textOf(...args))
      const body = bodyOf(...args).textContent ?? ''
      expect(body).toMatch(expected); never(body); cleanup()
    }
    const denied = bodyOf(sourceOf(ROWS), { access: false })
    expect(denied.textContent).toBe('予約を見る権限がないため、確認できません。')
    expect(textOf(sourceOf(ROWS), { access: false })).not.toContain('見本')
  })
  it('前に読めた注意は、いつの物かと最新でないことを添えて残す。注意が無かった時は「なし」と言わない', () => {
    const failed = sourceOf(ROWS, { dayReservationsFailed: true })
    expect(textOf(failed)).toBe('アレルギーの最新を確認できません・12:00 時点：アレルギー 2件（見本 山田さま・見本 佐藤さま）')
    expect(bodyOf(failed).textContent).toContain('表示は 12:00 の内容です。')
    const updating = sourceOf(null, { dayReservations: day(ROWS, { previous: true }) })
    // 端末に残した前回の予約は、アレルギーを持たないので数えない。
    expect(textOf(updating)).toBe('アレルギーの最新を確認しています')
    expect(bodyOf(updating).textContent).toBe('アレルギーの最新を確認しています。')
    cleanup()
    for (const source of [sourceOf([ROWS[2]], { dayReservationsFailed: true }), sourceOf(null, { dayReservations: day([ROWS[2]], { previous: true }) })]) { never(textOf(source)); never(bodyOf(source).textContent ?? ''); cleanup() }
  })
  it('店を確かめられない間は、読めていた注意を「確認できません」と添えて残す。端末に残した前回の物は使わない', () => {
    const lost = { store: null, error: new Error('offline'), dayReservationsFailed: false }
    expect(textOf(sourceOf(ROWS, lost))).toBe('アレルギーの最新を確認できません・12:00 時点：アレルギー 2件（見本 山田さま・見本 佐藤さま）')
    expect(textOf(sourceOf(null, { ...lost, dayReservations: day(ROWS, { previous: true }) }))).toBe('アレルギーの最新を確認できません')
    expect(textOf(sourceOf(ROWS, { ...lost, error: null }))).toBe('アレルギーの最新を確認できません')
  })
  it('ほかの店・ほかのアカウント・昨日の予約は使わない', () => {
    for (const over of [{ storeId: 'store-2' }, { accountId: 'account-2' }, { day: '2026-10-01' }]) {
      const text = textOf(sourceOf(null, { dayReservations: day(ROWS, over) }))
      expect(text).toBe('アレルギーの最新を確認しています')
    }
    expect(textOf(sourceOf([...ROWS.slice(0, 1), row('x', '見本 別店', '18:00', { store_id: 'store-2', friend_allergy: '["えび"]' })]))).not.toContain('別店')
  })
  it('開いたまま0時を越えたら、読み直しを待たずに昨日の予約を消す', async () => {
    vi.setSystemTime(new Date(at('23:59')))
    const source = sourceOf(ROWS)
    const View = () => <p>{todayCareSummary(useTodayCare({ store: source, courses: [], access: true })).text}</p>
    const { container } = render(<View />)
    expect(container.textContent).toContain('見本 山田')
    await import('react').then(({ act }) => act(async () => { await vi.advanceTimersByTimeAsync(60_100) }))
    expect(container.textContent).toBe('アレルギーの最新を確認しています')
  })
})

describe('記念日・無断歴', () => {
  const flag = (id: string, over: Record<string, unknown>) => ({ id, name: 'x', friendId: null, startsAt: at('18:00'), allergy: null, anniversary: false, noShowHistory: false, ...over })
  const sidebar = (attention: unknown[], today = DAY) => ({ today, attention, waitlist: [], noNextBooking: [] }) as unknown as StyleDashboardSidebar
  it('口が返した人だけを、今の店の今日の予約と突き合わせて出す', () => {
    const given = sidebar([flag('none', { noShowHistory: true }), flag('unset', { anniversary: true }), flag('other-store', { anniversary: true })])
    const body = bodyOf(sourceOf(ROWS), { sidebar: given })
    expect(body.textContent).toContain('無断歴あり：19:00 見本 鈴木さま')
    expect(body.textContent).toContain('記念日：19:30 見本 高橋さま')
    expect(textOf(sourceOf(ROWS), { sidebar: given })).toContain('無断歴 1件（19:00 見本 鈴木さま）・記念日 1件（19:30 見本 高橋さま）')
  })
  it('返らない時・該当がない時・昨日の集計は、行ごと出さない', () => {
    for (const given of [undefined, sidebar([]), sidebar([flag('none', { noShowHistory: true, anniversary: true })], '2026-10-01')]) {
      expect(bodyOf(sourceOf(ROWS), { sidebar: given }).textContent).not.toMatch(/記念日|無断歴/); cleanup()
    }
  })
})

describe('「今日の確認」のカードの中', () => {
  const show = (source: Source['store']) => {
    const care = careOf(source)
    render(<TodayCheck cards={withTodayCare([], care)} accountId="account-1" style="restaurant" canWrite={false} onAction={vi.fn()} bodies={{ care: <TodayCareBody care={care} onRetry={vi.fn()} /> }} />)
    return screen.getByRole('region', { name: '今日の確認' })
  }
  it('項目の無い組み立てにも足し、閉じた要約は折り返して省略しない', () => {
    const panel = show(sourceOf(ROWS))
    const summary = within(panel).getByText(/^アレルギー 2件/).closest('p')!
    expect(summary.hasAttribute('data-wrap')).toBe(true)
    expect(summary.querySelector('[data-tone="danger"]')).toBeTruthy()
  })
  it('カードごと畳んでも、注意の件数か確認できないことが残る', () => {
    fireEvent.click(within(show(sourceOf(ROWS))).getByRole('button', { name: '今日の確認を畳む' }))
    expect(screen.getByText('注意 2')).toBeTruthy()
    cleanup(); window.localStorage.clear()
    fireEvent.click(within(show(sourceOf(null, { dayReservationsFailed: true }))).getByRole('button', { name: '今日の確認を畳む' }))
    expect(screen.getByText('注意 確認できません')).toBeTruthy()
  })
})
