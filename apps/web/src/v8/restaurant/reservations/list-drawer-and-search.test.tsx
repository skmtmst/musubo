// @vitest-environment happy-dom

import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '@/lib/api'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { at, reservation, snapshotOf, tables } from '../booking-kit/test-data'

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
}))
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))

vi.mock('@/lib/api/helpers/reservation-board', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/api/helpers/reservation-board')>()
  return { ...original, reservationBoardApi: { ...original.reservationBoardApi, floors: fixture.floors } }
})
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
  usePathname: () => '/restaurant-test/reservations',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1', accounts: [] }) }))
vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ data: { style: 'restaurant' }, stale: false }) }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(),
  useStaffIdentity: () => ({ id: 'staff-1' }),
  useStaffRole: () => role.value,
  canManageRole: (r: string | null) => r === 'owner' || r === 'admin',
}))

import ReservationsPage from './reservations'

const sampleRows = () => [
  reservation('r-seated', {
    customer_name: '山田 太郎',
    customer_phone: '090-1234-5678',
    line_uid: 'U-line-1',
    source: 'line',
    course_name: 'QA-1209-季節のコース',
    guest_count: 2,
    starts_at: at(0, 18),
    ends_at: at(0, 20),
    table_id: 't1',
    status: 'confirmed',
    allergy_note: 'えび',
    note: null,
  }),
  reservation('r-unseated', {
    customer_name: '鈴木 一郎',
    customer_phone: null,
    line_uid: null,
    source: 'manual',
    guest_count: 3,
    starts_at: at(0, 19),
    ends_at: at(0, 21),
    table_id: null,
    table_label: null,
    status: 'confirmed',
    allergy_note: null,
    note: 'ウォークイン',
  }),
  reservation('r-visited', {
    customer_name: '高橋 美咲',
    customer_phone: '080-9999-1111',
    line_uid: null,
    source: 'phone',
    guest_count: 4,
    starts_at: at(0, 19, 30),
    ends_at: at(0, 21, 30),
    table_id: 't3',
    status: 'visited',
    arrived_at: at(0, 19, 32),
    allergy_note: null,
    note: null,
  }),
]

beforeEach(() => {
  vi.spyOn(api.accountSettings, 'getAllergyOptions').mockResolvedValue({success:true,data:{options:['卵','乳'],version:1}})
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
  window.history.replaceState({}, '', '/restaurant-test/reservations?view=list')
  role.value = verifiedStaffRole('owner')
  const rows = sampleRows()
  fixture.floors.mockResolvedValue({ success: true, data: [] })
  fixture.snapshot.mockImplementation(async (_accountId: string, query?: { search?: string }) => {
    const q = query?.search?.trim() ?? ''
    const filtered = q
      ? rows.filter((r) => r.customer_name.replace(/\s+/g, '').includes(q.replace(/\s+/g, '')) || (r.customer_phone ?? '').replace(/-/g, '').includes(q.replace(/-/g, '')))
      : rows
    return { success: true, data: snapshotOf({ tables, reservations: filtered, reservationTotal: filtered.length }) }
  })
  fixture.reservationsDay.mockResolvedValue({ data: { date: '2026-10-10', reservations: rows, closures: [] } })
  fixture.openingHours.mockResolvedValue({
    data: {
      storeId: 'store-1',
      hours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '17:00', closesAt: '23:00' }] })),
      version: 1,
      updatedBy: null,
      updatedAt: null,
    },
  })
  fixture.updateReservation.mockResolvedValue({ success: true })
  fixture.attendance.mockResolvedValue({ success: true, data: { stamp: { status: 'recorded', count: 3 } } })
  fixture.customerHistory.mockResolvedValue({ data: { visitCount: 4, visits: [{ starts_at: '2026-09-25T09:00:00.000Z' }] } })
})

