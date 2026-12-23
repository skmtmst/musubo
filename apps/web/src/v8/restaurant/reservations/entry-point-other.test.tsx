// @vitest-environment happy-dom

import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'admin' | 'staff' | 'viewer',
  snapshot: vi.fn(),
  reservationsDay: vi.fn(),
  openingHours: vi.fn(),
  customerSearch: vi.fn(),
  customerHistory: vi.fn(),
  createReservation: vi.fn(),
  updateReservation: vi.fn(),
  holdReservation: vi.fn(),
  importReservation: vi.fn(),
  floors: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/restaurant-test/reservations',
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'account-1',
    selectedAccount: { id: 'account-1', name: '渋谷' },
    accounts: [{ id: 'account-1', name: '渋谷' }],
    loading: false,
  }),
}))

vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => fixture.role,
  useStaffIdentity: () => ({ id: 'staff-1', name: '担当者' }),
  usePermissionAccess: () => true,
  canWriteRole: (role: string | null) => role === 'owner' || role === 'admin' || role === 'staff',
  canManageRole: (role: string | null) => role === 'owner' || role === 'admin',
  permissionLockReason: (role: string | null, allowed: boolean) => (!allowed && role === 'viewer' ? '閲覧のみのため操作できません' : undefined),
}))

vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: () => ({ data: { style: 'restaurant' }, stale: false }),
}))

vi.mock('@/lib/api/helpers/reservation-board', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/api/helpers/reservation-board')>()
  return {
    ...original,
    reservationBoardApi: { ...original.reservationBoardApi, floors: (...args: unknown[]) => fixture.floors(...args) },
  }
})

vi.mock('@/lib/restaurant-test-api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/restaurant-test-api')>('@/lib/restaurant-test-api')
  return {
    ...actual,
    restaurantTestApi: {
      ...actual.restaurantTestApi,
      snapshot: (...args: unknown[]) => fixture.snapshot(...args),
      reservationsDay: (...args: unknown[]) => fixture.reservationsDay(...args),
      openingHours: (...args: unknown[]) => fixture.openingHours(...args),
      customerSearch: (...args: unknown[]) => fixture.customerSearch(...args),
      customerHistory: (...args: unknown[]) => fixture.customerHistory(...args),
      createReservation: (...args: unknown[]) => fixture.createReservation(...args),
      updateReservation: (...args: unknown[]) => fixture.updateReservation(...args),
      holdReservation: (...args: unknown[]) => fixture.holdReservation(...args),
      importReservation: (...args: unknown[]) => fixture.importReservation(...args),
    },
  }
})

import { api, ApiError } from '@/lib/api'
import { ReservationSource } from '@/components/shared/booking-presentation'
import ReservationDetailDialog, { detailCourse } from '@/v8/restaurant-reservations/detail-dialog'
import { sideSourceName, toToday as adaptDashboardToday } from '@/v8/style-dashboard/adapter'
import { restaurantRow } from '@/v8/style-dashboard/restaurant-today'
import { reservation, snapshotOf, store, tables } from '../booking-kit/test-data'
import ReservationsPage from './reservations'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { reservationSourceKey, sourceName } from './format'

const allOpenHours = Array.from({ length: 7 }, (_, weekday) => ({
  weekday,
  periods: [{ opensAt: '17:00', closesAt: '23:00' }],
}))

