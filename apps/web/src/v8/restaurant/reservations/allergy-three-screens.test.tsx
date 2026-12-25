// @vitest-environment happy-dom
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import TodayView from './today'
import ListView from './list'
import ReservationDetailDialog from '../../restaurant-reservations/detail-dialog'
import { menuItems, reservation, tables } from '../booking-kit/test-data'

const floor = {
  id: 'floor-1',
  storeId: 'store-1',
  name: '1階',
  width: 600,
  height: 400,
  version: 1,
  outline: [],
  fixtures: [],
  tables: tables.map((t, i) => ({ id: t.id, x: i * 90, y: 0, width: 80, height: 64, rotation: 0, shape: 'rectangle' })),
}
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1', accounts: [] }) }))
vi.mock('./use-ledger-floor', () => ({ useLedgerFloor: () => ({ floor, error: null, reload: vi.fn() }) }))
vi.mock('./use-month-board', () => ({ useMonthBoard: () => ({ ready: true, entries: [], error: null, reload: vi.fn() }) }))
vi.mock('@/lib/staff-role', () => ({
  useStaffIdentity: () => ({ id: 'staff-1' }),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/lib/restaurant-test-api', () => ({
  restaurantTestApi: {
    customerHistory: vi.fn().mockResolvedValue({ data: { visitCount: 3, visits: [{ starts_at: '2026-08-14T19:00:00+09:00' }] } }),
  },
}))

const DAY = new Date('2026-10-02T00:00:00+09:00')
const COURSES = [
  { ...menuItems[0], id: 'course-deer', name: '秋の鹿肉コース', allergens_json: '["えび","乳"]' },
]

function sampleReservations() {
  return [
    reservation('r-both', {
      customer_name: '見本 山田',
      guest_count: 2,
      table_id: 't4',
      starts_at: '2026-10-02T19:00:00+09:00',
      ends_at: '2026-10-02T21:00:00+09:00',
      allergies: [{ kind: 'option', value: 'えび' }, { kind: 'option', value: '卵' }],
      allergy_note: 'えび、卵',
      friend_allergy: '["海老","そば"]',
      friend_allergy_status: 'ready',
    }),
    reservation('r-none-friend', {
      customer_name: '見本 佐藤',
      guest_count: 3,
      table_id: 't2',
      starts_at: '2026-10-02T19:30:00+09:00',
      ends_at: '2026-10-02T21:30:00+09:00',
      allergies: [{ kind: 'option', value: 'なし' }],
      allergy_note: 'なし',
      friend_allergy: '["えび"]',
      friend_allergy_status: 'ready',
    }),
    reservation('r-overlap', {
      customer_name: '見本 鈴木',
      guest_count: 2,
      table_id: 't1',
      course_id: 'course-deer',
      course_name: '秋の鹿肉コース',
      starts_at: '2026-10-02T20:00:00+09:00',
      ends_at: '2026-10-02T22:00:00+09:00',
      allergies: [],
      allergy_note: null,
      friend_allergy: '["えび"]',
      friend_allergy_status: 'ready',
    }),
    reservation('r-unset', {
      customer_name: '見本 高橋',
      guest_count: 2,
      table_id: 't3',
      starts_at: '2026-10-02T20:30:00+09:00',
      ends_at: '2026-10-02T22:00:00+09:00',
      allergies: [],
      allergy_note: null,
      friend_allergy: null,
      friend_allergy_status: 'ready',
    }),
    reservation('r-unreadable', {
      customer_name: '見本 伊藤',
      guest_count: 2,
      table_id: 'pa',
      starts_at: '2026-10-02T21:00:00+09:00',
      ends_at: '2026-10-02T22:30:00+09:00',
      allergies: [],
      allergy_note: null,
      friend_allergy: null,
      friend_allergy_status: 'unreadable',
    }),
  ]
}

