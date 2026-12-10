// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import { snapshotOf } from '../booking-kit/test-data'
import type { RestaurantV8Context } from '../booking-kit/public/shell'
import StockBoard, { HoursFailureNotice } from './stock'
import InventoryPage from './inventory'

const state = vi.hoisted(() => ({ account: 'account-1', role: 'owner' as string | null }))
const api = vi.hoisted(() => ({ snapshot: vi.fn(), openingHours: vi.fn(), inventoryDay: vi.fn(), saveOpeningHours: vi.fn(), saveScopedInventoryAllocation: vi.fn(), generateInventory: vi.fn(), updateInventory: vi.fn() }))
vi.mock('@/lib/api/helpers/reservation-board', async importOriginal => { const original = await importOriginal<typeof import('@/lib/api/helpers/reservation-board')>(); return { ...original, reservationBoardApi: { ...original.reservationBoardApi, floors: vi.fn(async () => ({ success: true, data: [] })) } } })
vi.mock('next/navigation', () => ({ useRouter: () => ({ push() {}, replace() {}, prefetch() {} }), usePathname: () => '/restaurant-test/inventory', useSearchParams: () => new URLSearchParams() }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: state.account, accounts: [] }) }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => state.role, canManageRole: (role: string | null) => role === 'owner' || role === 'admin' }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: api }))
vi.mock('@/lib/api', async (load) => ({ ...(await load<typeof import('@/lib/api')>()), fetchApi: vi.fn(async () => ({ success: true, data: [] })) }))

