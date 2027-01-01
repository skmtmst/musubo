// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import { restaurantTestApi } from '@/lib/restaurant-test-api'
import { tables, reservation } from '../booking-kit/test-data'
import type { ReservationEditSaveResult } from './edit-save-result'
const callbacks = vi.hoisted(() => ({ submit: null as (() => unknown) | null, end: null as ((next: string) => void) | null }))
vi.mock('@/v8/restaurant/booking-kit/public/parts/index', async importOriginal => {
  const original = await importOriginal<typeof import('@/v8/restaurant/booking-kit/public/parts/index')>()
  const react = await import('react')
  return { ...original, RsDialog: (props: React.ComponentProps<typeof original.RsDialog>) => { callbacks.submit = props.onSubmit ?? null; return react.createElement(original.RsDialog, props) } }
})
vi.mock('@/components/shared/date-time-field', async importOriginal => {
  const original = await importOriginal<typeof import('@/components/shared/date-time-field')>()
  const react = await import('react')
  return { ...original, default: (props: React.ComponentProps<typeof original.default>) => { if (props.id === 'rs-edit-end') callbacks.end = props.onChange; return react.createElement(original.default, props) } }
})
import { EditReservationDialog } from './dialogs'
afterEach(() => { cleanup(); vi.restoreAllMocks() })
const row = reservation('synthetic', { starts_at: '2026-11-02T09:00:00.000Z', ends_at: '2026-11-02T11:00:00.000Z' })
function props(onSave: (patch: Record<string, unknown>) => Promise<ReservationEditSaveResult>) {
  return { accountId: 'account-1', reservation: row, tables: [], courses: [], busy: false, canWrite: true, onClose() {}, onSave, onCancelReservation() {}, onRestore() {} }
}
it('同じ描画の二度の確定でも保存は1回だけ', async () => {
  let release!: (value: ReservationEditSaveResult) => void
  const pending = new Promise<ReservationEditSaveResult>(resolve => { release = resolve })
  const save = vi.fn(() => pending)
  render(<EditReservationDialog {...props(save)} />)
  const callback = callbacks.submit!
  let first: unknown, second: unknown
  await act(async () => { first = callback(); second = callback() })
  try { expect(save).toHaveBeenCalledTimes(1) }
  finally { await act(async () => { release({ saved: false }); await Promise.all([first, second]) }) }
})
it('古い確定口も現在の入力と保存口を読む', async () => {
  const oldSave = vi.fn(async () => ({ saved: true })), latestSave = vi.fn(async () => ({ saved: true }))
  const view = render(<EditReservationDialog {...props(oldSave)} />)
  const old = callbacks.submit!
  fireEvent.change(screen.getByLabelText('人数'), { target: { value: '7' } })
  view.rerender(<EditReservationDialog {...props(latestSave)} />)
  await act(async () => { await old() })
  expect(oldSave).not.toHaveBeenCalled()
  expect(latestSave).toHaveBeenCalledWith(expect.objectContaining({ guestCount: 7, startsAt: row.starts_at, endsAt: row.ends_at }))
})
it.each([{ busy: true, canWrite: true }, { busy: false, canWrite: false }])('古い確定口も現在の処理中・権限を守る %j', async change => {
  const save = vi.fn(async () => ({ saved: true }))
  const view = render(<EditReservationDialog {...props(save)} />)
  const old = callbacks.submit!
  view.rerender(<EditReservationDialog {...props(save)} {...change} />)
  await act(async () => { await old() })
  expect(save).not.toHaveBeenCalled()
})
it('店内メモは変えた時だけ送り、空にすると消す', async () => {
  const save = vi.fn(async (_patch: Record<string, unknown>) => ({ saved: true }))
  render(<EditReservationDialog {...props(save)} reservation={{ ...row, note: 'ご要望の文', staff_memo: '窓側' }} />)
  await act(async () => { await callbacks.submit!() })
  expect(save.mock.calls[0][0]).not.toHaveProperty('staffMemo')
  expect(save.mock.calls[0][0]).not.toHaveProperty('note')
  fireEvent.change(screen.getByLabelText('店内メモ'), { target: { value: ' ' } })
  await act(async () => { await callbacks.submit!() })
  expect(save.mock.calls[1][0]).toMatchObject({ staffMemo: null, expectedStaffMemo: '窓側' })
})
it('次の保存を始めると前の局所理由を消す', async () => {
  let release!: (value: ReservationEditSaveResult) => void
  const save = vi.fn<ReturnType<typeof props>['onSave']>()
    .mockResolvedValueOnce({ saved: false, inputError: new ApiError(409, '人数を確認してください。', 'availability_conflict') })
    .mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  render(<EditReservationDialog {...props(save)} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する' })) })
  expect(screen.getByRole('alert').textContent).toContain('人数を確認してください。')
  let second: unknown
  await act(async () => { second = callbacks.submit!() })
  expect(screen.queryByRole('alert')).toBeNull()
  await act(async () => { release({ saved: true }); await second })
})
it('別の版を受け取った後は古い確定口でも上書きしない', async () => {
  const save = vi.fn(async () => ({ saved: true }))
  const view = render(<EditReservationDialog {...props(save)} />)
  const old = callbacks.submit!
  fireEvent.change(screen.getByLabelText('人数'), { target: { value: '7' } })
  view.rerender(<EditReservationDialog {...props(save)} reservation={{ ...row, customer_version: 2, guest_count: 3 }} />)
  expect((screen.getByLabelText('人数') as HTMLInputElement).value).toBe('7')
  expect(screen.getByText(/別の操作で予約が変更されたか/)).toBeTruthy()
  await act(async () => { await old() })
  expect(save).not.toHaveBeenCalled()
})

it.each(['throw', 'result'] as const)('卓の重なりを欄で説明し、空き卓へ直して保存できる（%s）', async route => {
  const lookup = vi.spyOn(restaurantTestApi, 'seatAvailability').mockResolvedValue({ success: true, data: { storeId: row.store_id, startsAt: row.starts_at, endsAt: row.ends_at, guestCount: 2, tables: [{ id: tables[1].id, label: tables[1].label, minCapacity: 1, maxCapacity: 2 }] } })
  const error = new ApiError(409, '同じ卓に重なる時間の予約があります', 'table_conflict')
  const save = vi.fn().mockImplementationOnce(() => route === 'throw' ? Promise.reject(error) : Promise.resolve({ saved: false, inputError: error })).mockResolvedValue({ saved: true })
  render(<EditReservationDialog {...props(save)} tables={tables} />)
  await act(async () => { await callbacks.submit!() })
  expect(screen.getByText('T1（結合卓を含む）は、この時間に別の予約・押さえと重なっています')).toBeTruthy()
  expect(screen.getByLabelText('卓').getAttribute('aria-invalid')).toBe('true')
  expect(lookup).toHaveBeenCalledWith('account-1', { storeId: row.store_id, startsAt: row.starts_at, endsAt: row.ends_at, guestCount: 2, excludeReservationId: row.id })
  fireEvent.click(screen.getByRole('button', { name: 'T2・2人卓' }))
  expect(screen.queryByText('T1（結合卓を含む）は、この時間に別の予約・押さえと重なっています')).toBeNull()
  await act(async () => { await callbacks.submit!() })
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ tableId: 't2', expectedVersion: 1 }))
})
it('空き卓がないと案内し、人数を変えたら古い案内を消す', async () => {
  vi.spyOn(restaurantTestApi, 'seatAvailability').mockResolvedValue({ success: true, data: { storeId: row.store_id, startsAt: row.starts_at, endsAt: row.ends_at, guestCount: 2, tables: [] } })
  render(<EditReservationDialog {...props(vi.fn().mockRejectedValue(new ApiError(409, '重複', 'table_conflict')))} tables={tables} />)
  await act(async () => { await callbacks.submit!() })
  expect(screen.getByText('この時間に空いている卓はありません')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('人数'), { target: { value: '3' } })
  expect(screen.queryByText('この時間に空いている卓はありません')).toBeNull()
})
it('遅れた空き照会で新しい入力の候補を上書きしない', async () => {
  let release!: (value: Awaited<ReturnType<typeof restaurantTestApi.seatAvailability>>) => void
  vi.spyOn(restaurantTestApi, 'seatAvailability').mockImplementation(() => new Promise(resolve => { release = resolve }))
  render(<EditReservationDialog {...props(vi.fn().mockRejectedValue(new ApiError(409, '重複', 'table_conflict')))} tables={tables} />)
  let pending: unknown
  await act(async () => { pending = callbacks.submit!() })
  fireEvent.change(screen.getByLabelText('人数'), { target: { value: '3' } })
  await act(async () => { release({ success: true, data: { storeId: row.store_id, startsAt: row.starts_at, endsAt: row.ends_at, guestCount: 2, tables: [] } }); await pending })
  expect(screen.queryByText('この時間に空いている卓はありません')).toBeNull()
  expect(screen.queryByText('T1（結合卓を含む）は、この時間に別の予約・押さえと重なっています')).toBeNull()
  expect(screen.getByText('保存できませんでした。変更した入力内容で、もう一度保存してください。')).toBeTruthy()
})
it.each([Promise.reject, Promise.resolve])('空き照会の失敗や不正な応答を、空きなしと区別する', async settle => {
  vi.spyOn(restaurantTestApi, 'seatAvailability').mockImplementation(() => settle.call(Promise, new Error('lookup failed')) as never)
  render(<EditReservationDialog {...props(vi.fn().mockRejectedValue(new ApiError(409, '重複', 'table_conflict')))} tables={tables} />)
  await act(async () => { await callbacks.submit!() })
  expect(screen.getByText('空いている卓を読み込めませんでした。もう一度保存してください。')).toBeTruthy()
  expect(screen.queryByText('この時間に空いている卓はありません')).toBeNull()
})

