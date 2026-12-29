import { api } from '@/lib/api'
// @vitest-environment happy-dom

import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RestaurantFloor } from '@line-crm/shared'

const fixture = vi.hoisted(() => ({
  snapshot: vi.fn(),
  reservationsDay: vi.fn(),
  updateReservation: vi.fn(),
  createReservation: vi.fn(),
  holdReservation: vi.fn(),
  floors: vi.fn(),
  importReservation: vi.fn(),
  openingHours: vi.fn(),
  customerSearch: vi.fn(),
  customerHistory: vi.fn(),
  attendance: vi.fn(),
  stopTable: vi.fn(),
}))
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))
const account = vi.hoisted(() => ({ selectedAccountId: 'account-1' }))

vi.mock('@/lib/api/helpers/reservation-board', async importOriginal => {
  const original = await importOriginal<typeof import('@/lib/api/helpers/reservation-board')>()
  return {
    ...original,
    reservationBoardApi: {
      ...original.reservationBoardApi,
      floors: fixture.floors,
    },
  }
})
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
  usePathname: () => '/restaurant-test/reservations',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: account.selectedAccountId,
    accounts: [
      { id: 'account-1', name: '渋谷店LINE' },
      { id: 'account-2', name: '別店舗LINE' },
    ],
  }),
}))
vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: () => ({ data: { style: 'restaurant' }, stale: false }),
}))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(),
  useStaffIdentity: () => ({ id: 'staff-1' }),
  useStaffRole: () => role.value,
  canManageRole: (r: string | null) => r === 'owner' || r === 'admin',
}))

import ReservationsPage from './reservations'
import { ApiError } from '@/lib/api/transport/errors'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'
import { at, reservation, snapshotOf as rawSnapshotOf, tables as baseTables } from '../booking-kit/test-data'

function snapshotWithRevisions(over: Record<string, unknown> = {}) {
  const snap = rawSnapshotOf(over)
  return {
    ...snap,
    tables: snap.tables.map(table => ({ confirmation_revision: 1, ...table })),
    reservations: (snap.reservations as Array<Record<string, unknown>>).map(item => ({
      confirmation_revision: 1,
      ...item,
    })),
  }
}

function makeFloor(
  id: string,
  name: string,
  tableDefs: Array<{ id: string; code: string; label?: string; x: number; y: number; capacity: number }>,
): RestaurantFloor {
  return {
    id,
    storeId: 'store-1',
    name,
    kind: 'floor',
    parentFloorId: null,
    sortOrder: 0,
    version: 1,
    width: 600,
    height: 400,
    outline: [],
    fixtures: [{ id: 'fx-entrance', kind: 'entrance', label: '入口', x: 20, y: 20, width: 80, height: 32 }],
    tables: tableDefs.map(def => ({
      id: def.id,
      floorId: id,
      code: def.code,
      label: def.label ?? def.code,
      shape: 'rectangle',
      x: def.x,
      y: def.y,
      width: 110,
      height: 76,
      minCapacity: 1,
      maxCapacity: def.capacity,
      smokingPolicy: 'non_smoking',
      partition: 'open',
      shoesAllowed: true,
      isActive: true,
      visibleOnMap: true,
      chairArrangement: 'both',
      chairSide: null,
    })),
  }
}

const mainFloor = () =>
  makeFloor('floor-1', '1階', [
    { id: 't1', code: 'T1', label: '2人卓', x: 60, y: 80, capacity: 2 },
    { id: 't2', code: 'T2', label: '2人卓', x: 200, y: 80, capacity: 2 },
    { id: 't3', code: 'T3', label: '窓側4人卓', x: 340, y: 80, capacity: 4 },
    { id: 't4', code: 'T4', label: '4人卓', x: 60, y: 220, capacity: 4 },
  ])

