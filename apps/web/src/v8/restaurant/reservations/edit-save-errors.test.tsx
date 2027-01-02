// @vitest-environment happy-dom

import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  snapshot: vi.fn(), reservationsDay: vi.fn(), updateReservation: vi.fn(), createReservation: vi.fn(), holdReservation: vi.fn(),
  floors: vi.fn(), importReservation: vi.fn(), openingHours: vi.fn(), customerSearch: vi.fn(), customerHistory: vi.fn(),
}))
const stores = vi.hoisted(() => ({ select: null as ((id: string) => void) | null }))
vi.mock('@/components/shared/entity-select', async importOriginal => {
  const original = await importOriginal<typeof import('@/components/shared/entity-select')>()
  const react = await import('react')
  return { ...original, default: (props: React.ComponentProps<typeof original.default>) => { if (props['aria-label'] === '店舗') stores.select = props.onChange as (id: string) => void; return react.createElement(original.default, props) } }
})
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))

vi.mock('@/lib/api/helpers/reservation-board',async importOriginal=>{const original=await importOriginal<typeof import('@/lib/api/helpers/reservation-board')>();return {...original,reservationBoardApi:{...original.reservationBoardApi,floors:fixture.floors}}})
vi.mock('next/navigation', () => ({ useRouter: () => ({ push() {}, replace() {}, prefetch() {} }), usePathname: () => '/restaurant-test/reservations', useSearchParams: () => new URLSearchParams() }))
vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ data: { style: 'restaurant' }, stale: false }) }))
vi.mock('@/contexts/account-context', async importOriginal => ({ ...await importOriginal<typeof import('@/contexts/account-context')>(), useAccount: () => ({ selectedAccountId: 'account-1', accounts: [] }) }))
vi.mock('@/lib/api', async (original) => { const actual = await original<typeof import('@/lib/api')>(); return { ...actual, api: { ...actual.api, accountSettings: { ...actual.api.accountSettings, getAllergyOptions: vi.fn(async () => ({ success: true, data: { version: 1, options: ['卵', '乳'] } })) } } } })
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))
vi.mock('@/lib/staff-role', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/staff-role')>(), useStaffRole: () => role.value, canManageRole: (r: string | null) => r === 'owner' || r === 'admin' }))

import ReservationsPage from './reservations'
import { useStaffIdentity } from '@/lib/staff-role'
// 実アプリの外枠と同じく、編集窓を閉じても本人確認の購読を維持する。
function TestPage() { useStaffIdentity(); return <ReservationsPage /> }
import { api, ApiError } from '@/lib/api'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { readStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'
import { at, reservation, snapshotOf, store } from '../booking-kit/test-data'

/* 今日：佐藤（LINE・T1）・山田（食べログ・承認待ち・T3・乳）・押さえ（T4）。 */
const reservationsToday = () => [
  reservation('r1', { customer_name: '見本 114', source: 'line', starts_at: at(0, 18), ends_at: at(0, 20), table_id: 't1' }),
  reservation('r2', { customer_name: '見本 141', source: 'tabelog', status: 'pending', allergy_note: '乳', guest_count: 4, starts_at: at(0, 18, 30), ends_at: at(0, 20, 30), table_id: 't3', course_name: 'おまかせコース' }),
  reservation('r3', { customer_name: '押さえ', source: 'phone', status: 'pending', hold_expires_at: at(0, 23), note: '電話のお客さま用', guest_count: 4, starts_at: at(0, 20), ends_at: at(0, 21, 30), table_id: 't4' }),
]

let today: ReturnType<typeof reservationsToday>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
  vi.spyOn(api.accountSettings, 'getAllergyOptions').mockResolvedValue({ success:true, data:{options:['卵','乳'],version:1} })
  today = reservationsToday()
  role.value = verifiedStaffRole('owner')
  fixture.floors.mockResolvedValue({success:true,data:[]})
  fixture.snapshot.mockResolvedValue({ success: true, data: snapshotOf({ reservations: today, reservationTotal: 3 }) })
  fixture.reservationsDay.mockResolvedValue({ data: { date: '', reservations: today } })
  fixture.openingHours.mockResolvedValue({ data: { storeId: 'store-1', hours: null, version: 1, updatedBy: null, updatedAt: null } })
  for (const fn of [fixture.updateReservation, fixture.importReservation]) fn.mockResolvedValue({ success: true })
  fixture.createReservation.mockResolvedValue({ success: true, data: { id: 'new', tableId: 't2', lineNotice: { sent: true, reason: null } } })
  fixture.customerSearch.mockResolvedValue({ data: [] })
  fixture.customerHistory.mockResolvedValue({ data: { visitCount: 0, visits: [] } })
})
afterEach(() => { cleanup(); verifiedStaffRole(null); forgetSessionSnapshot(); vi.useRealTimers(); vi.clearAllMocks() })