it('古い保存口からでも最新の日時・人数で空き卓を照会する', async () => {
  const lookup = vi.spyOn(restaurantTestApi, 'seatAvailability').mockResolvedValue({ success: true, data: { storeId: row.store_id, startsAt: row.starts_at, endsAt: row.ends_at, guestCount: 3, tables: [] } })
  render(<EditReservationDialog {...props(vi.fn().mockRejectedValue(new ApiError(409, '重複', 'table_conflict')))} />)
  const old = callbacks.submit!
  fireEvent.change(screen.getByLabelText('人数'), { target: { value: '3' } })
  await act(async () => { await old() })
  expect(lookup).toHaveBeenCalledWith('account-1', expect.objectContaining({ guestCount: 3 }))
})
it('保存待ちに名前を直しても、席の条件が同じなら重なりを知らせる', async () => {
  vi.spyOn(restaurantTestApi, 'seatAvailability').mockResolvedValue({ success: true, data: { storeId: row.store_id, startsAt: row.starts_at, endsAt: row.ends_at, guestCount: 2, tables: [] } })
  let reject!: (error: unknown) => void
  const save = vi.fn(() => new Promise<ReservationEditSaveResult>((_, fail) => { reject = fail }))
  render(<EditReservationDialog {...props(save)} />)
  let pending: unknown
  await act(async () => { pending = callbacks.submit!() })
  fireEvent.change(screen.getByLabelText('お名前'), { target: { value: '変更後の名前' } })
  await act(async () => { reject(new ApiError(409, '重複', 'table_conflict')); await pending })
  expect(screen.getByText('この時間に空いている卓はありません')).toBeTruthy()
  expect((screen.getByLabelText('お名前') as HTMLInputElement).value).toBe('変更後の名前')
})
it.each(['account', 'version', 'permission', 'unmount'] as const)('空き照会中に対象が変わったら候補を捨てる（%s）', async change => {
  let release!: (value: Awaited<ReturnType<typeof restaurantTestApi.seatAvailability>>) => void
  vi.spyOn(restaurantTestApi, 'seatAvailability').mockImplementation(() => new Promise(resolve => { release = resolve }))
  const save = vi.fn().mockRejectedValue(new ApiError(409, '重複', 'table_conflict'))
  const view = render(<EditReservationDialog {...props(save)} tables={tables} />)
  let pending: unknown
  await act(async () => { pending = callbacks.submit!() })
  if (change === 'unmount') view.unmount()
  else view.rerender(<EditReservationDialog {...props(save)} tables={tables} {...(change === 'account' ? { accountId: 'account-2' } : change === 'version' ? { reservation: { ...row, customer_version: 2 } } : { canWrite: false })} />)
  await act(async () => { release({ success: true, data: { storeId: row.store_id, startsAt: row.starts_at, endsAt: row.ends_at, guestCount: 2, tables: [] } }); await pending })
  expect(screen.queryByText('この時間に空いている卓はありません')).toBeNull()
  expect(screen.queryByText('T1（結合卓を含む）は、この時間に別の予約・押さえと重なっています')).toBeNull()
})