const todayBookings = () => [
  reservation('r1', {
    customer_name: '佐藤 健',
    source: 'line',
    guest_count: 2,
    starts_at: at(0, 18, 0),
    ends_at: at(0, 20, 0),
    table_id: 't1',
    confirmation_revision: 1,
  }),
  reservation('r2', {
    customer_name: '山田 花子',
    source: 'tabelog',
    status: 'pending',
    guest_count: 4,
    starts_at: at(0, 18, 30),
    ends_at: at(0, 20, 30),
    table_id: 't3',
    course_name: '季節のコース',
    confirmation_revision: 1,
  }),
  reservation('r3', {
    customer_name: '鈴木 一郎',
    source: 'phone',
    status: 'confirmed',
    guest_count: 3,
    starts_at: at(0, 21, 0),
    ends_at: at(0, 22, 30),
    table_id: 't2',
    table_ids_json: '["t2","t3"]',
    confirmation_revision: 1,
  }),
]

beforeEach(() => {
  vi.spyOn(api.accountSettings, 'getAllergyOptions').mockResolvedValue({success:true,data:{options:['卵','乳'],version:1}})
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
  account.selectedAccountId = 'account-1'
  role.value = verifiedStaffRole('owner')
  const rows = todayBookings()
  fixture.floors.mockResolvedValue({ success: true, data: [mainFloor()] })
  fixture.snapshot.mockResolvedValue({
    success: true,
    data: snapshotWithRevisions({ reservations: rows, reservationTotal: rows.length }),
  })
  fixture.reservationsDay.mockResolvedValue({ data: { date: '2026-10-10', reservations: rows } })
  fixture.openingHours.mockResolvedValue({
    data: {
      storeId: 'store-1',
      hours: Array.from({ length: 7 }, (_, weekday) => ({
        weekday,
        periods: [{ opensAt: '17:00', closesAt: '23:00' }],
      })),
      version: 1,
      updatedBy: null,
      updatedAt: null,
    },
  })
  fixture.updateReservation.mockResolvedValue({ success: true })
  fixture.importReservation.mockResolvedValue({ success: true })
  fixture.stopTable.mockResolvedValue({ success: true, data: { id: 't3' } })
  fixture.attendance.mockResolvedValue({
    success: true,
    data: { stamp: { status: 'pending_or_unavailable', count: 0 } },
  })
  fixture.createReservation.mockResolvedValue({
    success: true,
    data: { id: 'created-1', tableId: 't3', lineNotice: { sent: false, reason: null } },
  })
  fixture.customerSearch.mockResolvedValue({ data: [] })
  fixture.customerHistory.mockResolvedValue({ data: { visitCount: 0, visits: [] } })
})

afterEach(() => {
  window.history.replaceState({}, '', '/restaurant-test/reservations')
  cleanup()
  clearToastsForTest()
  verifiedStaffRole(null)
  forgetSessionSnapshot()
  vi.useRealTimers()
  vi.clearAllMocks()
})

async function openFloorMap() {
  render(
    <>
      <ToastHost />
      <ReservationsPage />
    </>,
  )
  await screen.findByText('山田 花子')
  fireEvent.click(await screen.findByRole('button', { name: '座席表' }))
  await waitFor(() => {
    expect(document.querySelector('[data-floor-table="t3"]')).not.toBeNull()
  })
}