const reason = '人数・休業・卓の停止を確認してください'
async function openEdit() {
  render(<TestPage />)
  await screen.findByText('見本 141')
  fireEvent.click(screen.getByRole('button', { name: '一覧', exact: true }))
  const row = (await screen.findByRole('button', { name: '見本 114', exact: true })).closest('tr')!
  fireEvent.click(within(row).getByRole('button', { name: '見本 114のその他操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '変更', exact: true }))
  const dialog = screen.getByRole('dialog')
  const input = within(dialog).getByLabelText('人数') as HTMLInputElement
  fireEvent.change(input, { target: { value: '9' } })
  return { dialog, input }
}
async function rejectEdit(error = new ApiError(409, reason, 'availability_conflict')) {
  fixture.snapshot.mockImplementation(async () => ({ success: true, data: snapshotOf({ reservations: today.map(row => ({ ...row })), reservationTotal: 3 }) }))
  fixture.updateReservation.mockRejectedValueOnce(error)
  const opened = await openEdit()
  const readsBefore = fixture.snapshot.mock.calls.length
  await act(async () => { fireEvent.click(within(opened.dialog).getByRole('button', { name: '保存する' })); await Promise.resolve() })
  await waitFor(() => expect(fixture.updateReservation).toHaveBeenCalledTimes(1))
  await waitFor(() => expect((within(opened.dialog).getByRole('button', { name: '保存する' }) as HTMLButtonElement).disabled).toBe(false))
  return { ...opened, readsBefore }
}

it('空席競合で保存を断られても入力した人数を保つ', async () => {
  const { input } = await rejectEdit()
  expect(input.value).toBe('9')
  expect(fixture.updateReservation).toHaveBeenCalledWith('account-1', 'r1', expect.objectContaining({ guestCount: 9, expectedVersion: 1 }))
})
it('欄を特定しない空席競合の理由は編集窓の中に出す', async () => {
  const { dialog } = await rejectEdit()
  expect(within(dialog).queryByText(reason, { exact: false })).not.toBeNull()
  const notices = [...document.querySelectorAll('[data-design-part="notice"]')].filter(el => el.textContent?.includes(reason))
  expect(notices).toHaveLength(1)
  expect(dialog.contains(notices[0])).toBe(true)
})
it('入力を直して保存できたら前の失敗を残さない', async () => {
  const { dialog, input } = await rejectEdit()
  fixture.updateReservation.mockImplementation(async (_account: string, _id: string, patch: { guestCount: number }) => { today[0].guest_count = patch.guestCount; return { success: true } })
  fireEvent.change(input, { target: { value: '1' } })
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '保存する' })); await Promise.resolve() })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(fixture.updateReservation).toHaveBeenCalledTimes(2)
  expect(screen.queryByText(reason, { exact: false })).toBeNull()
})