afterEach(() => {
  cleanup()
  clearToastsForTest()
  verifiedStaffRole(null)
  forgetSessionSnapshot()
  window.history.replaceState({}, '', '/')
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('予約台帳「一覧」の平らな表・検索・件数切替・詳細ドロワー', () => {
  it('詳細の引き出しで、お客さまのご要望と店内メモを別の項目に分け、改行を残す', async () => {
    const [first] = sampleRows()
    fixture.snapshot.mockResolvedValue({ success: true, data: snapshotOf({ tables, reservations: [{ ...first, source: 'line', note: '窓側を希望', staff_memo: '長居ぎみ\n早めに会計' }], reservationTotal: 1 }) })
    render(<ReservationsPage />)
    fireEvent.click(await screen.findByRole('button', { name: '山田 太郎' }))
    const drawer = await screen.findByRole('dialog', { name: '予約の詳細' })
    const value = (label: string) => within(drawer).getByText(label).parentElement!.querySelector('dd')!.textContent
    expect(value('ご要望')).toBe('窓側を希望')
    expect(value('店内メモ')).toBe('長居ぎみ\n早めに会計')
  })

  it('平らな表（日時・お客さま・アレルギー・人数・卓・経路・状態）を描き、未配席は卓「—」と未配席バッジ、1ページでも件数切替を出す', async () => {
    render(<ReservationsPage />)
    const table = await screen.findByRole('table', { name: '予約の一覧' })
    const headers = within(table).getAllByRole('columnheader').map((th) => th.textContent?.trim())
    expect(headers).toEqual(['日時', 'お客さま', 'アレルギー', '人数', '卓', '経路', '状態', '操作'])

    const unseatedRow = screen.getByRole('button', { name: '鈴木 一郎' }).closest('tr')!
    const cells = within(unseatedRow).getAllByRole('cell')
    expect(cells[2].textContent).toBe('未回答')
    expect(cells[3].textContent).toBe('3名')
    expect(cells[4].textContent).toBe('—')
    expect(cells[5].textContent).toBe('ウォークイン')
    expect(cells[6].textContent).toBe('未配席')

    const seatedRow = screen.getByRole('button', { name: '山田 太郎' }).closest('tr')!
    expect(within(seatedRow).getByText('QA-1209-季節のコース')).toBeTruthy()
    expect(within(seatedRow).getAllByRole('cell')[6].textContent).toBe('確定')

    // 1ページ（3件）でも下の件数文と 10/20/50 の表示件数切替が出る
    expect(screen.getByText(/3件中 1〜3件/)).toBeTruthy()
    const pageSizeButtons = screen.getAllByRole('button', { name: '表示件数' })
    expect(pageSizeButtons.length).toBeGreaterThan(0)
    expect(pageSizeButtons[0].textContent).toContain('20件表示')

    fireEvent.click(pageSizeButtons[pageSizeButtons.length - 1])
    fireEvent.click(within(await screen.findByRole('option', { name: '50件表示' })).getByRole('button'))
    await waitFor(() => expect(fixture.snapshot).toHaveBeenCalledWith('account-1', expect.objectContaining({ limit: 50, offset: 0 })))
  })

  it('名前・電話番号検索と期間「今日」で絞り込み、0件のときも空の顧客カルテカードを出さない', async () => {
    render(<ReservationsPage />)
    await screen.findByRole('button', { name: '山田 太郎' })

    // 期間「今日」を選べる
    fireEvent.click(screen.getByRole('button', { name: '期間' }))
    fireEvent.click(within(await screen.findByRole('option', { name: '今日' })).getByRole('button'))
    await waitFor(() =>
      expect(fixture.snapshot).toHaveBeenCalledWith(
        'account-1',
        expect.objectContaining({
          from: '2026-10-09T15:00:00.000Z',
          to: '2026-10-10T15:00:00.000Z',
        }),
      ),
    )

    // 検索欄から電話番号で探す（SearchField のデバウンス）
    const searchInput = screen.getByRole('searchbox', { name: '名前・電話番号で探す' })
    fireEvent.change(searchInput, { target: { value: '080-9999' } })
    await waitFor(() =>
      expect(fixture.snapshot).toHaveBeenCalledWith(
        'account-1',
        expect.objectContaining({ search: '080-9999', offset: 0 }),
      ),
    )
    await waitFor(() => expect(screen.queryByRole('button', { name: '山田 太郎' })).toBeNull())
    expect(screen.getByRole('button', { name: '高橋 美咲' })).toBeTruthy()

    // 0件検索で絞り込み空状態になり、空の「顧客カルテ」カードは出ない
    fireEvent.change(searchInput, { target: { value: '該当なし9999' } })
    await waitFor(() => expect(screen.getByText('条件に合う予約はありません')).toBeTruthy())
    expect(document.body.textContent).not.toContain('顧客カルテ')
  })

  it('行を押すと詳細ドロワーで食事情報と顧客カルテ（空の値は「—」）を出し、閲覧のみでは変更操作を理由つきで止める', async () => {
    role.value = verifiedStaffRole('viewer')
    render(<ReservationsPage />)
    const unseatedBtn = await screen.findByRole('button', { name: '鈴木 一郎' })
    expect(screen.queryByRole('dialog', { name: '予約の詳細' })).toBeNull()

    // 行そのものを押しても開く
    fireEvent.click(unseatedBtn.closest('tr')!)
    const drawer = await screen.findByRole('dialog', { name: '予約の詳細' })
    expect(within(drawer).getByRole('heading', { name: 'お客さまの食事情報' })).toBeTruthy()
    const karteHeading = within(drawer).getByRole('heading', { name: '顧客カルテ' })
    const karteSection = karteHeading.closest('section')!
    // 電話・LINE・来店履歴・メモがいずれも未登録の予約はすべて「—」になる
    const values = [...karteSection.querySelectorAll('dd')].map((dd) => dd.textContent)
    expect(values).toEqual(['—', '—', '—', '—'])
    // 閲覧のみでも来店のボタンは残し、理由つきで押せない
    expect(within(drawer).getByRole('button', { name: '来店にする' }).hasAttribute('data-permission-locked')).toBe(true)
    expect(within(drawer).queryByRole('button', { name: '内容を変更する' })).toBeNull()
  })

  it('行末「…」から直接来店・退店を記録でき、競合失敗時はエラーを知らせて一覧を読み直す', async () => {
    render(<><ReservationsPage /><ToastHost /></>)
    const confirmRow = (await screen.findByRole('button', { name: '山田 太郎' })).closest('tr')!
    fireEvent.click(within(confirmRow).getByRole('button', { name: '山田 太郎のその他操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '来店にする' }))

    await waitFor(() =>
      expect(fixture.attendance).toHaveBeenCalledWith(
        'account-1',
        'r-seated',
        expect.objectContaining({ action: 'visited', expectedVersion: 1 }),
      ),
    )
    expect(await screen.findByText(/来店スタンプ 3 個を確認しました。/)).toBeTruthy()

    // 来店中の行には「退店にする」が出て、409競合時はエラー通知＋再読込を行う
    const beforeSnapshotCalls = fixture.snapshot.mock.calls.length
    fixture.attendance.mockRejectedValueOnce(new ApiError(409, '競合', 'version_conflict'))
    const visitedRow = screen.getByRole('button', { name: '高橋 美咲' }).closest('tr')!
    fireEvent.click(within(visitedRow).getByRole('button', { name: '高橋 美咲のその他操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '退店にする' }))
    const checkout = await screen.findByRole('dialog', { name: '退店にしますか？' })
    expect(fixture.attendance).toHaveBeenCalledTimes(1)
    fireEvent.change(within(checkout).getByRole('textbox'), { target: { value: '8600' } })
    fireEvent.click(within(checkout).getByRole('button', { name: '退店にする', exact: true }))

    await waitFor(() =>
      expect(
        within(screen.getByRole('status', { name: '知らせ' })).getByText(
          'ほかの操作で予約が変わりました。読み直してから、もう一度選んでください。',
        ),
      ).toBeTruthy(),
    )
    await waitFor(() => expect(fixture.snapshot.mock.calls.length).toBeGreaterThan(beforeSnapshotCalls))
  })

  it.each(['row', 'drawer'] as const)('%sの退店は会計窓で金額を入力してから1回だけ記録する', async (entry) => {
    render(<ReservationsPage />)
    const name = await screen.findByRole('button', { name: '高橋 美咲' })
    if (entry === 'row') {
      fireEvent.click(within(name.closest('tr')!).getByRole('button', { name: '高橋 美咲のその他操作' }))
      fireEvent.click(screen.getByRole('menuitem', { name: '退店にする' }))
    } else {
      fireEvent.click(name)
      const drawer = await screen.findByRole('dialog', { name: '予約の詳細' })
      fireEvent.click(within(drawer).getByRole('button', { name: '退店にする', exact: true }))
    }
    const checkout = await screen.findByRole('dialog', { name: '退店にしますか？' })
    expect(fixture.attendance).not.toHaveBeenCalled()
    fireEvent.change(within(checkout).getByRole('textbox'), { target: { value: '8600' } })
    fireEvent.click(within(checkout).getByRole('button', { name: '退店にする', exact: true }))
    await waitFor(() => expect(fixture.attendance).toHaveBeenCalledWith('account-1', 'r-visited', expect.objectContaining({ action: 'depart', checkoutAmount: 8600, requestId: expect.any(String), expectedVersion: 1 })))
    expect(fixture.attendance).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '退店にしますか？' })).toBeNull())
  })

  it('一覧の会計窓を開いた後に権限が変わると窓を閉じ、金額を送信しない', async () => {
    const mounted = render(<ReservationsPage />)
    const name = await screen.findByRole('button', { name: '高橋 美咲' })
    fireEvent.click(within(name.closest('tr')!).getByRole('button', { name: '高橋 美咲のその他操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '退店にする' }))
    const checkout = await screen.findByRole('dialog', { name: '退店にしますか？' })
    fireEvent.change(within(checkout).getByRole('textbox'), { target: { value: '8600' } })
    role.value = verifiedStaffRole('viewer')
    mounted.rerender(<ReservationsPage />)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '退店にしますか？' })).toBeNull())
    expect(fixture.attendance).not.toHaveBeenCalled()
  })

  it('予約を任されていない担当者の一覧は、行の操作を理由つきの押せない形で残す', async () => {
    role.value = verifiedStaffRole('staff')
    render(<ReservationsPage />)
    fireEvent.click(await screen.findByRole('button', { name: '山田 太郎のその他操作' }))
    expect(screen.getByRole('menuitem', { name: '取消' }).getAttribute('aria-disabled')).toBe('true')
  })

  it('閲覧のみの担当者は名前・電話番号で検索して一覧と詳細ドロワーを見られ、出ている押せないボタンは灰色と理由の吹き出しで止められる', async () => {
    role.value = verifiedStaffRole('viewer')
    render(<ReservationsPage />)
    await screen.findByRole('button', { name: '山田 太郎' })

    // 1. 閲覧のみでも名前・電話番号で検索でき、結果の行から詳細ドロワー（食事情報・顧客カルテ）を開いて確認できる
    const searchInput = screen.getByRole('searchbox', { name: '名前・電話番号で探す' })
    fireEvent.change(searchInput, { target: { value: '090-1234-5678' } })
    await waitFor(() =>
      expect(fixture.snapshot).toHaveBeenCalledWith(
        'account-1',
        expect.objectContaining({ search: '090-1234-5678', offset: 0 }),
      ),
    )
    expect(await screen.findByRole('button', { name: '山田 太郎' })).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('button', { name: '高橋 美咲' })).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: '山田 太郎' }))
    const drawer = await screen.findByRole('dialog', { name: '予約の詳細' })
    expect(within(drawer).getByRole('heading', { name: '顧客カルテ' })).toBeTruthy()
    expect(drawer.textContent).toContain('090-****-5678')
    // 詳細ドロワーの変更系ボタンは残し、理由つきで押せない。行の「…」は置かない
    expect(within(drawer).getByRole('button', { name: '来店にする' }).hasAttribute('data-permission-locked')).toBe(true)
    expect(within(drawer).queryByRole('button', { name: '内容を変更する' })).toBeNull()
    fireEvent.click(within(drawer).getByRole('button', { name: '閉じる' }))
    expect(screen.queryByRole('button', { name: /電話の予約を入れる/ })).toBeNull()
    expect(screen.queryByRole('button', { name: '山田 太郎のその他操作' })).toBeNull()

    // 2. 道具の段に出ている「受信データを試す」は灰色ロック（aria-disabled + data-permission-locked）と理由の吹き出しになり、押しても動かない
    const importBtn = screen.getByRole('button', { name: /受信データを試す/ })
    expect(importBtn.getAttribute('aria-disabled')).toBe('true')
    expect(importBtn.hasAttribute('data-permission-locked')).toBe(true)
    fireEvent.pointerEnter(importBtn, { pointerType: 'mouse' })
    expect((await screen.findByRole('tooltip')).textContent).toBe(PERMISSION_LOCK_REASON.viewer)
    fireEvent.click(importBtn)
    fireEvent.pointerLeave(importBtn, { pointerType: 'mouse' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(fixture.importReservation).not.toHaveBeenCalled()

    // 3. 予約が0件（絞り込みなし）の空状態に出る「予約を入れる」も灰色ロック＋理由の吹き出しで止められる
    fixture.snapshot.mockResolvedValue({ success: true, data: snapshotOf({ tables, reservations: [], reservationTotal: 0 }) })
    fireEvent.change(searchInput, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: '期間' }))
    fireEvent.click(within(await screen.findByRole('option', { name: 'すべての期間' })).getByRole('button'))
    const emptyCreateBtn = await screen.findByRole('button', { name: '予約を入れる' })
    expect(emptyCreateBtn.getAttribute('aria-disabled')).toBe('true')
    expect(emptyCreateBtn.hasAttribute('data-permission-locked')).toBe(true)
    fireEvent.pointerEnter(emptyCreateBtn, { pointerType: 'mouse' })
    expect((await screen.findByRole('tooltip')).textContent).toBe(PERMISSION_LOCK_REASON.viewer)
    fireEvent.click(emptyCreateBtn)
    expect(fixture.createReservation).not.toHaveBeenCalled()
  })
})