beforeEach(() => {
  window.localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-02T12:00:00+09:00'))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('アレルギーの注意を3画面と時間の盤でそろえる', () => {
  it('今日の予約の右欄と時間の盤で、予約∪友だち情報・琥珀注意・コース重なり・読み取り不能を出し分ける', () => {
    const rows = sampleReservations()
    const { container } = render(
      <TodayView
        rows={rows as never}
        later={[]}
        tables={tables}
        courses={COURSES as never}
        day={DAY}
        isToday
        busy={false}
        canWrite
        source="all"
        onSource={vi.fn()}
        onDay={vi.fn()}
        onAdd={vi.fn()}
        onOpen={vi.fn()}
        onDetail={vi.fn()}
        onReload={vi.fn()}
        storeId="store-1"
        onView={vi.fn()}
      />,
    )

    const side = screen.getByRole('region', { name: '今日の確認' })
    const careButton = within(side).getByRole('button', { name: '今日 気をつけること' })
    if (careButton.getAttribute('aria-expanded') === 'false') fireEvent.click(careButton)

    const noticeList = within(side).getByRole('list', { name: 'アレルギーの注意' })
    const cards = within(noticeList).getAllByRole('listitem')
    // 未回答＋友だち空（見本 高橋）は注意一覧に載らず、注意が要る4件が時刻順で並ぶ
    expect(cards).toHaveLength(4)

    // 例A：予約（えび・卵）＋友だち（海老・そば）→ えびは1つにまとまり、長い出どころ名が出る
    expect(cards[0].textContent).toContain('19:00 見本 山田さま・2名')
    expect(cards[0].textContent).toContain('アレルギー：えび・卵・そば')
    expect(within(cards[0]).getByText('予約で答えた')).toBeTruthy()
    expect(within(cards[0]).getByText('友だち情報')).toBeTruthy()

    // 例B：予約「なし」＋友だち「えび」→ 琥珀の一文と予約の「なし」が両方残る
    expect(cards[1].getAttribute('data-allergy-notice-kind')).toBe('friend_caution')
    expect(cards[1].textContent).toContain('19:30 見本 佐藤さま・3名')
    expect(cards[1].textContent).toContain('友だち情報には えび の登録があります')
    expect(cards[1].textContent).toContain('予約で答えた なし')

    // 例C：コースと重なる（友だち情報のえび × 秋の鹿肉コース）
    expect(cards[2].textContent).toContain('20:00 見本 鈴木さま・2名')
    expect(cards[2].textContent).toContain('コースと重なり：えび（秋の鹿肉コース）')
    expect(cards[2].textContent).toContain('友だち情報 えび')

    // 友だち情報を読めない時は未回答に倒さない
    expect(cards[3].getAttribute('data-allergy-notice-kind')).toBe('unreadable')
    expect(cards[3].textContent).toContain('友だち情報を確認できません')

    // 時間の盤の小さな注意は合わせた品目と読取不能だけを出し、出どころ名は出さない
    const boardWarnings = [...container.querySelectorAll('[data-booking-warning-text]')].map((el) => el.textContent)
    expect(boardWarnings).toContain('⚠ えび・卵・そば')
    expect(boardWarnings).toContain('⚠ 友だち情報を確認できません')
    expect(
      boardWarnings.some(
        (text) =>
          text?.includes('予約で答えた')
          || text?.includes('予約時の控え')
          || text?.includes('友だち情報 '),
      ),
    ).toBe(false)
  })

  it('予約台帳の一覧で、短い出どころ（予約・友だち）・コースと重なり・予約なし＋琥珀注意・未回答・読み取り不能を出す', () => {
    const rows = sampleReservations()
    render(
      <ListView
        view="list"
        rows={rows as never}
        total={rows.length}
        tables={tables}
        courses={COURSES as never}
        page={1}
        period="all"
        status="all"
        busy={false}
        canWrite
        canImport
        onPeriod={vi.fn()}
        onStatus={vi.fn()}
        onPage={vi.fn()}
        onImport={vi.fn()}
        onCreate={vi.fn()}
        onOpen={vi.fn()}
        onEdit={vi.fn()}
        onCancel={vi.fn()}
        onRestore={vi.fn()}
        day={DAY}
        onDay={vi.fn()}
        storeId="store-1"
        onView={vi.fn()}
      />,
    )

    const table = screen.getByRole('table', { name: '予約の一覧' })
    const allergyCell = (name: string) =>
      within(within(table).getByRole('button', { name }).closest('tr')!).getAllByRole('cell')[2]

    const bothCell = allergyCell('見本 山田')
    expect(within(bothCell).getByText('えび・卵・そば')).toBeTruthy()
    expect(within(bothCell).getByText('予約')).toBeTruthy()
    expect(within(bothCell).getByText('友だち')).toBeTruthy()
    expect(bothCell.textContent).toContain('予約 えび・卵')
    expect(bothCell.textContent).toContain('友だち えび・そば')

    const noneFriendCell = allergyCell('見本 佐藤')
    expect(within(noneFriendCell).getByText('なし')).toBeTruthy()
    expect(within(noneFriendCell).getByText('友だち情報には えび の登録があります')).toBeTruthy()

    const overlapCell = allergyCell('見本 鈴木')
    expect(within(overlapCell).getAllByText('えび').length).toBeGreaterThan(0)
    expect(within(overlapCell).getByText('コースと重なり')).toBeTruthy()
    expect(overlapCell.textContent).toContain('友だち えび')

    const unsetCell = allergyCell('見本 高橋')
    expect(unsetCell.textContent).toBe('未回答')
    expect(unsetCell.querySelector('[data-empty-value]')).not.toBeNull()

    const unreadableCell = allergyCell('見本 伊藤')
    expect(unreadableCell.textContent).toBe('友だち情報を確認できません')
  })

  it('予約の詳細の窓（灰の箱）で、合わせた品目＋出どころ・予約なし＋琥珀注意・コース重なり・未回答・読み取り不能を出す', () => {
    const rows = sampleReservations()
    const baseProps = {
      accountId: 'account-1',
      tables,
      courses: COURSES as never,
      busy: false,
      canWrite: true,
      onClose: vi.fn(),
      onCancel: vi.fn(),
      onRestore: vi.fn(),
      onEdit: vi.fn(),
    }

    const view = render(<ReservationDetailDialog {...baseProps} reservation={rows[0] as never} />)
    let detailNotice = document.querySelector('[data-allergy-notice="detail"]')!
    expect(detailNotice.textContent).toContain('アレルギー：えび・卵・そば')
    expect(detailNotice.textContent).toContain('予約で答えた えび・卵')
    expect(detailNotice.textContent).toContain('友だち情報 えび・そば')

    view.rerender(<ReservationDetailDialog {...baseProps} reservation={rows[1] as never} />)
    detailNotice = document.querySelector('[data-allergy-notice="detail"]')!
    expect(detailNotice.textContent).toContain('アレルギー：なし')
    expect(detailNotice.textContent).toContain('予約で答えた')
    expect(detailNotice.textContent).toContain('友だち情報には えび の登録があります')

    view.rerender(<ReservationDetailDialog {...baseProps} reservation={rows[2] as never} />)
    detailNotice = document.querySelector('[data-allergy-notice="detail"]')!
    expect(detailNotice.textContent).toContain('アレルギー：えび')
    expect(detailNotice.textContent).toContain('コースと重なり')
    expect(detailNotice.textContent).toContain('友だち情報 えび')

    view.rerender(<ReservationDetailDialog {...baseProps} reservation={rows[3] as never} />)
    detailNotice = document.querySelector('[data-allergy-notice="detail"]')!
    expect(detailNotice.textContent).toBe('アレルギー：未回答')

    view.rerender(<ReservationDetailDialog {...baseProps} reservation={rows[4] as never} />)
    detailNotice = document.querySelector('[data-allergy-notice="detail"]')!
    expect(detailNotice.textContent).toBe('アレルギー：友だち情報を確認できません')
  })

  it('予約が未回答で友だち情報が空または読めない時、3画面と時間の盤で予約時の控えの品目と重なりを出す', () => {
    const snapshotEmptyFriend = reservation('r-snap-empty', {
      customer_name: '見本 渡辺',
      guest_count: 2,
      table_id: 't1',
      course_id: 'course-deer',
      course_name: '秋の鹿肉コース',
      starts_at: '2026-10-02T18:00:00+09:00',
      ends_at: '2026-10-02T20:00:00+09:00',
      allergies: [],
      allergy_note: null,
      friend_allergy: null,
      friend_allergy_status: 'ready',
      dining_snapshot_json: JSON.stringify({
        allergy: '["海老","くるみ"]',
        courseAllergens: ['えび'],
        capturedAt: '2026-10-01T00:00:00Z',
      }),
    })
    const snapshotUnreadableFriend = reservation('r-snap-unreadable', {
      customer_name: '見本 中村',
      guest_count: 2,
      table_id: 't2',
      starts_at: '2026-10-02T18:30:00+09:00',
      ends_at: '2026-10-02T20:30:00+09:00',
      allergies: [],
      allergy_note: null,
      friend_allergy: null,
      friend_allergy_status: 'unreadable',
      dining_snapshot_json: JSON.stringify({
        allergy: '["そば"]',
        courseAllergens: [],
        capturedAt: '2026-10-01T00:00:00Z',
      }),
    })

    // 1. 今日の予約（右の段＋時間の盤）
    const todayRender = render(
      <TodayView
        rows={[snapshotEmptyFriend, snapshotUnreadableFriend] as never}
        later={[]}
        tables={tables}
        courses={COURSES as never}
        day={DAY}
        isToday
        busy={false}
        canWrite
        source="all"
        onSource={vi.fn()}
        onDay={vi.fn()}
        onAdd={vi.fn()}
        onOpen={vi.fn()}
        onDetail={vi.fn()}
        onReload={vi.fn()}
        storeId="store-1"
        onView={vi.fn()}
      />,
    )
    const side = screen.getByRole('region', { name: '今日の確認' })
    const careButton = within(side).getByRole('button', { name: '今日 気をつけること' })
    if (careButton.getAttribute('aria-expanded') === 'false') fireEvent.click(careButton)
    const cards = within(within(side).getByRole('list', { name: 'アレルギーの注意' })).getAllByRole('listitem')
    expect(cards).toHaveLength(2)
    expect(cards[0].textContent).toContain('コースと重なり：えび（秋の鹿肉コース）')
    expect(cards[0].textContent).toContain('アレルギー：えび・くるみ')
    expect(within(cards[0]).getByText('予約時の控え')).toBeTruthy()
    expect(cards[1].textContent).toContain('アレルギー：そば')
    expect(within(cards[1]).getByText('予約時の控え')).toBeTruthy()
    expect(cards[1].textContent).toContain('友だち情報を確認できません')
    const boardWarnings = [...todayRender.container.querySelectorAll('[data-booking-warning-text]')].map((el) => el.textContent)
    expect(boardWarnings).toContain('⚠ えび・くるみ')
    expect(boardWarnings).toContain('⚠ そば・友だち情報を確認できません')
    todayRender.unmount()

    // 2. 予約台帳の一覧（短い出どころ「控え」）
    const listRender = render(
      <ListView
        view="list"
        rows={[snapshotEmptyFriend, snapshotUnreadableFriend] as never}
        total={2}
        tables={tables}
        courses={COURSES as never}
        page={1}
        period="all"
        status="all"
        busy={false}
        canWrite
        canImport
        onPeriod={vi.fn()}
        onStatus={vi.fn()}
        onPage={vi.fn()}
        onImport={vi.fn()}
        onCreate={vi.fn()}
        onOpen={vi.fn()}
        onEdit={vi.fn()}
        onCancel={vi.fn()}
        onRestore={vi.fn()}
        day={DAY}
        onDay={vi.fn()}
        storeId="store-1"
        onView={vi.fn()}
      />,
    )
    const table = screen.getByRole('table', { name: '予約の一覧' })
    const cellOf = (name: string) =>
      within(within(table).getByRole('button', { name }).closest('tr')!).getAllByRole('cell')[2]
    const emptyFriendCell = cellOf('見本 渡辺')
    expect(within(emptyFriendCell).getAllByText('えび・くるみ').length).toBeGreaterThan(0)
    expect(within(emptyFriendCell).getByText('コースと重なり')).toBeTruthy()
    expect(within(emptyFriendCell).getByText('控え')).toBeTruthy()
    expect(emptyFriendCell.textContent).toContain('控え えび・くるみ')
    const unreadableFriendCell = cellOf('見本 中村')
    expect(within(unreadableFriendCell).getAllByText('そば').length).toBeGreaterThan(0)
    expect(within(unreadableFriendCell).getByText('控え')).toBeTruthy()
    expect(unreadableFriendCell.textContent).toContain('控え そば')
    expect(unreadableFriendCell.textContent).toContain('友だち情報を確認できません')
    listRender.unmount()

    // 3. 予約の詳細の窓（「予約時の控え」＋読取不能）
    const baseProps = {
      accountId: 'account-1',
      tables,
      courses: COURSES as never,
      busy: false,
      canWrite: true,
      onClose: vi.fn(),
      onCancel: vi.fn(),
      onRestore: vi.fn(),
      onEdit: vi.fn(),
    }
    const detailRender = render(<ReservationDetailDialog {...baseProps} reservation={snapshotEmptyFriend as never} />)
    let detailNotice = document.querySelector('[data-allergy-notice="detail"]')!
    expect(detailNotice.textContent).toContain('アレルギー：えび・くるみ')
    expect(detailNotice.textContent).toContain('コースと重なり')
    expect(detailNotice.textContent).toContain('予約時の控え えび・くるみ')

    detailRender.rerender(<ReservationDetailDialog {...baseProps} reservation={snapshotUnreadableFriend as never} />)
    detailNotice = document.querySelector('[data-allergy-notice="detail"]')!
    expect(detailNotice.textContent).toContain('アレルギー：そば')
    expect(detailNotice.textContent).toContain('予約時の控え そば')
    expect(detailNotice.textContent).toContain('友だち情報を確認できません')
  })
})