describe('予約台帳の座席表における卓選択と右欄切替', () => {
  it('座席表の初期表示は右欄に今日の確認を出し、卓を押すと緑枠で選んでその卓の全予約と操作に切り替える', async () => {
    await openFloorMap()
    expect(screen.getByRole('heading', { name: '今日の確認' })).toBeTruthy()
    const t3 = document.querySelector('[data-floor-table="t3"]') as HTMLElement
    expect(t3.getAttribute('data-selected')).toBeNull()

    fireEvent.click(t3)

    expect(t3.getAttribute('data-selected')).toBe('true')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('heading', { name: '今日の確認' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'T3 窓側4人卓（4席）' })).toBeTruthy()

    const bookingList = screen.getByRole('list', { name: 'T3 窓側4人卓（4席）の予約' })
    const items = within(bookingList).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0].textContent).toContain('18:30')
    expect(items[0].textContent).toContain('山田 花子さま')
    expect(items[0].textContent).toContain('4名・2時間')
    expect(items[0].textContent).toContain('承認待ち')
    expect(items[1].textContent).toContain('21:00')
    expect(items[1].textContent).toContain('鈴木 一郎さま')
    expect(items[1].textContent).toContain('3名・1.5時間')
    expect(items[1].textContent).toContain('確定')

    expect(screen.getByRole('button', { name: 'この卓に予約を入れる' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'この卓を止める' })).toBeTruthy()
  })

  it('座席表の上の停止中の卓の知らせは卓番ではなく表示名で書き、時間×卓に戻しても同じ言葉で知らせる', async () => {
    // 卓番 7 の卓の表示名は「2」。止めている「個室B」は、動いている「個室A」と同じ表示名「個室」。
    const rows = todayBookings()
    const tableSeven = { ...baseTables[0], id: 't7', code: '7', label: '2', is_active: 0 }
    fixture.snapshot.mockResolvedValue({
      success: true,
      data: snapshotWithRevisions({ tables: [...baseTables, tableSeven], reservations: rows, reservationTotal: rows.length }),
    })
    await openFloorMap()

    const band = screen.getByText('卓「個室B」「2」は停止中のため出していません').closest('[data-design-part="notice"]') as HTMLElement
    expect(band).not.toBeNull()
    // 知らせは座席表の上に出す。
    const floorTable = document.querySelector('[data-floor-table="t3"]') as Element
    expect(band.compareDocumentPosition(floorTable) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByText(/卓「7」|「7」は停止中/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '時間×卓' }))
    expect(await screen.findByText('卓「個室B」「2」は停止中のため出していません')).toBeTruthy()
  })

  it('右欄の予約行を押すとその予約の詳細モーダルが開き、モーダル表示中のEscapeでは卓の選択を外さない', async () => {
    await openFloorMap()
    fireEvent.click(document.querySelector('[data-floor-table="t3"]') as HTMLElement)

    const bookingList = screen.getByRole('list', { name: 'T3 窓側4人卓（4席）の予約' })
    fireEvent.click(within(bookingList).getByRole('button', { name: '鈴木 一郎さま' }))

    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('鈴木 一郎')

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.getByRole('heading', { name: 'T3 窓側4人卓（4席）' })).toBeTruthy()
  })

  it('卓の外側を押すかモーダル無しのEscapeを押すと選択が外れて今日の確認へ戻る', async () => {
    await openFloorMap()
    const t3 = document.querySelector('[data-floor-table="t3"]') as HTMLElement
    fireEvent.click(t3)
    expect(screen.getByRole('heading', { name: 'T3 窓側4人卓（4席）' })).toBeTruthy()

    const svg = document.querySelector('svg[aria-label*="座席表"]') as SVGSVGElement
    expect(svg).not.toBeNull()
    fireEvent.click(svg)
    expect(screen.getByRole('heading', { name: '今日の確認' })).toBeTruthy()
    expect(t3.getAttribute('data-selected')).toBeNull()

    fireEvent.click(t3)
    expect(screen.getByRole('heading', { name: 'T3 窓側4人卓（4席）' })).toBeTruthy()
    fireEvent.click(within(svg as unknown as HTMLElement).getByText('入口', { selector: 'text' }))
    expect(screen.getByRole('heading', { name: '今日の確認' })).toBeTruthy()
    expect(t3.getAttribute('data-selected')).toBeNull()

    fireEvent.click(t3)
    expect(screen.getByRole('heading', { name: 'T3 窓側4人卓（4席）' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.getByRole('heading', { name: '今日の確認' })).toBeTruthy()
    expect(t3.getAttribute('data-selected')).toBeNull()
  })

  it.each([{ label: '通常表示', zoom: false }, { label: '拡大後', zoom: true }])('$labelでも、押した卓と日付で予約を登録する', async ({ zoom }) => {
    // 指定卓の17時から2時間を空け、共通窓の重複予約チェックを満たす。
    fixture.reservationsDay.mockResolvedValue({ data: { date: '2026-10-10', reservations: todayBookings().map(row => row.id === 'r2' ? { ...row, starts_at: at(0, 19, 30) } : row) } })
    await openFloorMap()
    if (zoom) {
      fireEvent.click(screen.getByRole('button', { name: '拡大' }))
      fireEvent.click(screen.getByRole('button', { name: '拡大' }))
    }
    fireEvent.click(document.querySelector('[data-floor-table="t3"]') as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'この卓に予約を入れる' }))

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    await waitFor(() => expect((within(dialog).getByLabelText('時間') as HTMLInputElement).value).toBe('17 : 00'))
    fireEvent.change(within(dialog).getByLabelText('お名前'), { target: { value: '高橋 誠' } })
    fireEvent.change(within(dialog).getByLabelText('電話番号'), { target: { value: '09012345678' } })
    const submit = within(dialog).getByRole('button', { name: '予約を入れる' })
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)

    await waitFor(() =>
      expect(fixture.createReservation).toHaveBeenCalledWith(
        'account-1',
        expect.objectContaining({
          storeId: 'store-1',
          tableId: 't3',
          customerName: '高橋 誠',
          startsAt: at(0, 17),
        }),
      ),
    )
  })

  it('この卓を止めるを押すと月をまたぐ先の予約も揃えた停止確認窓を開き、一括APIで卓を停止する', async () => {
    const todayRows = [
      reservation('r-today', {
        customer_name: '山田 花子',
        guest_count: 4,
        starts_at: at(0, 18, 30),
        ends_at: at(0, 20, 30),
        table_id: 't3',
        confirmation_revision: 2,
      }),
    ]
    const nextMonthRow = reservation('r-next-month', {
      customer_name: '来月 太郎',
      guest_count: 4,
      starts_at: '2026-11-05T10:00:00.000Z',
      ends_at: '2026-11-05T12:00:00.000Z',
      table_id: 't3',
      confirmation_revision: 5,
    })
    fixture.reservationsDay.mockResolvedValue({ data: { date: '2026-10-10', reservations: todayRows } })
    fixture.snapshot
      .mockResolvedValueOnce({
        success: true,
        data: snapshotWithRevisions({ reservations: todayRows, reservationTotal: 1 }),
      })
      .mockResolvedValueOnce({
        success: true,
        data: snapshotWithRevisions({
          tables: baseTables.map(t => (t.id === 't3' ? { ...t, confirmation_revision: 4 } : { ...t, confirmation_revision: 1 })),
          reservations: [...todayRows, nextMonthRow],
          reservationTotal: 2,
        }),
      })
      .mockResolvedValue({
        success: true,
        data: snapshotWithRevisions({
          tables: baseTables.map(t => (t.id === 't3' ? { ...t, is_active: 0, confirmation_revision: 5 } : { ...t, confirmation_revision: 1 })),
          reservations: [],
          reservationTotal: 0,
        }),
      })

    await openFloorMap()
    fireEvent.click(document.querySelector('[data-floor-table="t3"]') as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'この卓を止める' }))

    const dialog = await screen.findByRole('dialog', { name: /卓「T3・窓側4人卓」を止めますか/ })
    await waitFor(() => expect(dialog.textContent).toContain('これから先の予約が 2 件あります'))
    expect(dialog.textContent).toContain('来月 太郎')

    fireEvent.click(within(dialog).getByRole('button', { name: '予約を移して止める' }))

    await waitFor(() =>
      expect(fixture.stopTable).toHaveBeenCalledWith(
        'account-1',
        't3',
        expect.objectContaining({
          storeId: 'store-1',
          expectedTableRevision: 4,
          reservations: [
            { id: 'r-today', expectedRevision: 2, targetTableId: 't4' },
            { id: 'r-next-month', expectedRevision: 5, targetTableId: 't4' },
          ],
        }),
      ),
    )
  })

  it('卓停止が409競合で断られたら理由と読み直すを出し、読み直すで台帳を再取得する', async () => {
    fixture.stopTable.mockRejectedValueOnce(
      new ApiError(409, 'linked_seat_review', 'linked_seat_review', {
        reason: 'この卓を連結席として使う予約が1件あります。予約台帳で卓を付け替えてから止めてください',
      }),
    )
    const soloToday = [
      reservation('r-solo', {
        customer_name: '山田 花子',
        guest_count: 4,
        starts_at: at(0, 18, 30),
        ends_at: at(0, 20, 30),
        table_id: 't3',
        confirmation_revision: 1,
      }),
    ]
    fixture.reservationsDay.mockResolvedValue({ data: { date: '2026-10-10', reservations: soloToday } })
    fixture.snapshot.mockResolvedValue({
      success: true,
      data: snapshotWithRevisions({ reservations: soloToday, reservationTotal: 1 }),
    })

    await openFloorMap()
    fireEvent.click(document.querySelector('[data-floor-table="t3"]') as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'この卓を止める' }))

    const dialog = await screen.findByRole('dialog', { name: /卓「T3・窓側4人卓」を止めますか/ })
    const submitBtn = await within(dialog).findByRole('button', { name: '予約を移して止める' })
    await waitFor(() => expect(submitBtn).toHaveProperty('disabled', false))
    fireEvent.click(submitBtn)

    expect(await within(dialog).findByText(/連結席として使う予約が1件あります/)).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '予約を移して止める' })).toHaveProperty('disabled', true)

    const callsBeforeReload = fixture.snapshot.mock.calls.length
    fireEvent.click(within(dialog).getByRole('button', { name: '読み直す' }))
    await waitFor(() => expect(fixture.snapshot.mock.calls.length).toBeGreaterThan(callsBeforeReload))
    expect(screen.queryByRole('dialog', { name: /を止めますか/ })).toBeNull()
  })

  it('予約を任された担当者は予約追加だけ使えて卓の停止はロックされ、閲覧のみは両方ともロックされる', async () => {
    role.value = verifiedStaffRole('staff', ['/restaurant-test/reservations'])
    await openFloorMap()
    fireEvent.click(document.querySelector('[data-floor-table="t3"]') as HTMLElement)

    const staffAdd = screen.getByRole('button', { name: 'この卓に予約を入れる' })
    const staffStop = screen.getByRole('button', { name: 'この卓を止める' })
    expect(staffAdd.getAttribute('aria-disabled')).toBeNull()
    expect(staffStop.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(staffStop)
    expect(screen.queryByRole('dialog', { name: /を止めますか/ })).toBeNull()
    expect(fixture.stopTable).not.toHaveBeenCalled()

    cleanup()
    role.value = verifiedStaffRole('viewer')
    await openFloorMap()
    fireEvent.click(document.querySelector('[data-floor-table="t3"]') as HTMLElement)

    const viewerAdd = screen.getByRole('button', { name: 'この卓に予約を入れる' })
    const viewerStop = screen.getByRole('button', { name: 'この卓を止める' })
    expect(viewerAdd.getAttribute('aria-disabled')).toBe('true')
    expect(viewerStop.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(viewerAdd)
    fireEvent.click(viewerStop)
    expect(screen.queryByRole('dialog', { name: '予約を入れる' })).toBeNull()
    expect(screen.queryByRole('dialog', { name: /を止めますか/ })).toBeNull()
  })

  it('複数フロアがある店舗では階・エリアの切替を出し、階を切り替えると卓の選択を解除して今日の確認へ戻す', async () => {
    const secondFloor = makeFloor('floor-2', '2階', [
      { id: 'pa', code: '個室A', label: '個室', x: 100, y: 100, capacity: 8 },
    ])
    fixture.floors.mockResolvedValue({ success: true, data: [mainFloor(), secondFloor] })

    await openFloorMap()
    const floorGroup = screen.getByRole('group', { name: '階・エリア' })
    expect(within(floorGroup).getByRole('button', { name: '1階' })).toBeTruthy()
    expect(within(floorGroup).getByRole('button', { name: '2階' })).toBeTruthy()

    fireEvent.click(document.querySelector('[data-floor-table="t3"]') as HTMLElement)
    expect(screen.getByRole('heading', { name: 'T3 窓側4人卓（4席）' })).toBeTruthy()

    await act(async () => {
      fireEvent.click(within(floorGroup).getByRole('button', { name: '2階' }))
    })
    await waitFor(() => {
      expect(document.querySelector('[data-floor-table="pa"]')).not.toBeNull()
    })
    expect(screen.getByRole('heading', { name: '今日の確認' })).toBeTruthy()
  })

  it('予約が0件の日でも座席表タブだけは大きな空状態を出さず1行の控えめな案内帯にし、卓選択や予約元の絞り込みも効く', async () => {
    fixture.reservationsDay.mockResolvedValue({ data: { date: '2026-10-10', reservations: [] } })
    fixture.snapshot.mockResolvedValue({
      success: true,
      data: snapshotWithRevisions({ reservations: [], reservationTotal: 0 }),
    })

    render(
      <>
        <ToastHost />
        <ReservationsPage />
      </>,
    )
    await screen.findByRole('button', { name: '座席表' })
    expect(screen.queryByText('予約はまだありません')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '座席表' }))
    await waitFor(() => {
      expect(document.querySelector('[data-floor-table="t3"]')).not.toBeNull()
    })

    expect(document.querySelector('[data-list-state="empty"]')).toBeNull()
    const emptyText = screen.getByText('予約はまだありません')
    const compactBand = emptyText.closest('[data-design-part="notice"]') as HTMLElement
    expect(compactBand).not.toBeNull()
    expect(compactBand.getAttribute('data-compact')).toBe('true')
    expect(compactBand.textContent).toContain('卓を押すとこの卓に予約を入れられます')

    const t3 = document.querySelector('[data-floor-table="t3"]') as HTMLElement
    fireEvent.click(t3)
    expect(t3.getAttribute('data-selected')).toBe('true')
    expect(screen.getByRole('heading', { name: 'T3 窓側4人卓（4席）' })).toBeTruthy()
    expect(screen.getByText('この卓の今日の予約はありません。')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'この卓に予約を入れる' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'この卓を止める' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '時間×卓' }))
    expect(screen.queryByText('予約はまだありません')).toBeNull()

    cleanup()
    window.history.replaceState({}, '', '/restaurant-test/reservations?source=line')
    render(
      <>
        <ToastHost />
        <ReservationsPage />
      </>,
    )
    fireEvent.click(await screen.findByRole('button', { name: '座席表' }))
    const filteredText = await screen.findByText('条件に合う予約はありません')
    const filteredBand = filteredText.closest('[data-design-part="notice"]') as HTMLElement
    expect(filteredBand.getAttribute('data-compact')).toBe('true')
    expect(filteredBand.textContent).toContain('予約元の条件を変えて確認してください')
  })

  it('座席表を1画面に収める縮小指定は予約0件の日だけ付き、予約がある日は従来どおり付かない', async () => {
    await openFloorMap()
    const busyDaySvg = document.querySelector('svg[aria-label="1階の座席表"]') as SVGSVGElement
    expect(busyDaySvg).not.toBeNull()
    expect(busyDaySvg.getAttribute('data-fit-screen')).toBeNull()

    cleanup()
    window.history.replaceState({}, '', '/restaurant-test/reservations?source=hotpepper')
    render(
      <>
        <ToastHost />
        <ReservationsPage />
      </>,
    )
    fireEvent.click(await screen.findByRole('button', { name: '座席表' }))
    await screen.findByText('条件に合う予約はありません')
    const filteredBusyDaySvg = document.querySelector('svg[aria-label="1階の座席表"]') as SVGSVGElement
    expect(filteredBusyDaySvg.getAttribute('data-fit-screen')).toBeNull()

    cleanup()
    window.history.replaceState({}, '', '/restaurant-test/reservations')
    fixture.reservationsDay.mockResolvedValue({ data: { date: '2026-10-10', reservations: [] } })
    fixture.snapshot.mockResolvedValue({
      success: true,
      data: snapshotWithRevisions({ reservations: [], reservationTotal: 0 }),
    })
    render(
      <>
        <ToastHost />
        <ReservationsPage />
      </>,
    )
    fireEvent.click(await screen.findByRole('button', { name: '座席表' }))
    await waitFor(() => {
      expect(document.querySelector('[data-floor-table="t3"]')).not.toBeNull()
    })
    const emptyDaySvg = document.querySelector('svg[aria-label="1階の座席表"]') as SVGSVGElement
    expect(emptyDaySvg.getAttribute('data-fit-screen')).toBe('true')
  })

  it('右欄カードが画面内に見えている時はスクロールせず、画面の下に隠れている時だけ穏やかにスクロールする', async () => {
    const originalInnerHeight = window.innerHeight
    const originalMatchMedia = window.matchMedia
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
    const scrollSpy = vi.fn()
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => false,
      })),
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollSpy })

    try {
      await openFloorMap()
      const sideContainer = document.querySelector('[data-ledger-side]') as HTMLElement
      expect(sideContainer).not.toBeNull()

      let cardBottom = 560
      vi.spyOn(sideContainer, 'getBoundingClientRect').mockImplementation(
        () => ({ top: cardBottom - 260, bottom: cardBottom, left: 0, right: 300, width: 300, height: 260, x: 0, y: cardBottom - 260, toJSON: () => ({}) }) as DOMRect,
      )

      const t3 = document.querySelector('[data-floor-table="t3"]') as HTMLElement
      fireEvent.click(t3)
      expect(screen.getByRole('heading', { name: 'T3 窓側4人卓（4席）' })).toBeTruthy()
      expect(scrollSpy).not.toHaveBeenCalled()

      fireEvent.keyDown(window, { key: 'Escape' })
      expect(screen.getByRole('heading', { name: '今日の確認' })).toBeTruthy()
      expect(scrollSpy).not.toHaveBeenCalled()

      cardBottom = 1140
      fireEvent.click(t3)
      expect(screen.getByRole('heading', { name: 'T3 窓側4人卓（4席）' })).toBeTruthy()
      expect(scrollSpy).toHaveBeenCalledTimes(1)
      expect(scrollSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'nearest' })

      fireEvent.keyDown(window, { key: 'Escape' })
      expect(scrollSpy).toHaveBeenCalledTimes(1)
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight })
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatchMedia })
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: originalScrollIntoView })
    }
  })

  it('動きを減らす設定では右欄カードが画面の下に隠れていてもアニメーションせず即座にスクロールする', async () => {
    const originalInnerHeight = window.innerHeight
    const originalMatchMedia = window.matchMedia
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
    const scrollSpy = vi.fn()
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => false,
      })),
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollSpy })

    try {
      await openFloorMap()
      const sideWrapper = document.querySelector('[data-ledger-side]') as HTMLElement
      expect(sideWrapper).not.toBeNull()

      vi.spyOn(sideWrapper, 'getBoundingClientRect').mockImplementation(
        () => ({ top: 910, bottom: 1170, left: 0, right: 860, width: 860, height: 260, x: 0, y: 910, toJSON: () => ({}) }) as DOMRect,
      )

      fireEvent.click(document.querySelector('[data-floor-table="t3"]') as HTMLElement)
      expect(screen.getByRole('heading', { name: 'T3 窓側4人卓（4席）' })).toBeTruthy()
      expect(scrollSpy).toHaveBeenCalledTimes(1)
      expect(scrollSpy).toHaveBeenCalledWith({ behavior: 'auto', block: 'nearest' })
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight })
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatchMedia })
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: originalScrollIntoView })
    }
  })
})

it('座席図は最初に全体表示で開き、手動で拡大できる', async () => {
 await openFloorMap()
 const frame=screen.getByRole('region',{name:'座席表の表示範囲'})
 const before=Number(frame.getAttribute('data-floor-scale'))
 fireEvent.click(screen.getByRole('button',{name:'全体を表示'}))
 expect(Number(frame.getAttribute('data-floor-scale'))).toBe(before)
 fireEvent.click(screen.getByRole('button',{name:'拡大'}))
 expect(Number(frame.getAttribute('data-floor-scale'))).toBeGreaterThan(before)
})