it('結合卓の候補は両卓の名前を示し、保存口へ代表の卓を渡す', async () => {
  vi.spyOn(restaurantTestApi, 'seatAvailability').mockResolvedValue({ success: true, data: { storeId: row.store_id, startsAt: row.starts_at, endsAt: row.ends_at, guestCount: 5, tables: [{ id: 't2', tableIds: ['t2', 't3'], label: '2人卓＋窓側4人卓', minCapacity: 3, maxCapacity: 6 }] } })
  const save = vi.fn().mockRejectedValueOnce(new ApiError(409, '重複', 'table_conflict')).mockResolvedValue({ saved: true })
  render(<EditReservationDialog {...props(save)} tables={tables} />)
  fireEvent.change(screen.getByLabelText('人数'), { target: { value: '5' } })
  await act(async () => { await callbacks.submit!() })
  fireEvent.click(screen.getByRole('button', { name: 'T2・2人卓＋T3・窓側4人卓' }))
  await act(async () => { await callbacks.submit!() })
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ guestCount: 5, tableId: 't2' }))
})

it('空き照会を待たずに変更した入力で保存でき、古い照会は案内を復活させない', async () => {
  let release!: (value: Awaited<ReturnType<typeof restaurantTestApi.seatAvailability>>) => void;
  vi.spyOn(restaurantTestApi, 'seatAvailability').mockImplementation(() => new Promise(resolve => { release=resolve }));
  const save = vi.fn().mockRejectedValueOnce(new ApiError(409,'重複','table_conflict')).mockResolvedValue({ saved:true });
  render(<EditReservationDialog {...props(save)} tables={tables} />);
  await act(async () => { void callbacks.submit!() });
  expect(screen.getByText('空いている卓を確認しています。')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('人数'), {target:{value:'3'}});
  await act(async () => { await callbacks.submit!() });
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({guestCount:3}));
  await act(async () => { release({success:true,data:{storeId:row.store_id,startsAt:row.starts_at,endsAt:row.ends_at,guestCount:2,tables:[]}}) });
  expect(screen.queryByText('保存できませんでした。変更した入力内容で、もう一度保存してください。')).toBeNull();
  expect(screen.queryByText('この時間に空いている卓はありません')).toBeNull();
});
it('同じ条件で再保存した後も古い照会で最新の結果を上書きしない', async () => {
  let release!: (value: Awaited<ReturnType<typeof restaurantTestApi.seatAvailability>>) => void;
  vi.spyOn(restaurantTestApi,'seatAvailability').mockImplementationOnce(() => new Promise(resolve => {release=resolve})).mockResolvedValue({success:true,data:{storeId:row.store_id,startsAt:row.starts_at,endsAt:row.ends_at,guestCount:2,tables:[]}});
  render(<EditReservationDialog {...props(vi.fn().mockRejectedValue(new ApiError(409,'重複','table_conflict')))} tables={tables} />);
  await act(async () => { void callbacks.submit!() });
  await act(async () => { await callbacks.submit!() });
  expect(screen.getByText('この時間に空いている卓はありません')).toBeTruthy();
  await act(async () => { release({success:true,data:{storeId:row.store_id,startsAt:row.starts_at,endsAt:row.ends_at,guestCount:2,tables:[{id:'t2',label:'古い候補',minCapacity:1,maxCapacity:2}]}}) });
  expect(screen.getByText('この時間に空いている卓はありません')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'T2・2人卓'})).toBeNull();
});