it.each([400, 422])('入力失敗%sは読み直さず人数を残す', async status => {
  const { dialog, input, readsBefore } = await rejectEdit(new ApiError(status, '入力を確認してください'))
  expect(input.value).toBe('9')
  expect(fixture.snapshot).toHaveBeenCalledTimes(readsBefore)
  expect(within(dialog).getByRole('alert').textContent).toContain('入力を確認してください')
})
it.each([
  [409, undefined, '同じ卓に重なる時間の予約があるため変更できません'],
  [409, 'version_conflict', '最新の予約を確認してください'],
  [403, undefined, '権限がありません'], [500, undefined, '内部の失敗'],
] as const)('対象外の失敗%s/%sは知らせて読み直し入力を残す', async (status, code, message) => {
  const { dialog, input, readsBefore } = await rejectEdit(new ApiError(status, message, code))
  await waitFor(() => expect(fixture.snapshot).toHaveBeenCalledTimes(readsBefore + 1))
  await waitFor(() => expect(input.value).toBe('9'))
  expect(within(dialog).queryByRole('alert')).toBeNull()
  const notices = [...document.querySelectorAll('[data-design-part="notice"]')]
  expect(notices.some(node => !dialog.contains(node))).toBe(true)
  if (code === 'version_conflict') {
    fireEvent.change(input, { target: { value: '1' } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '保存する' })) })
    expect(fixture.updateReservation.mock.calls[1][2].expectedVersion).toBe(1)
  }
})
it.each([
  ['customerName', 'お名前'], ['customerPhone', '電話番号'], ['guestCount', '人数'],
  ['startsAt', '開始日時'], ['endsAt', '終了日時'], ['tableId', '卓'], ['courseId', 'コース'], ['allergies', 'アレルギー'],
] as const)('APIが明示した%sの理由を対応する欄だけに出す', async (key, label) => {
  const fieldReason = 'この欄の入力を確認してください。'
  const { dialog, input } = await rejectEdit(new ApiError(422, '入力を確認してください', undefined, undefined, undefined, undefined, { [key]: fieldReason }))
  expect(input.value).toBe('9')
  const invalid = within(dialog).getAllByLabelText(label).filter(el => el.getAttribute('aria-invalid') === 'true')
  expect(invalid.length).toBeGreaterThan(0)
  expect(within(dialog).getAllByText(fieldReason)).toHaveLength(1)
  expect(dialog.querySelector('[data-design-part=notice]')).toBeNull()
})
it('編集窓に無い状態欄の理由は推測せず共通の1行へ出す', async () => {
  const { dialog } = await rejectEdit(new ApiError(400, '状態を確認してください。', undefined, undefined, undefined, undefined, { status: '状態は変更できません。' }))
  expect(within(dialog).getByRole('alert').textContent).toContain('状態を確認してください。')
  expect(dialog.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0)
})
it('閉じて同じ予約を開き直すと局所理由と入力は残らない', async () => {
  const { dialog } = await rejectEdit()
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' })) })
  const discard = screen.getByRole('dialog', { name: '保存していない変更があります' })
  await act(async () => { fireEvent.click(within(discard).getByRole('button', { name: '保存せずに閉じる' })) })
  expect(screen.queryByRole('dialog')).toBeNull()
  const row = screen.getByRole('button', { name: '見本 114', exact: true }).closest('tr')!
  fireEvent.click(within(row).getByRole('button', { name: '見本 114のその他操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '変更', exact: true }))
  const reopened = screen.getByRole('dialog')
  expect((within(reopened).getByLabelText('人数') as HTMLInputElement).value).toBe('2')
  expect(within(reopened).queryByText(reason, { exact: false })).toBeNull()
})

it.each(['同じ版', '別の版'] as const)('今日の自動更新が%sでも入力と失敗理由を保ち、別の版なら保存を止める', async version => {
  const interval = vi.spyOn(globalThis, 'setInterval')
  try {
    fixture.updateReservation.mockRejectedValueOnce(new ApiError(409, reason, 'availability_conflict'))
    render(<TestPage />)
    fireEvent.click(await screen.findByRole('button', { name: /^見本 114 2名/ }))
    fireEvent.click(await screen.findByRole('button', { name: '内容を変更する' }))
    const dialog = screen.getByRole('dialog')
    const input = within(dialog).getByLabelText('人数') as HTMLInputElement
    fireEvent.change(input, { target: { value: '9' } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '保存する' })); await Promise.resolve() })
    await waitFor(() => expect(within(dialog).getByText(reason, { exact: false })).toBeTruthy())
    const poll = interval.mock.calls.filter(([, ms]) => ms === 30_000).at(-1)?.[0]
    expect(typeof poll).toBe('function')
    fixture.reservationsDay.mockResolvedValueOnce({ data: { date: '', reservations: today.map(row => ({ ...row, ...(row.id === 'r1' ? { customer_name: '見本 117', ...(version === '別の版' ? { customer_version: 2, guest_count: 3 } : {}) } : {}) })) } })
    await act(async () => { (poll as () => void)(); await Promise.resolve() })
    await waitFor(() => expect(dialog.textContent).toContain('見本 117'))
    expect(input.value).toBe('9')
    const button = within(dialog).getByRole('button', { name: '保存する' }) as HTMLButtonElement
    if (version === '同じ版') {
      expect(within(dialog).getByText(reason, { exact: false })).toBeTruthy()
      expect(button.disabled).toBe(false)
      await act(async () => { fireEvent.click(button); await Promise.resolve() })
      expect(fixture.updateReservation.mock.calls[1][2]).toEqual(expect.objectContaining({ guestCount: 9, expectedVersion: 1 }))
    } else {
      expect(within(dialog).getByText(/別の操作で予約が変更されたか/)).toBeTruthy()
      expect(button.disabled).toBe(true)
      fireEvent.click(button)
      expect(fixture.updateReservation).toHaveBeenCalledTimes(1)
    }
  } finally { interval.mockRestore() }
})

