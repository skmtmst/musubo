// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ReservationCreateDialog from '../front-desk/reservation-create-dialog'
import ClosureDialog from '../closures/closure-dialog'
import ScheduleSendDialog from '@/v8/inbox-chat/schedule-dialog'
import { tables } from '../booking-kit/test-data'
import type { RestaurantTable } from '@/lib/restaurant-test-api'

const mocks = vi.hoisted(() => ({ create: vi.fn(), previewClosure: vi.fn(), createClosure: vi.fn() }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: {
  openingHours: async () => ({ data: { hours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '00:00', closesAt: '23:59' }] })) } }),
  reservationsDay: async () => ({ data: { reservations: [] } }), customerSearch: async () => ({ data: [] }),
  createReservation: mocks.create, previewClosure: mocks.previewClosure, createClosure: mocks.createClosure,
} }))
vi.mock('@/lib/restaurant-google-api', () => ({ restaurantGoogleApi: { proposeClosureHours: vi.fn() } }))
vi.mock('@/lib/api/helpers/reservation-board', () => ({ reservationBoardApi: { floors: async () => ({ data: [] }) } }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1', accounts: [] }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push() {}, replace() {} }), usePathname: () => '/restaurant-test/reservations', useSearchParams: () => new URLSearchParams() }))
vi.mock('@/lib/api', async original => ({ ...await original<typeof import('@/lib/api')>(), api: { accountSettings: { getAllergyOptions: async () => ({ success: true, data: { version: 1, options: [] } }) } } }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-11T12:00:00+09:00'))
  mocks.create.mockReset().mockResolvedValue({ success: true, data: { id: 'new', tableId: 't3', lineNotice: { sent: false } } })
  mocks.previewClosure.mockReset().mockResolvedValue({ data: { reservations: [], waitlistCount: 0, contactedCount: 0, conflicts: [], confirmationSnapshot: 'snap' } })
  mocks.createClosure.mockReset().mockResolvedValue({ data: { id: 'closure-1' } })
})
afterEach(() => { cleanup(); vi.useRealTimers() })

/** 初めの時刻を消さずに、後ろへ打ち足す。 */
const append = (field: HTMLInputElement, text: string) => {
  fireEvent.focus(field)
  fireEvent.change(field, { target: { value: `${field.value}${text}` } })
}
const reason = (field: HTMLInputElement) => (field.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent ?? '').join('')
/** 保存は呼ばれず、打った字が残り、欄の下に理由が出て、欄へ戻る。 */
async function expectStopped(field: HTMLInputElement, button: HTMLElement, save: ReturnType<typeof vi.fn>) {
  const typed = field.value
  await act(async () => { fireEvent.mouseDown(button); fireEvent.click(button) })
  expect(save).not.toHaveBeenCalled()
  expect(field.value).toBe(typed)
  expect(field.getAttribute('aria-invalid')).toBe('true')
  expect(reason(field)).toContain('の形で入れてください')
  await waitFor(() => expect(document.activeElement).toBe(field))
}

it('予約を入れる窓：11:00 を消さずに 14:30 と打つと保存しない。打ち直すと見えている 14:30 で保存する', async () => {
  render(<ReservationCreateDialog open accountId="account-1" allergyAccountId={null} storeId="store-1" staffRole="owner" tables={tables} preset={{ date: '2026-12-12', time: '11:00', tableId: 't3', route: 'phone' }} onClose={() => {}} />)
  fireEvent.change(screen.getByLabelText('お名前'), { target: { value: '見本 予約' } })
  const submit = screen.getByRole('button', { name: '予約を入れる', exact: true })
  await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
  const field = screen.getByRole<HTMLInputElement>('combobox', { name: '時間' })
  append(field, '14:30')
  await expectStopped(field, submit, mocks.create)
  fireEvent.change(field, { target: { value: '14:30' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  fireEvent.click(submit)
  await waitFor(() => expect(mocks.create).toHaveBeenCalledOnce())
  expect(field.value.replace(/\s/g, '')).toBe('14:30')
  expect(JSON.stringify(mocks.create.mock.calls[0][1])).toMatch(/2026-12-12T(14:30|05:30)/)
})

it('送る日時を選ぶ窓：確定を止め、送る日時は前のまま。打ち直すと見えている時刻で確定する', async () => {
  const change = vi.fn()
  const view = render(<ScheduleSendDialog open onClose={() => {}} content="案内" hasImage={false} value="2026-12-20T11:00" onChange={change}
    onConfirm={() => {}} busy={false} rows={[]} rowsFailed={false} onRetryRows={() => {}} onReschedule={vi.fn()} onCancelRow={vi.fn()} />)
  const trigger = [...view.baseElement.querySelectorAll('button')].find(button => button.textContent?.includes('11:00'))!
  fireEvent.click(trigger)
  const picker = within(screen.getByRole('dialog', { name: '日時を選ぶ' }))
  const field = picker.getByRole<HTMLInputElement>('combobox', { name: '時刻' })
  await waitFor(() => { field.focus(); expect(document.activeElement).toBe(field) })
  append(field, '14:30')
  await expectStopped(field, picker.getByRole('button', { name: '確定' }), change)
  fireEvent.change(field, { target: { value: '14:30' } })
  fireEvent.blur(field)
  fireEvent.click(picker.getByRole('button', { name: '確定' }))
  expect(change.mock.calls).toEqual([['2026-12-20T14:30']])
})

it('臨時休業の窓：読めない時刻では保存せず、キャンセルは止めない', async () => {
  const close = vi.fn()
  render(<ClosureDialog target={{ mode: 'add', day: '2026-12-20' }} accountId="acc-1" storeId="store-1" timezone="Asia/Tokyo" today="2026-12-11"
    tables={[{ id: 't1', store_id: 'store-1', code: 'T1', max_capacity: 4, is_active: 1, min_capacity: 1, table_type: 'table', sort_order: 1 } as unknown as RestaurantTable]}
    reservations={[]} media={[]} canGoogle={false} onClose={close} onSaved={vi.fn()} />)
  const dialog = await screen.findByRole('dialog', { name: '臨時休業・貸切を足す' })
  await within(dialog).findByText('この日の予約はありません。')
  fireEvent.click(within(dialog).getByText(/^時間帯だけ/))
  const field = within(dialog).getAllByRole<HTMLInputElement>('combobox').find(item => /\d\s*:\s*\d/.test(item.value))!
  append(field, '14:30')
  const save = within(dialog).getAllByRole('button').find(button => button.dataset.variant === 'primary')!
  await waitFor(() => expect(save.hasAttribute('disabled')).toBe(false))
  await expectStopped(field, save, mocks.createClosure)
  fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
  fireEvent.click(await screen.findByRole('button', { name: '保存せずに閉じる' }))
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
})