const missingHours = '開ける時間を設定して保存してください。'
const noTables = '有効な卓がありません。座席・卓管理で卓を有効にしてください。'
const week = () => Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [] }))
const hours = (version = 0) => ({ data: { storeId: 'store-1', hours: version ? week() : null, version } })
const pending = <T,>() => { let resolve!: (value: T) => void; let reject!: (reason: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const allocation = { id: 'slot-1', store_id: 'store-1', starts_at: '2026-11-01T10:00:00Z', slot_minutes: 30, total_capacity: 20, ota_capacity: 1, line_capacity: 0, walk_in_capacity: 0, reserved_count: 0, version: 1 }
function context(stopped = false): RestaurantV8Context {
  const data = snapshotOf()
  if (stopped) data.tables = data.tables.map(table => ({ ...table, is_active: 0 }))
  return { data, store: data.stores[0], selectedStoreId: 'store-1', tableDefinition: { accountId: state.account, snapshot: data }, busy: false, mutate: vi.fn(async (action) => { await action(); return true }), reload: vi.fn(async () => {}) }
}
const draw = (ctx = context()) => <StockBoard ctx={ctx} canEdit={state.role === 'owner' || state.role === 'admin'} tabs={null} />
const changeStandard = () => screen.getByRole('button', { name: '基本配分をまとめて設定' }) as HTMLButtonElement
const allocationState = { version: 0, standard: null, day: null, hoursStatus: 'open' }
beforeEach(() => {
  state.account = 'account-1'; state.role = verifiedStaffRole('owner')
  api.inventoryDay.mockResolvedValue({ data: [], allocation: allocationState }); api.openingHours.mockResolvedValue(hours())
  api.snapshot.mockResolvedValue({ data: snapshotOf() })
  api.generateInventory.mockResolvedValue({ success: true }); api.saveOpeningHours.mockResolvedValue(hours(1))
  api.saveScopedInventoryAllocation.mockResolvedValue({ success: true })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); verifiedStaffRole(null) })

describe('在庫を直すための案内', () => {
  it('Googleの営業時間は読めても予約設定の版が0なら再取込を案内する', async () => {
    api.openingHours.mockResolvedValue({ data: { storeId: 'store-1', hours: week(), version: 0, googleStatus: 'connected', hoursStatus: 'closed' } })
    render(draw())
    await screen.findByText(/Googleビジネス画面で営業時間を確認し、Googleから再読み込みしてください/)
    expect(changeStandard().disabled).toBe(true)
  })
  it('未保存の時間を取得できた時だけ理由と開ける時間への入口を出し、書き込まない', async () => {
    render(draw())
    await screen.findByText(missingHours)
    expect(screen.getAllByText(missingHours)).toHaveLength(1)
    expect(changeStandard().disabled).toBe(true)
    expect(screen.getByRole('link', { name: '開ける時間を設定する' }).getAttribute('href')).toBe('#rs-hours-title')
    fireEvent.click(changeStandard())
    expect(api.generateInventory).not.toHaveBeenCalled()
    expect(api.openingHours).toHaveBeenCalledTimes(1)
  })

  it('時間を入力しただけでは未保存の理由を消さず、保存後だけ共通配分を変更できる', async () => {
    render(draw())
    await screen.findByText(missingHours)
    fireEvent.click(screen.getByRole('switch', { name: '月曜日に予約を受ける' }))
    expect(screen.getAllByText(missingHours)).toHaveLength(1)
    expect(changeStandard().disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /開ける時間を保存/ }))
    await waitFor(() => expect(screen.queryByText(missingHours)).toBeNull())
    expect(api.saveOpeningHours).toHaveBeenCalledWith('account-1', expect.objectContaining({ storeId: 'store-1', expectedVersion: 0 }))
    await waitFor(() => expect(changeStandard().disabled).toBe(false))
  })

  it('選択日が休みでも共通配分を変更できる', async () => {
    api.openingHours.mockResolvedValue(hours(3))
    api.inventoryDay.mockResolvedValue({ data: [], allocation: { ...allocationState, hoursStatus: 'closed' } })
    render(draw())
    await screen.findByText('定休日')
    expect(changeStandard().disabled).toBe(false)
    expect(screen.queryByText(missingHours)).toBeNull()
    fireEvent.click(changeStandard())
    expect(screen.getByRole('dialog', { name: '営業日の基本配分を変更' })).not.toBeNull()
    expect(api.generateInventory).not.toHaveBeenCalled()
  })

  it('営業のある週でも選んだ曜日が休みなら定休日を表示する', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-02T12:00:00+09:00'))
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date())
    const weekday = new Date(`${today}T12:00:00Z`).getUTCDay()
    const days = week().map(day => ({ ...day, periods: day.weekday === weekday ? [] : [{ opensAt: '17:00', closesAt: '22:00' }] }))
    api.openingHours.mockResolvedValue({ data: { storeId: 'store-1', hours: days, version: 3, googleStatus: 'connected', hoursStatus: 'available' } })
    api.inventoryDay.mockResolvedValue({ data: [], allocation: { ...allocationState, hoursStatus: 'closed' } })
    render(draw())
    await screen.findByText('定休日')
    expect(screen.queryByRole('button', { name: 'この日の配分を変更' })).toBeNull()
  })

  it('Googleの営業時間を読んだ後に再取得が失敗したら、再読み込みを選べる', () => {
    const retry = vi.fn()
    const view = render(<HoursFailureNotice error="" readFailed={false} googleStatus="connected" onRetry={retry} />)
    expect(screen.queryByRole('button', { name: '再読み込み' })).toBeNull()
    view.rerender(<HoursFailureNotice error="開ける時間を確認できません。再読み込みしてください。" readFailed googleStatus="connected" onRetry={retry} />)
    fireEvent.click(screen.getByRole('button', { name: '再読み込み' }))
    expect(retry).toHaveBeenCalledOnce()
    expect(screen.queryByRole('link', { name: 'Googleビジネス画面を開く' })).toBeNull()
  })

  it('Googleの営業時間が確認できない場合、時間帯の箱にも原因と確認先を表示する', async () => {
    api.openingHours.mockResolvedValue({ data: { storeId: 'store-1', hours: null, version: 3, googleStatus: 'connected', hoursStatus: 'unavailable' } })
    api.inventoryDay.mockResolvedValue({ data: [], allocation: { ...allocationState, hoursStatus: 'unavailable' } })
    render(draw())
    const title = await screen.findByText('Google の営業時間を確認できないため、時間帯を出せません')
    const box = title.closest('[data-list-state]') as HTMLElement
    expect(within(box).getByRole('link', { name: 'Googleビジネス画面を開く' })).toBeTruthy()
    expect(box.textContent).not.toContain('お問い合わせ')
  })

  it('営業時間の取得待ちに時間帯だけ確認不能でも原因を決めつけない', async () => {
    const request = pending<ReturnType<typeof hours>>()
    api.openingHours.mockReturnValue(request.promise)
    api.inventoryDay.mockResolvedValue({ data: [], allocation: { ...allocationState, hoursStatus: 'unavailable' } })
    render(draw())
    await waitFor(() => expect(api.inventoryDay).toHaveBeenCalled())
    expect(document.querySelector('[data-list-state="loading"]')).toBeTruthy()
    expect(screen.queryByText('営業時間を確認できないため、時間帯を出せません')).toBeNull()
    await act(async () => request.resolve(hours(3)))
    await screen.findByText('営業時間を確認できないため、時間帯を出せません')
  })

  it('Google未接続で時間帯を確認できない場合は再読み込みを案内する', async () => {
    api.openingHours.mockResolvedValue(hours(3))
    api.inventoryDay.mockResolvedValue({ data: [], allocation: { ...allocationState, hoursStatus: 'unavailable' } })
    render(draw())
    const title = await screen.findByText('営業時間を確認できないため、時間帯を出せません')
    expect(within(title.closest('[data-list-state]') as HTMLElement).getByRole('button', { name: '再読み込み' })).toBeTruthy()
  })

  it('Googleからの予約用設定がない場合はGoogleからの再取込を案内する', async () => {
    api.openingHours.mockResolvedValue({ data: { storeId: 'store-1', hours: week(), version: 0, googleStatus: 'connected', hoursStatus: 'closed' } })
    api.inventoryDay.mockResolvedValue({ data: [], allocation: { ...allocationState, hoursStatus: 'unconfigured' } })
    render(draw())
    const title = await screen.findByText('予約用の営業時間を取り込めません')
    expect(within(title.closest('[data-list-state]') as HTMLElement).getByText('Googleから営業時間を再読み込みしてください。')).toBeTruthy()
  })

  it.each([['temporarily_closed', '臨時休業中'], ['permanently_closed', '閉業'], ['unconfigured', '開ける時間が未設定です']] as const)('時間帯の箱に%sの理由を表示する', async (status, label) => {
    api.openingHours.mockResolvedValue({ data: { storeId: 'store-1', hours: status === 'unconfigured' ? null : week(), version: 3, googleStatus: status === 'unconfigured' ? null : 'connected', hoursStatus: status } })
    api.inventoryDay.mockResolvedValue({ data: [], allocation: { ...allocationState, hoursStatus: status === 'unconfigured' ? 'unconfigured' : 'closed' } })
    render(draw())
    await waitFor(() => expect(screen.getAllByText(label).some(element => element.closest('[data-list-state]'))).toBe(true))
  })

  it('予約用の設定行がなくてもGoogleの臨時休業を優先して案内する', async () => {
    api.openingHours.mockResolvedValue({ data: { storeId: 'store-1', hours: week(), version: 0, googleStatus: 'connected', hoursStatus: 'temporarily_closed' } })
    api.inventoryDay.mockResolvedValue({ data: [], allocation: { ...allocationState, hoursStatus: 'unconfigured' } })
    render(draw())
    await waitFor(() => {
      const box = screen.getAllByText('臨時休業中').map(element => element.closest('[data-list-state]')).find(Boolean) as HTMLElement
      expect(within(box).getByText('この日のLINE予約は受け付けていません。')).toBeTruthy()
      expect(within(box).queryByText('Googleから営業時間を再読み込みしてください。')).toBeNull()
    })
  })

  it.each(['pending', 'failed'] as const)('%sの時間を未保存と断定しない', async (mode) => {
    const request = pending<ReturnType<typeof hours>>()
    api.openingHours.mockReturnValue(request.promise)
    render(draw())
    await screen.findByText('この日の時間帯がありません')
    expect(screen.queryByText(missingHours)).toBeNull()
    if (mode === 'failed') {
      await act(async () => request.reject(new Error('fixture failure')))
      await screen.findByText(/開ける時間を確認できません。再読み込みしてください。/)
      expect(screen.getByRole('button', { name: '再読み込み' })).toBeTruthy()
      expect(screen.queryByText(missingHours)).toBeNull()
    }
  })

  it('同じ画面でaccountをA→B→Aに戻しても古いAの成功を使わない', async () => {
    const old = pending<ReturnType<typeof hours>>(), current = pending<ReturnType<typeof hours>>()
    api.openingHours.mockReturnValueOnce(old.promise).mockResolvedValueOnce(hours(2)).mockReturnValueOnce(current.promise)
    const ctx = context(); const view = render(draw(ctx))
    await waitFor(() => expect(api.openingHours).toHaveBeenCalledTimes(1))
    state.account = 'account-2'; view.rerender(draw(ctx))
    await waitFor(() => expect(api.openingHours).toHaveBeenCalledTimes(2))
    state.account = 'account-1'; view.rerender(draw(ctx))
    await waitFor(() => expect(api.openingHours).toHaveBeenCalledTimes(3))
    await act(async () => old.resolve(hours()))
    expect(screen.queryByText(missingHours)).toBeNull()
    await act(async () => current.resolve(hours()))
    expect(screen.getAllByText(missingHours)).toHaveLength(1)
  })

  it('店を切り替えた後の古い成功と失敗から理由を出さない', async () => {
    const old = pending<ReturnType<typeof hours>>(), current = pending<ReturnType<typeof hours>>()
    api.openingHours.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    const ctx = context(); const view = render(draw(ctx))
    await waitFor(() => expect(api.openingHours).toHaveBeenCalledTimes(1))
    const other = { ...ctx, store: { ...ctx.store!, id: 'store-2' }, selectedStoreId: 'store-2' }
    view.rerender(draw(other))
    await waitFor(() => expect(api.openingHours).toHaveBeenCalledTimes(2))
    await act(async () => old.resolve(hours()))
    expect(screen.queryByText(missingHours)).toBeNull()
    await act(async () => current.reject(new Error('fixture failure')))
    expect(screen.queryByText(missingHours)).toBeNull()
  })

  it('要求した店と異なる成功応答を未保存と断定しない', async () => {
    api.openingHours.mockResolvedValue({ data: { ...hours().data, storeId: 'other-store' } })
    render(draw())
    await screen.findByText(/開ける時間を確認できません。再読み込みしてください。/)
    expect(screen.queryByRole('switch', { name: '月曜日に予約を受ける' })).toBeNull()
    expect(screen.queryByText(missingHours)).toBeNull()
  })

  it('営業時間が未設定なら在庫を読み取れても配分の編集を案内しない', async () => {
    api.inventoryDay.mockResolvedValue({ data: [allocation], allocation: { ...allocationState, hoursStatus: 'unconfigured' } })
    render(draw())
    await screen.findByText('19:00 の卓')
    expect(changeStandard().disabled).toBe(true)
    expect(screen.getAllByText(missingHours)).toHaveLength(1)
    expect(api.saveScopedInventoryAllocation).not.toHaveBeenCalled()
  })

  it('確認できた有効卓0の理由を既存の座席・卓の入口へ添え、総数と保存可否を変えない', async () => {
    api.openingHours.mockResolvedValue(hours(3)); api.inventoryDay.mockResolvedValue({ data: [allocation], allocation: allocationState })
    render(draw(context(true)))
    await screen.findByText(noTables)
    expect(screen.getAllByText(noTables)).toHaveLength(1)
    expect(screen.getByRole('link', { name: '座席・卓管理で変更する →' }).getAttribute('href')).toBe('/restaurant-test/tables')
    expect(screen.getByText('1枠の総数 0席')).not.toBeNull()
    expect(changeStandard().disabled).toBe(true)
  })

  it('有効卓が1つ残る時とsnapshotの取得元が未確認の時は卓0と断定しない', async () => {
    const ctx = context(true); ctx.data.tables[0].is_active = 1
    const view = render(draw(ctx)); await screen.findByText('この日の時間帯がありません')
    expect(screen.queryByText(noTables)).toBeNull()
    const stopped = context(true); stopped.tableDefinition = undefined
    view.rerender(draw(stopped))
    expect(screen.queryByText(noTables)).toBeNull()
    stopped.tableDefinition = { accountId: 'account-2', snapshot: stopped.data }; view.rerender(draw(stopped))
    expect(screen.queryByText(noTables)).toBeNull()
    stopped.tableDefinition = { accountId: state.account, snapshot: snapshotOf() }; view.rerender(draw(stopped))
    expect(screen.queryByText(noTables)).toBeNull()
  })

  it('本物の親画面の確認済みsnapshotからも卓0の理由を出す', async () => {
    const ctx = context(true); api.snapshot.mockResolvedValue({ data: ctx.data })
    render(<InventoryPage />)
    await screen.findByText(noTables)
    expect(api.snapshot).toHaveBeenCalledTimes(1)
    expect(api.saveScopedInventoryAllocation).not.toHaveBeenCalled()
    expect(api.generateInventory).not.toHaveBeenCalled()
  })

  it.each(['viewer', null] as const)('%sでは状態理由を重ねず既存の権限表示を保つ', async (value) => {
    state.role = verifiedStaffRole(value)
    render(draw(context(true)))
    await screen.findByText('この日の時間帯がありません')
    await screen.findByRole('switch', { name: '月曜日に予約を受ける' })
    expect(screen.queryByText(missingHours)).toBeNull()
    expect(screen.queryByText(noTables)).toBeNull()
    if (value === 'viewer') expect(changeStandard().getAttribute('data-permission-locked')).toBe('')
    if (value === 'viewer') expect(screen.getAllByText(PERMISSION_LOCK_REASON.viewer).length).toBeGreaterThan(0)
    fireEvent.click(changeStandard())
    expect(api.generateInventory).not.toHaveBeenCalled()
  })
})
