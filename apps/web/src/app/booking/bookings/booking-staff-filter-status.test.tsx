// @vitest-environment happy-dom
/*
 * 予約管理の一覧で、URL で選んだ担当の絞り込みは、メニュー・担当の候補の読み込み中・失敗の時に
 * 「今は選べません」と言わない。読めなかった時は窓の「もう一度読み込む」で読み直せる。
 */
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const fixture = vi.hoisted(() => ({
  search: 'view=list&staff=staff-1',
  staffMe: vi.fn(),
  listRequests: vi.fn(),
  requestsSummary: vi.fn(),
  listMenus: vi.fn(),
  listStaff: vi.fn(),
  availabilityBatch: vi.fn(),
  availability: vi.fn(),
  getBooking: vi.fn(),
  decideRequest: vi.fn(),
  downloadLedgerCsv: vi.fn(),
}))

// 業種読取はこの試験の対象外。元の予約状態・権限・再読込の条件を保つ。
vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ data: { style: 'standard' }, error: null, reload: vi.fn() }) }))
vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  // 一覧タブを最初から開いた状態にする（?view=list と同じ）。
  useSearchParams: () => new URLSearchParams(fixture.search),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'account-a',
    selectedAccount: { id: 'account-a', name: 'テスト店', liffId: 'liff-a' },
  }),
}))

vi.mock('@/lib/api', async () => ({
  api: {
    staff: { me: fixture.staffMe },
  },
  bookingApi: {
    ...(await import('@/test-utils/booking-visit-api-mock')).bookingVisitApiMock(),
    listRequests: fixture.listRequests,
    requestsSummary: fixture.requestsSummary,
    listMenus: fixture.listMenus,
    listStaff: fixture.listStaff,
    getAvailabilityBatch: fixture.availabilityBatch,
    getAvailability: fixture.availability,
    getBooking: fixture.getBooking,
    decideRequest: fixture.decideRequest,
    downloadLedgerCsv: fixture.downloadLedgerCsv,
  },
}))

import BookingsPage from './page'

const summary = {
  total: 0, requested: 0, monthTotal: 0, monthConfirmed: 0,
  monthCancelled: 0, lastMonthTotal: 0, todayTotal: 0, weekTotal: 0,
  byMenu: [] as Array<{ name: string; total: number }>,
}

const menu = { id: 'menu-1', name: 'カット', is_active: 1, duration_minutes: 30 }
const staff = { id: 'staff-1', display_name: '山田', is_active: 1 }

beforeEach(() => {
  vi.clearAllMocks()
  // 台帳は同じタブの保存へ条件を残す。新しいタブ相当の前提にする。
  window.sessionStorage.clear()
  fixture.staffMe.mockResolvedValue({ success: false })
  fixture.listRequests.mockResolvedValue({ requests: [], total: 0 })
  fixture.requestsSummary.mockResolvedValue(summary)
  fixture.listMenus.mockResolvedValue({ menus: [menu] })
  fixture.listStaff.mockResolvedValue({ staff: [staff] })
  fixture.availabilityBatch.mockResolvedValue({ by_menu: [] })
})

afterEach(cleanup)

const staffField = () => screen.getAllByRole('button').find((button) => /^(担当|スタッフ|講師|担当者).*で絞り込む$/.test(button.getAttribute('aria-label') ?? ''))!
const staffValue = () => (staffField()?.closest('[data-entity-picker-field]') as HTMLElement | null)?.textContent ?? ''

describe('予約管理の担当の絞り込みの読み込みの状態', () => {
  beforeEach(() => { fixture.search = 'view=list&staff=staff-1' })

  it('読み込み中は、選んだ担当を「今は選べません」と言わない', async () => {
    fixture.listStaff.mockReturnValue(new Promise(() => {}))
    render(<BookingsPage />)
    await waitFor(() => expect(staffValue()).toContain('読み込み中'))
  })

  it('読めなかった時は失敗と出し、窓の「もう一度読み込む」で読み直すと名前に戻る', async () => {
    fixture.listStaff.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({ staff: [staff] })
    render(<BookingsPage />)
    await waitFor(() => expect(staffValue()).toMatch(/を読み込めませんでした/))
    fireEvent.click(staffField())
    const dialogs = await screen.findAllByRole('dialog')
    fireEvent.click(within(dialogs[dialogs.length - 1]).getByRole('button', { name: 'もう一度読み込む' }))
    await waitFor(() => expect(fixture.listStaff).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(staffValue()).toContain('山田'))
  })

  it('読み終えて選んだ担当が無い時だけ、選び直しを求める', async () => {
    fixture.listStaff.mockResolvedValue({ staff: [{ id: 'staff-9', display_name: '別の人', is_active: 1 }] })
    render(<BookingsPage />)
    await waitFor(() => expect(staffValue()).toMatch(/は今は選べません/))
  })

  it.each(['month'])('%s の表示でも、読めなかった時は失敗と出し「今は選べません」と言わない', async (view) => {
    fixture.search = `view=${view}&staff=staff-1`
    fixture.listStaff.mockRejectedValue(new TypeError('Failed to fetch'))
    render(<BookingsPage />)
    await waitFor(() => expect(staffValue()).toMatch(/を読み込めませんでした/))
    expect(staffValue()).not.toMatch(/今は選べません|現在は選べません/)
  })

  /* 日の盤の担当は一覧の絞り込みとは別で「すべて」から始まる。固定の選択肢を選んでいる欄は、読めない間もその名前で言う。 */
  it('day の表示の盤の担当は、読めなかった時も「すべて」と出し「今は選べません」と言わない', async () => {
    fixture.search = 'view=day&staff=staff-1'
    fixture.listStaff.mockRejectedValue(new TypeError('Failed to fetch'))
    render(<BookingsPage />)
    await waitFor(() => expect(fixture.listStaff).toHaveBeenCalled())
    await waitFor(() => expect(staffValue()).toContain('すべて'))
    expect(staffValue()).not.toMatch(/今は選べません|現在は選べません/)
  })

  it.each(['list', 'month', 'day'])('%s の表示で読めなかった時も、窓に失敗を出したまま「すべて」を選べ、読めていない担当は並べない', async (view) => {
    fixture.search = `view=${view}&staff=staff-1`
    fixture.listStaff.mockRejectedValue(new TypeError('Failed to fetch'))
    render(<BookingsPage />)
    await waitFor(() => expect(fixture.listStaff).toHaveBeenCalled())
    await waitFor(() => expect(staffValue()).toMatch(view === 'day' ? /すべて/ : /を読み込めませんでした/))
    fireEvent.click(staffField())
    const picker = (await screen.findAllByRole('dialog')).at(-1)!
    expect(await within(picker).findByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
    expect(within(picker).getByRole('radio', { name: /すべて/ })).toBeTruthy()
    expect(within(picker).queryByRole('radio', { name: /山田/ })).toBeNull()
  })
})