it('保存後の再読込も失敗したら入力を残す', async () => {
  const { dialog, input } = await openEdit()
  fixture.snapshot.mockRejectedValue(new TypeError('Failed to fetch'))
  fixture.updateReservation.mockRejectedValueOnce(new ApiError(500, '内部の失敗'))
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '保存する' })); await Promise.resolve() })
  await waitFor(() => expect(screen.getByText('最新の表示を読み込めませんでした')).toBeTruthy())
  expect(input.value).toBe('9')
})

it('競合後の再読込で版が変わったら入力を残し保存を止める', async () => {
  const { dialog, input } = await openEdit()
  fixture.snapshot.mockResolvedValue({ success: true, data: snapshotOf({ reservations: today.map(row => row.id === 'r1' ? { ...row, customer_version: 2, guest_count: 3 } : row), reservationTotal: 3 }) })
  fixture.updateReservation.mockRejectedValueOnce(new ApiError(409, '最新の予約を確認してください', 'version_conflict'))
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '保存する' })); await Promise.resolve() })
  await waitFor(() => expect(within(dialog).getByText(/別の操作で予約が変更されたか/)).toBeTruthy())
  expect(input.value).toBe('9')
  expect((within(dialog).getByRole('button', { name: '保存する' }) as HTMLButtonElement).disabled).toBe(true)
})

it('今日の一覧から予約が消えても編集内容を保ち保存を止める', async () => {
  const interval = vi.spyOn(globalThis, 'setInterval')
  try {
    render(<TestPage />)
    fireEvent.click(await screen.findByRole('button', { name: /^見本 114 2名/ }))
    fireEvent.click(await screen.findByRole('button', { name: '内容を変更する' }))
    const dialog = screen.getByRole('dialog')
    const input = within(dialog).getByLabelText('人数') as HTMLInputElement
    fireEvent.change(input, { target: { value: '9' } })
    const poll = interval.mock.calls.filter(([, ms]) => ms === 30_000).at(-1)?.[0]
    expect(typeof poll).toBe('function')
    fixture.reservationsDay.mockResolvedValue({ data: { date: '', reservations: today.filter(row => row.id !== 'r1') } })
    await act(async () => { (poll as () => void)(); await Promise.resolve() })
    await waitFor(() => expect(within(dialog).getByText(/別の操作で予約が変更されたか/)).toBeTruthy())
    expect(input.value).toBe('9')
    expect((within(dialog).getByRole('button', { name: '保存する' }) as HTMLButtonElement).disabled).toBe(true)
  } finally { interval.mockRestore() }
})