beforeEach(() => {
  vi.spyOn(api.accountSettings, 'getAllergyOptions').mockResolvedValue({success:true,data:{options:['卵','乳'],version:1}})
  fixture.role = 'owner'
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
  fixture.floors.mockResolvedValue([])
  fixture.openingHours.mockResolvedValue({
    data: { storeId: store.id, hours: allOpenHours, version: 1, updatedBy: null, updatedAt: null },
  })
  fixture.customerSearch.mockResolvedValue({ data: [] })
  fixture.customerHistory.mockResolvedValue({ data: { visitCount: 0, visits: [] } })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('予約の入口「その他」の保存・読み直し・表示・閲覧のみ・失敗時', () => {
  it('予約台帳で「その他」を選んで保存すると source=manual・entryPoint=other で送り、読み直し後に台帳と詳細で「その他」と表示する', async () => {
    const savedOther = reservation('r-other-1', {
      source: 'manual',
      entry_point: 'other',
      customer_name: 'その他 花子',
      starts_at: '2026-10-10T10:00:00.000Z',
      ends_at: '2026-10-10T12:00:00.000Z',
      table_id: 't2',
      note: null,
    })
    let created = false
    fixture.snapshot.mockImplementation(async () => ({
      success: true,
      data: snapshotOf({
        reservations: created ? [savedOther] : [],
        reservationTotal: created ? 1 : 0,
      }),
    }))
    fixture.reservationsDay.mockImplementation(async () => ({
      success: true,
      data: { date: '2026-10-10', reservations: created ? [savedOther] : [], closures: [] },
    }))
    fixture.createReservation.mockImplementation(async () => {
      created = true
      return {
        success: true,
        data: { id: savedOther.id, tableId: 't2', source: 'manual', entryPoint: 'other', lineNotice: { sent: false, reason: null } },
      }
    })

    render(<ReservationsPage />)

    const openBtn = await screen.findByRole('button', { name: '予約を入れる' })
    fireEvent.click(openBtn)

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    await waitFor(() => expect((within(dialog).getByLabelText('時間') as HTMLInputElement).value).not.toBe(''))

    fireEvent.click(within(dialog).getByRole('button', { name: 'その他' }))
    fireEvent.change(within(dialog).getByLabelText('お名前'), { target: { value: 'その他 花子' } })

    const submit = within(dialog).getByRole('button', { name: '予約を入れる' })
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)

    await waitFor(() => {
      expect(fixture.createReservation).toHaveBeenCalledWith(
        'account-1',
        expect.objectContaining({
          storeId: store.id,
          source: 'manual',
          entryPoint: 'other',
          customerName: 'その他 花子',
        }),
      )
    })

    // 読み直し後、右列「次の予約」の予約元札に「その他」が表示され、詳細ダイアログでも「その他 から」と出る
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '予約を入れる' })).toBeNull())
    expect(await screen.findByText('その他')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '詳細を見る' }))
    const detail = await screen.findByRole('dialog')
    expect(detail.textContent).toContain('席のみ・その他 から')
  })

  it('1件入れたあと続けて「予約を入れる」を開いても、処理中のままにならず閉じられる', async () => {
    const empty = { success: true, data: snapshotOf({ reservations: [], reservationTotal: 0 }) }
    const saved = { success: true, data: { id: 'new-1', tableId: 't2', lineNotice: { sent: false, reason: null } } }
    let finishReload: () => void = () => undefined
    let created = false
    fixture.snapshot.mockImplementation(() => created ? new Promise((resolve) => { finishReload = () => resolve(empty) }) : Promise.resolve(empty))
    fixture.reservationsDay.mockResolvedValue({ success: true, data: { date: '2026-10-10', reservations: [], closures: [] } })
    fixture.createReservation.mockImplementation(async () => { created = true; return saved })
    render(<ReservationsPage />)
    fireEvent.click(await screen.findByRole('button', { name: '予約を入れる' }))
    const first = await screen.findByRole('dialog', { name: '予約を入れる' })
    await waitFor(() => expect((within(first).getByLabelText('時間') as HTMLInputElement).value).not.toBe(''))
    fireEvent.change(within(first).getByLabelText('お名前'), { target: { value: '見本 一郎' } })
    const submit = within(first).getByRole('button', { name: '予約を入れる' })
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '予約を入れる' })).toBeNull())

    await act(async () => { finishReload() })
    const reopen = screen.getByRole('button', { name: '予約を入れる' })
    await waitFor(() => expect(reopen.hasAttribute('disabled')).toBe(false))
    fireEvent.click(reopen)
    const second = await screen.findByRole('dialog', { name: '予約を入れる' })
    expect(within(second).queryByText('処理中…')).toBeNull()
    fireEvent.click(within(second).getByRole('button', { name: '閉じる' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '予約を入れる' })).toBeNull())
  })

  it('保存が失敗した時は窓を閉じずに「その他」の選択と入力を残し、再読み込みで消さない', async () => {
    fixture.snapshot.mockResolvedValue({ success: true, data: snapshotOf({ reservations: [], reservationTotal: 0 }) })
    fixture.reservationsDay.mockResolvedValue({ success: true, data: { date: '2026-10-10', reservations: [], closures: [] } })
    fixture.createReservation.mockRejectedValueOnce(new ApiError(500, '保存に失敗しました'))

    render(<ReservationsPage />)

    fireEvent.click(await screen.findByRole('button', { name: '予約を入れる' }))
    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    await waitFor(() => expect((within(dialog).getByLabelText('時間') as HTMLInputElement).value).not.toBe(''))

    const otherBtn = within(dialog).getByRole('button', { name: 'その他' })
    fireEvent.click(otherBtn)
    const nameInput = within(dialog).getByLabelText('お名前') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: '失敗保持 太郎' } })

    const submit = within(dialog).getByRole('button', { name: '予約を入れる' })
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)

    await waitFor(() => expect(fixture.createReservation).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('dialog', { name: '予約を入れる' })).toBeTruthy()
    expect(otherBtn.getAttribute('aria-pressed')).toBe('true')
    expect(nameInput.value).toBe('失敗保持 太郎')
  })

  it('閲覧のみ権限では作成ボタンを押せない形にしつつ、既存の入口「その他」の予約を一覧・詳細で「その他」として閲覧できる', async () => {
    fixture.role = verifiedStaffRole('viewer')
    const savedOther = reservation('r-other-viewer', {
      source: 'manual',
      entry_point: 'other',
      customer_name: '閲覧 対象客',
      starts_at: '2026-10-10T10:00:00.000Z',
      ends_at: '2026-10-10T12:00:00.000Z',
      table_id: 't2',
      note: null,
    })
    fixture.snapshot.mockResolvedValue({
      success: true,
      data: snapshotOf({ reservations: [savedOther], reservationTotal: 1 }),
    })
    fixture.reservationsDay.mockResolvedValue({
      success: true,
      data: { date: '2026-10-10', reservations: [savedOther], closures: [] },
    })

    render(<ReservationsPage />)

    expect(await screen.findByText('その他')).toBeTruthy()
    const create = screen.getByRole('button', { name: '予約を入れる' })
    expect(create.hasAttribute('data-permission-locked')).toBe(true)
    fireEvent.click(create)
    expect(screen.queryByRole('dialog', { name: '予約を入れる' })).toBeNull()

    // 一覧タブに切り替えても予約元列に「その他」が表示される
    fireEvent.click(screen.getByRole('button', { name: '一覧' }))
    const table = await screen.findByRole('table')
    expect(within(table).getByText('その他')).toBeTruthy()
  })

  it('共通の予約元部品・詳細・業種ダッシュボード変換のすべてで entryPoint=other を「その他」と出し、既存の manual（NULL）と区別する', () => {
    const otherRow = reservation('r-1', { source: 'manual', entry_point: 'other', note: null })
    const legacyManualRow = reservation('r-2', { source: 'manual', entry_point: null, note: null })

    expect(sourceName(otherRow.source, otherRow.entry_point)).toBe('その他')
    expect(sourceName(legacyManualRow.source, legacyManualRow.entry_point)).toBe('手動')
    expect(reservationSourceKey(otherRow)).toBe('other')
    expect(reservationSourceKey(legacyManualRow)).toBe('manual')
    expect(detailCourse(otherRow, null)).toBe('席のみ・その他 から')
    expect(restaurantRow(otherRow).sub).toBe('その他')
    expect(restaurantRow(legacyManualRow).sub).toBe('手動')
    expect(sideSourceName('restaurant', 'manual', 'other')).toBe('その他')
    expect(sideSourceName('restaurant', 'manual', null)).toBe('手動')

    const { container } = render(
      <div>
        <ReservationSource value="manual" entryPoint="other" />
        <ReservationDetailDialog
          inline
          reservation={otherRow}
          accountId="account-1"
          tables={tables}
          courses={[]}
          busy={false}
          canWrite={false}
          onClose={vi.fn()}
          onCancel={vi.fn()}
          onRestore={vi.fn()}
          onEdit={vi.fn()}
        />
      </div>,
    )
    expect(container.querySelectorAll('[data-entry-point="other"]').length).toBeGreaterThanOrEqual(2)

    const adapted = adaptDashboardToday(
      'restaurant',
      {
        style: 'restaurant',
        range: 'today',
        from: '2026-10-10T00:00:00.000Z',
        to: '2026-10-11T00:00:00.000Z',
        timeZone: 'Asia/Tokyo',
        asOf: '2026-10-10T03:00:00.000Z',
        metrics: {},
        previous: {},
        newBookings: [
          {
            id: 'b-other',
            kind: 'restaurant',
            friendId: null,
            personKey: 'reservation:b-other',
            name: '新着 その他',
            startsAt: '2026-10-10T10:00:00.000Z',
            endsAt: '2026-10-10T12:00:00.000Z',
            requestedAt: '2026-10-10T02:00:00.000Z',
            status: 'confirmed',
            staffId: null,
            version: 1,
            updatedAt: '2026-10-10T02:00:00.000Z',
            menuId: null,
            menuName: null,
            storeId: 'store-1',
            slotId: 't2',
            partySize: 2,
            price: 0,
            visited: false,
            attendance: null,
            held: false,
            meetingMode: null,
            meetingUrl: null,
            location: null,
            outcome: null,
            source: 'manual',
            entryPoint: 'other',
            refCode: null,
            designation: null,
            cancelledAt: null,
          },
        ],
        attention: [],
      },
      {
        style: 'restaurant',
        range: 'today',
        from: '2026-10-10T00:00:00.000Z',
        to: '2026-10-11T00:00:00.000Z',
        timeZone: 'Asia/Tokyo',
        days: [{ date: '2026-10-10', bookings: 1, people: 2 }],
        columns: [{ id: 't2', name: '2人卓', kind: 'table' }],
        entries: [
          {
            id: 'restaurant:b-other',
            kind: 'restaurant',
            columnIds: ['t2'],
            startsAt: '2026-10-10T10:00:00.000Z',
            endsAt: '2026-10-10T12:00:00.000Z',
            title: '席のみ',
            booking: {
              id: 'b-other',
              kind: 'restaurant',
              friendId: null,
              personKey: 'reservation:b-other',
              name: '新着 その他',
              startsAt: '2026-10-10T10:00:00.000Z',
              endsAt: '2026-10-10T12:00:00.000Z',
              requestedAt: '2026-10-10T02:00:00.000Z',
              status: 'confirmed',
              staffId: null,
              version: 1,
              updatedAt: '2026-10-10T02:00:00.000Z',
              menuId: null,
              menuName: null,
              storeId: 'store-1',
              slotId: 't2',
              partySize: 2,
              price: 0,
              visited: false,
              attendance: null,
              held: false,
              meetingMode: null,
              meetingUrl: null,
              location: null,
              outcome: null,
              source: 'manual',
              entryPoint: 'other',
              refCode: null,
              designation: null,
              cancelledAt: null,
            },
          },
        ],
        closures: [],
        availability: { status: 'available', resources: [], slots: [], closedDates: [] },
      },
      '2026-10-10',
      'today',
      new Date('2026-10-10T03:00:00.000Z'),
    )
    expect(adapted.rows[0].sub).toBe('その他')
    expect(adapted.side.find((c) => c.id === 'new')?.bookings?.[0]?.sourceName).toBe('その他')
  })
})