it('時間帯の違うコースでも注意を出すだけで、変更を保存できる', async () => {
  const week = Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '11:00', closesAt: '15:00' }, { opensAt: '17:00', closesAt: '23:00' }] }))
  vi.spyOn(restaurantTestApi, 'openingHours').mockResolvedValue({ data: { hours: week } } as never)
  vi.spyOn(restaurantTestApi, 'servicePeriodBoundary').mockResolvedValue({ data: { storeId: row.store_id, dinnerFromMinute: null, defaultDinnerFromMinute: 900, revision: 0 } } as never)
  const save = vi.fn(async () => ({ saved: true }))
  const lunch = { id: 'course-l', store_id: row.store_id, kind: 'course', name: '昼のコース', price: 3000, status: 'active', allergens_json: '[]', service_periods_json: '["lunch"]' }
  render(<EditReservationDialog {...props(save)} reservation={{ ...row, course_id: 'course-l' }} courses={[lunch] as never} />)
  expect(await screen.findByText(/このコースはランチの時間帯のコースです/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText('人数'), { target: { value: '7' } })
  await act(async () => { await callbacks.submit!() })
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ guestCount: 7 }))
})

const timed = [
  { id: 'course-60', store_id: row.store_id, kind: 'course', name: '60分のコース', price: 3000, status: 'active', duration_minutes: 60, allergens_json: '[]', service_periods_json: '[]' },
  { id: 'course-90', store_id: row.store_id, kind: 'course', name: '90分のコース', price: 5000, status: 'active', duration_minutes: 90, allergens_json: '[]', service_periods_json: '[]' },
]
async function pickCourse(name: RegExp) {
  fireEvent.click(screen.getByLabelText('コース'))
  fireEvent.click(await screen.findByRole('radio', { name }))
  fireEvent.click(screen.getByRole('button', { name: '選択する' }))
}
it('コースを替えると終了が所要時間に合い、席のみに戻すと元の長さに戻る', async () => {
  const save = vi.fn(async () => ({ saved: true }))
  render(<EditReservationDialog {...props(save)} courses={timed as never} />)
  const saved = async () => { await act(async () => { await callbacks.submit!() }); return save.mock.lastCall as unknown as [Record<string, unknown>] }
  await pickCourse(/60分のコース/)
  expect((await saved())[0]).toMatchObject({ courseId: 'course-60', startsAt: row.starts_at, endsAt: '2026-11-02T10:00:00.000Z' })
  await pickCourse(/90分のコース/)
  expect((await saved())[0]).toMatchObject({ courseId: 'course-90', endsAt: '2026-11-02T10:30:00.000Z' })
  await pickCourse(/席のみ/)
  expect((await saved())[0]).toMatchObject({ courseId: null, endsAt: row.ends_at })
})
it('コースのある予約を席のみに替えると、席のみの長さ（120分）になる。日をまたぐ終了も正しく動く', async () => {
  const save = vi.fn(async () => ({ saved: true }))
  const late = { ...row, course_id: 'course-60', starts_at: '2026-11-02T14:00:00.000Z', ends_at: '2026-11-02T15:00:00.000Z' }
  render(<EditReservationDialog {...props(save)} reservation={late} courses={timed as never} />)
  await pickCourse(/席のみ/)
  await act(async () => { await callbacks.submit!() })
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ courseId: null, endsAt: '2026-11-02T16:00:00.000Z' }))
})
it('人が選んだ終了は、コースを替えても動かさない', async () => {
  const save = vi.fn(async () => ({ saved: true }))
  render(<EditReservationDialog {...props(save)} courses={timed as never} />)
  act(() => { callbacks.end!('2026-11-02T21:15') })
  await pickCourse(/60分のコース/)
  await act(async () => { await callbacks.submit!() })
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ courseId: 'course-60', endsAt: '2026-11-02T12:15:00.000Z' }))
})