it('今日の見方で版競合後に日別と全体が更新されても入力を残す', async () => {
  render(<TestPage />)
  fireEvent.click(await screen.findByRole('button', { name: /^見本 114 2名/ }))
  fireEvent.click(await screen.findByRole('button', { name: '内容を変更する' }))
  const dialog = screen.getByRole('dialog')
  const input = within(dialog).getByLabelText('人数') as HTMLInputElement
  fireEvent.change(input, { target: { value: '9' } })
  const updated = today.map(row => row.id === 'r1' ? { ...row, customer_version: 2, guest_count: 3 } : row)
  fixture.snapshot.mockResolvedValue({ success: true, data: snapshotOf({ reservations: updated, reservationTotal: 3 }) })
  fixture.reservationsDay.mockResolvedValue({ data: { date: '', reservations: updated } })
  fixture.updateReservation.mockRejectedValueOnce(new ApiError(409, '最新の予約を確認してください', 'version_conflict'))
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '保存する' })); await Promise.resolve() })
  await waitFor(() => expect(within(dialog).getByText(/別の操作で予約が変更されたか/)).toBeTruthy())
  expect(input.value).toBe('9')
  expect((within(dialog).getByRole('button', { name: '保存する' }) as HTMLButtonElement).disabled).toBe(true)
})

it('一覧の再読込で対象が消えても入力を残し保存を止める', async () => {
  const { dialog, input } = await openEdit()
  fixture.snapshot.mockResolvedValue({ success: true, data: snapshotOf({ reservations: today.filter(row => row.id !== 'r1'), reservationTotal: 2 }) })
  fixture.updateReservation.mockRejectedValueOnce(new ApiError(409, '最新の予約を確認してください', 'version_conflict'))
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '保存する' })); await Promise.resolve() })
  await waitFor(() => expect(within(dialog).getByText(/別の操作で予約が変更されたか/)).toBeTruthy())
  expect(input.value).toBe('9')
  expect((within(dialog).getByRole('button', { name: '保存する' }) as HTMLButtonElement).disabled).toBe(true)
})

it('今日以外の予約を詳細リンクから開いても編集できる', async () => {
  const tomorrow = reservation('r4', { customer_name: '明日の予約', starts_at: at(1, 18), ends_at: at(1, 20), table_id: 't1' })
  fixture.snapshot.mockResolvedValue({ success: true, data: snapshotOf({ reservations: [...today, tomorrow], reservationTotal: 4 }) })
  window.history.replaceState({}, '', '?id=r4')
  try {
    render(<TestPage />)
    fireEvent.click(await screen.findByRole('button', { name: '内容を変更する' }))
    const dialog = screen.getByRole('dialog')
    expect((within(dialog).getByRole('button', { name: '保存する' }) as HTMLButtonElement).disabled).toBe(false)
    expect(within(dialog).queryByText(/別の操作で予約が変更されたか/)).toBeNull()
  } finally { window.history.replaceState({}, '', '/') }
})


it('画面に失敗を表示した後の入力エラーでは古い知らせを消す', async () => {
  const { dialog } = await openEdit()
  fixture.updateReservation.mockRejectedValueOnce(new ApiError(500, '内部の失敗'))
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '保存する' })); await Promise.resolve() })
  const outsideNotices = () => [...document.querySelectorAll('[data-design-part=notice]')].filter(node => !dialog.contains(node))
  await waitFor(() => expect(outsideNotices()).toHaveLength(1))
  fixture.updateReservation.mockRejectedValueOnce(new ApiError(422, '人数を確認してください'))
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '保存する' })); await Promise.resolve() })
  await waitFor(() => expect(within(dialog).getByText(/人数を確認してください/)).toBeTruthy())
  expect(outsideNotices()).toHaveLength(0)
})

it.each(['store-account',null])('予約編集の候補は店舗のLINE紐付け%sに従う',async linkedAccount=>{
  fixture.snapshot.mockResolvedValue({success:true,data:snapshotOf({stores:[{...store,line_account_id:linkedAccount}],reservations:today,reservationTotal:3})})
  await openEdit()
  if(linkedAccount)await waitFor(()=>expect(api.accountSettings.getAllergyOptions).toHaveBeenCalledWith(linkedAccount))
  else expect(api.accountSettings.getAllergyOptions).not.toHaveBeenCalled()
  expect(api.accountSettings.getAllergyOptions).not.toHaveBeenCalledWith('account-1')
})

it.each([400, 422])('台帳から枠を押さえた入力失敗%sは欄に出し、再読込せず選択とメモを残す', async status => {
  fixture.openingHours.mockResolvedValue({ data: { hours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '17:00', closesAt: '23:00' }] })) } })
  fixture.holdReservation.mockRejectedValueOnce(new ApiError(status, '入力を確認してください', undefined, undefined, undefined, undefined, { allergies: 'アレルギーを確認してください', note: 'メモを確認してください' }))
  render(<TestPage />)
  await screen.findByText('見本 141')
  fireEvent.click(screen.getByRole('button', { name: '予約台帳のその他操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '枠を押さえる' }))
  fireEvent.click(await screen.findByRole('button', { name: '17:00', exact: true }))
  fireEvent.click(screen.getByRole('combobox', { name: 'アレルギー' }))
  fireEvent.click(await screen.findByRole('option', { name: '卵', exact: true }))
  fireEvent.change(screen.getByLabelText('特記事項（記念日など）'), { target: { value: '調味料を確認' } })
  const readsBefore = fixture.snapshot.mock.calls.length
  const submit = screen.getByRole('button', { name: '枠を押さえる', exact: true })
  await waitFor(() => expect((submit as HTMLButtonElement).disabled && submit.getAttribute('aria-description')).toBe(false))
  fireEvent.click(submit)
  await screen.findByText('アレルギーを確認してください')
  expect(screen.getByRole('combobox', { name: 'アレルギー' }).getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByLabelText('特記事項（記念日など）').getAttribute('aria-invalid')).toBe('true')
  expect((screen.getByLabelText('特記事項（記念日など）') as HTMLInputElement).value).toBe('調味料を確認')
  expect(screen.getByRole('button', { name: '「卵」を外す' })).toBeTruthy()
  expect(fixture.snapshot).toHaveBeenCalledTimes(readsBefore)
  expect(fixture.holdReservation).toHaveBeenCalledWith('account-1', expect.objectContaining({ allergies: [{ kind: 'option', value: '卵' }], note: '調味料を確認' }))
  expect(fixture.holdReservation.mock.calls.at(-1)?.[1]).not.toHaveProperty('allergyNote')
})

it.each(['availability_conflict', 'table_conflict'])('電話予約の空き卓競合%sは電話画面に理由を出し入力を残す', async code => {
  fixture.openingHours.mockResolvedValue({ data: { hours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '17:00', closesAt: '23:00' }] })) } })
  fixture.createReservation.mockRejectedValueOnce(new ApiError(409, reason, code))
  render(<TestPage />)
  await screen.findByText('見本 141')
  fireEvent.click(screen.getByRole('button', { name: '予約台帳のその他操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '枠を押さえる' }))
  fireEvent.click(screen.getByRole('radio', { name: /お客さまの予約/ }))
  fireEvent.click(screen.getByRole('button', { name: 'LINE 未連携の電話番号' }))
  fireEvent.change(screen.getByLabelText('お名前'), { target: { value: '見本 予約' } })
  fireEvent.click(await screen.findByRole('button', { name: '17:00', exact: true }))
  const readsBefore = fixture.snapshot.mock.calls.length
  const submit = screen.getByRole('button', { name: '台帳に入れる' })
  await waitFor(() => expect((submit as HTMLButtonElement).disabled && submit.getAttribute('aria-description')).toBe(false))
  fireEvent.click(submit)
  await waitFor(() => expect(fixture.createReservation).toHaveBeenCalledTimes(1))
  expect((await screen.findByText(reason, { exact: false })).closest('[data-design-part=notice]')).toBeTruthy()
  expect(screen.getByDisplayValue('見本 予約')).toBeTruthy()
  expect(fixture.createReservation).toHaveBeenCalledTimes(1)
  expect(fixture.snapshot).toHaveBeenCalledTimes(readsBefore)
  expect(document.querySelectorAll('[data-design-part=notice]')).toHaveLength(1)
})

it('電話予約のAPI入力エラーは親で握りつぶさず、アレルギーとメモの欄へ渡す', async () => {
  fixture.openingHours.mockResolvedValue({ data: { hours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '17:00', closesAt: '23:00' }] })) } })
  fixture.createReservation.mockRejectedValueOnce(new ApiError(422, '入力を確認してください', undefined, undefined, undefined, undefined, { allergies: '候補を選び直してください。', note: 'メモを短くしてください。' }))
  render(<TestPage />)
  await screen.findByText('見本 141')
  fireEvent.click(screen.getByRole('button', { name: '予約台帳のその他操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '枠を押さえる' }))
  fireEvent.click(screen.getByRole('radio', { name: /お客さまの予約/ }))
  fireEvent.click(screen.getByRole('button', { name: 'LINE 未連携の電話番号' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'お名前' }), { target: { value: '模擬のお客さま' } })
  fireEvent.change(screen.getByRole('textbox', { name: '特記事項（記念日など）' }), { target: { value: '記念日' } })
  fireEvent.click(await screen.findByRole('button', { name: '19:00' }))
  const submit = screen.getByRole('button', { name: '台帳に入れる' })
  await waitFor(() => expect(submit).toHaveProperty('disabled', false))
  const reads = fixture.snapshot.mock.calls.length
  fireEvent.click(submit)
  expect(await screen.findByText('候補を選び直してください。')).toBeTruthy()
  expect(screen.getByRole('combobox', { name: 'アレルギー' }).getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByRole('textbox', { name: '特記事項（記念日など）' }).getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByRole('textbox', { name: '特記事項（記念日など）' })).toHaveProperty('value', '記念日')
  expect(screen.getByRole('textbox', { name: 'お名前' })).toHaveProperty('value', '模擬のお客さま')
  expect(fixture.snapshot).toHaveBeenCalledTimes(reads)
})

it.each(['switch', 'switch-back', 'unmount'] as const)('電話保存中の%s後は古い422を表示せず新しい店舗を読み直さない', async mode => {
  let reject!: (error: unknown) => void
  fixture.createReservation.mockReturnValueOnce(new Promise((_resolve, no) => { reject = no }))
  fixture.snapshot.mockResolvedValue({ success: true, data: snapshotOf({ stores: [store, { ...store, id: 'store-2', name: '別の店' }], reservations: today }) })
  fixture.openingHours.mockResolvedValue({ data: { hours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '17:00', closesAt: '23:00' }] })) } })
  const view = render(<TestPage />)
  await screen.findByText('見本 141')
  fireEvent.click(screen.getByRole('button', { name: '予約台帳のその他操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '枠を押さえる' }))
  fireEvent.click(screen.getByRole('radio', { name: /お客さまの予約/ }))
  fireEvent.click(screen.getByRole('button', { name: 'LINE 未連携の電話番号' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'お名前' }), { target: { value: '模擬のお客さま' } })
  fireEvent.click(await screen.findByRole('button', { name: '19:00' }))
  const submit = screen.getByRole('button', { name: '台帳に入れる' })
  await waitFor(() => expect(submit).toHaveProperty('disabled', false))
  fireEvent.click(submit)
  await waitFor(() => expect(fixture.createReservation).toHaveBeenCalledOnce())
  if (mode === 'unmount') view.unmount()
  else {
    await act(async () => { stores.select!('store-2') })
    if (mode === 'switch-back') await act(async () => { stores.select!('store-1') })
  }
  const reads = fixture.snapshot.mock.calls.length
  await act(async () => { reject(new ApiError(422, '古い店舗の入力エラー', undefined, undefined, undefined, undefined, { allergies: '古い候補のエラー', note: '古いメモのエラー' })) })
  expect(screen.queryByText(/古い.*エラー/)).toBeNull()
  expect(document.querySelector('[aria-invalid="true"]')).toBeNull()
  expect(fixture.snapshot).toHaveBeenCalledTimes(reads)
})

it('未連携店舗でスタッフが予約固有のその他を保存し、台帳から開き直しても札として再表示する', async () => {
  role.value = verifiedStaffRole('staff')
  const identity = readStaffIdentity()!
  rememberStaffIdentity({ ...identity, permissionKeys: ['/', '/restaurant-test/reservations'] })
  const unlinked = { ...store, line_account_id: null, line_account_name: null }
  // 保存後の通信を制御し、台帳の枠だけが出た途中の状態も必ず通す。
  let completeReload!: () => void
  let reloadStarted = false
  const reload = new Promise<void>(resolve => { completeReload = resolve })
  fixture.snapshot.mockImplementation(async () => ({ success: true, data: snapshotOf({ stores: [unlinked], reservations: JSON.parse(JSON.stringify(today)), reservationTotal: today.length }) }))
  fixture.reservationsDay.mockImplementation(async () => {
    if (today.some(row => row.id === 'saved-other')) { reloadStarted = true; await reload }
    return { data: { date: '', reservations: JSON.parse(JSON.stringify(today)) } }
  })
  fixture.openingHours.mockResolvedValue({ data: { hours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '17:00', closesAt: '23:00' }] })) } })
  fixture.createReservation.mockImplementation(async (_account, body) => {
    today.push(reservation('saved-other', { customer_name: body.customerName, source: 'phone', starts_at: body.startsAt, ends_at: body.endsAt, allergies: JSON.parse(JSON.stringify(body.allergies)), allergy_note: '卵、その他：キウイ', customer_version: 1 }))
    return { success: true, data: { id: 'saved-other', tableId: 't2', lineNotice: { sent: false, reason: null } } }
  })
  render(<TestPage />)
  await screen.findByText('見本 141')
  fireEvent.click(screen.getByRole('button', { name: '予約台帳のその他操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '枠を押さえる' }))
  fireEvent.click(screen.getByRole('radio', { name: /お客さまの予約/ }))
  fireEvent.click(screen.getByRole('button', { name: 'LINE 未連携の電話番号' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'お名前' }), { target: { value: '見本 再表示' } })
  fireEvent.click(await screen.findByRole('button', { name: '19:00' }))
  const box = screen.getByRole('combobox', { name: 'アレルギー' })
  fireEvent.focus(box)
  fireEvent.click(screen.getByRole('option', { name: '卵', exact: true }))
  fireEvent.change(box, { target: { value: 'キウイ' } })
  fireEvent.click(screen.getByRole('button', { name: '「その他：キウイ」として追加' }))
  const save = screen.getByRole('button', { name: '台帳に入れる' })
  await waitFor(() => expect(save).toHaveProperty('disabled', false))
  fireEvent.click(save)
  await screen.findByRole('button', { name: '予約台帳のその他操作' })
  expect(fixture.createReservation.mock.calls[0][1].allergies).toEqual([{ kind: 'option', value: '卵' }, { kind: 'other', value: 'キウイ' }])
  await waitFor(() => expect(reloadStarted).toBe(true))
  try {
    const listReady = screen.findByRole('button', { name: '一覧', exact: true })
    await act(async () => { completeReload() })
    fireEvent.click(await listReady)
  } finally { completeReload() }
  const row = (await screen.findByRole('button', { name: '見本 再表示', exact: true })).closest('tr')!
  fireEvent.click(within(row).getByRole('button', { name: '見本 再表示のその他操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '変更', exact: true }))
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByRole('button', { name: '「その他：キウイ」を外す' })).toBeTruthy()
  expect(within(dialog).getByRole('button', { name: '「卵」を外す' })).toBeTruthy()
  expect(within(dialog).getAllByRole('button', { name: /キウイ.*外す/ })).toHaveLength(1)
})
