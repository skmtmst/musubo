// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ snapshot: vi.fn(), createTable: vi.fn(), deleteTable: vi.fn(), updateTable: vi.fn(), stopTable: vi.fn() }))
const floorApi = vi.hoisted(() => ({ floors: vi.fn(), saveFloor: vi.fn() }))
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push() {}, replace() {}, back() {} }), usePathname: () => '/restaurant-test/tables', useSearchParams: () => new URLSearchParams() }))
vi.mock('@/lib/api/helpers/reservation-board', () => ({ reservationBoardApi: floorApi }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1', accounts: [{ id: 'account-1', name: '本店LINE' }] }) }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: api }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => role.value, canManageRole: (value: string | null) => value === 'owner' || value === 'admin' }))

import TablesPage from './tables'
import { joinChoices, newJoinGroup } from './table-draft'
import type { RestaurantTable } from '@/lib/restaurant-test-api'
import { ApiError } from '@/lib/api/transport/errors'
import { snapshotOf, tables } from '../booking-kit/test-data'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { pickEntity } from '@/components/shared/entity-picker-test-helpers'

const rows = tables.map(table => ({ confirmation_revision: 1, floor_version: 3, ...table, floor_id: 'f1' }))
const floor = { id: 'f1', storeId: 'store-1', name: '1階', width: 900, height: 400, version: 3, outline: [], fixtures: [], tables: rows.map((row, index) => ({ id: row.id, x: 30 + index * 130, y: 120, width: 80, height: 80, rotation: 0, shape: 'rectangle' as const, minCapacity: row.min_capacity, maxCapacity: row.max_capacity })) }
const terrace = { ...floor, id: 'f2', name: 'テラス', version: 8, tables: [] }

beforeEach(() => {
  role.value = 'owner'
  api.snapshot.mockResolvedValue({ data: snapshotOf({ tables: rows, reservations: [] }) })
  floorApi.floors.mockResolvedValue({ success: true, data: [floor, terrace] })
  for (const fn of [api.updateTable, api.stopTable, floorApi.saveFloor]) fn.mockReset().mockResolvedValue({ success: true })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

const panel = () => within(screen.getByRole('region', { name: '卓の詳細' }))
async function open(name = '窓側4人卓') {
  render(<TablesPage />)
  const map = await screen.findByRole('group', { name: '1階の座席表' })
  fireEvent.click(within(map).getByRole('button', { name }))
  return map
}
const label = () => panel().getByLabelText('表示名') as HTMLInputElement
const save = () => fireEvent.click(panel().getByRole('button', { name: '変更を保存' }))
const disabled = (name: string) => (panel().getByRole('button', { name }) as HTMLButtonElement).disabled

describe('座席図の右の卓の詳細', () => {
  it('開いた直後は卓を選ばず、押すと何ができるかを出す', async () => {
    render(<TablesPage />)
    await screen.findByRole('group', { name: '1階の座席表' })
    expect(panel().getByText('卓を押すと、ここで名前・人数・椅子の位置を変えられます。')).toBeTruthy()
    expect(panel().queryByRole('textbox')).toBeNull()
    expect(document.querySelector('[class*="detailRowSelected"]')).toBeNull()
  })

  it('卓を押すと、名前・人数・階・椅子・席の条件・つながる卓・受付の今の値が出る', async () => {
    await open()
    expect(label().value).toBe('窓側4人卓')
    expect((panel().getByLabelText('最大人数') as HTMLInputElement).value).toBe('4')
    for (const text of ['階・エリア', '椅子の位置と数', '椅子の配置', '禁煙・喫煙', 'つながる卓', '予約受付']) expect(panel().getByText(text)).toBeTruthy()
    expect(panel().getByText(/椅子4席/)).toBeTruthy()
    expect(panel().getByRole('button', { name: 'つながる卓' }).textContent).toContain('T2とつなげる')
    expect(disabled('変更を保存')).toBe(true)
    expect(document.querySelector('aside[data-expanded]')).not.toBeNull()
  })

  it('変えた項目だけを送り、ほかの人が変えた項目と配置は上書きしない', async () => {
    await open()
    fireEvent.change(label(), { target: { value: '窓側の席' } })
    fireEvent.change(panel().getByLabelText('最大人数'), { target: { value: '5' } })
    save()
    await waitFor(() => expect(api.updateTable).toHaveBeenCalledWith('account-1', 't3', { label: '窓側の席', minCapacity: 2, maxCapacity: 5, expectedVersion: 3 }))
  })

  it('椅子を置く側を変えて保存できる', async () => {
    await open()
    fireEvent.click(within(panel().getByRole('group', { name: '椅子の配置' })).getByRole('button', { name: '片側' }))
    fireEvent.click(within(panel().getByRole('group', { name: '椅子を置く側' })).getByRole('button', { name: '右' }))
    save()
    await waitFor(() => expect(api.updateTable).toHaveBeenCalledWith('account-1', 't3', { chairArrangement: 'one', chairSide: 'right', expectedVersion: 3 }))
  })

  it('人数の誤りは欄に理由を出し、保存しない。変更をやめると元の値へ戻る', async () => {
    await open()
    fireEvent.change(panel().getByLabelText('最大人数'), { target: { value: '1' } })
    save()
    expect(await panel().findByText('最大人数は最小人数以上の整数にしてください。')).toBeTruthy()
    expect(api.updateTable).not.toHaveBeenCalled()
    fireEvent.click(panel().getByRole('button', { name: '変更をやめる' }))
    expect((panel().getByLabelText('最大人数') as HTMLInputElement).value).toBe('4')
    expect(panel().queryByText('最大人数は最小人数以上の整数にしてください。')).toBeNull()
    expect(disabled('変更をやめる')).toBe(true)
  })

  it('ほかの卓の卓番は使えない', async () => {
    await open()
    fireEvent.change(panel().getByLabelText('卓番'), { target: { value: 'T1' } })
    save()
    expect(await panel().findByText('この卓番はすでに使われています。別の卓番を入力してください。')).toBeTruthy()
    expect(api.updateTable).not.toHaveBeenCalled()
  })

  it('未保存のまま別の卓を押すと確かめ、続けるなら元の卓の印と入力を残す', async () => {
    const map = await open()
    fireEvent.change(label(), { target: { value: '窓側の席' } })
    fireEvent.click(within(map).getByRole('button', { name: '4人卓' }))
    const dialog = await screen.findByRole('dialog', { name: '保存していない変更があります' })
    expect(dialog.textContent).toContain('卓の詳細の変更')
    fireEvent.click(within(dialog).getByRole('button', { name: '編集を続ける' }))
    expect(label().value).toBe('窓側の席')
    expect(screen.getByText('T3 · 窓側4人卓').closest('li')!.className).toContain('detailRowSelected')
    fireEvent.click(within(map).getByRole('button', { name: '4人卓' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^保存せずに/ }))
    await waitFor(() => expect(label().value).toBe('4人卓'))
    expect(api.updateTable).not.toHaveBeenCalled()
  })

  it('単独の卓とつなぐ時は、相手を先に組へ入れてから、進んだ版で自分を入れる', async () => {
    await open('4人卓')
    fireEvent.click(panel().getByRole('button', { name: 'つながる卓' }))
    fireEvent.click(within(screen.getByRole('option', { name: 'T1とつなげる' })).getByRole('button'))
    save()
    await waitFor(() => expect(api.updateTable).toHaveBeenCalledTimes(2))
    expect(api.updateTable.mock.calls).toEqual([
      ['account-1', 't1', { joinGroup: 'B', expectedVersion: 3 }],
      ['account-1', 't4', { joinGroup: 'B', expectedVersion: 4 }],
    ])
  })

  it('つながりを外せる', async () => {
    await open()
    fireEvent.click(panel().getByRole('button', { name: 'つながる卓' }))
    fireEvent.click(within(screen.getByRole('option', { name: 'つなげない' })).getByRole('button'))
    save()
    await waitFor(() => expect(api.updateTable).toHaveBeenCalledWith('account-1', 't3', { joinGroup: null, expectedVersion: 3 }))
  })

  it('別の階へ移す時は、移す先の空いている位置と版を送り、元の階のつながりを外す', async () => {
    await open()
    await pickEntity('階・エリア', 'テラス')
    save()
    await waitFor(() => expect(api.updateTable).toHaveBeenCalledWith('account-1', 't3', { floorId: 'f2', expectedTargetVersion: 8, floorX: expect.any(Number), floorY: expect.any(Number), joinGroup: null, expectedVersion: 3 }))
  })

  it('移す先が200卓なら、送らずに理由を出して入力を残す', async () => {
    const full = { ...terrace, tables: Array.from({ length: 200 }, (_, index) => ({ ...floor.tables[0], id: `x${index}` })) }
    floorApi.floors.mockResolvedValue({ success: true, data: [floor, full] })
    await open()
    fireEvent.change(label(), { target: { value: '窓側の席' } })
    await pickEntity('階・エリア', 'テラス')
    save()
    expect(await panel().findByText('1つの階・エリアに置ける卓は200卓までです。')).toBeTruthy()
    expect(label().value).toBe('窓側の席')
    expect(api.updateTable).not.toHaveBeenCalled()
    expect(floorApi.saveFloor).not.toHaveBeenCalled()
  })

  it('原因の分からない失敗は、内部の文を出さず決まった文を出して入力を残す', async () => {
    api.updateTable.mockRejectedValue(new ApiError(500, 'API error: 500'))
    await open()
    fireEvent.change(label(), { target: { value: '窓側の席' } })
    save()
    expect(await panel().findByText('卓を保存できませんでした。')).toBeTruthy()
    expect(panel().queryByText(/API error/)).toBeNull()
    expect(label().value).toBe('窓側の席')
  })

  it('受付を停止中にすると、卓を変える前に先の予約を確かめる窓を開く', async () => {
    await open()
    fireEvent.click(panel().getByRole('button', { name: '停止中' }))
    save()
    expect(await screen.findByRole('dialog', { name: '卓「T3・窓側4人卓」を止めますか？' })).toBeTruthy()
    expect(api.updateTable).not.toHaveBeenCalled()
  })

  it('ほかの人が先に変えた時は、入力を残して最新を読み込める', async () => {
    api.updateTable.mockRejectedValue(new ApiError(409, '座席図を読み直してください', 'version_conflict'))
    await open()
    fireEvent.change(label(), { target: { value: '窓側の席' } })
    save()
    const reload = await panel().findByRole('button', { name: '最新を読み込む' })
    expect(label().value).toBe('窓側の席')
    const reads = api.snapshot.mock.calls.length
    fireEvent.click(reload)
    await waitFor(() => expect(api.snapshot.mock.calls.length).toBeGreaterThan(reads))
    expect(label().value).toBe('窓側の席')
  })

  it('変える権限が無い人には、値だけを見せて入力と保存を出さない', async () => {
    role.value = verifiedStaffRole('staff')
    await open()
    expect(panel().getByText('2〜4名')).toBeTruthy()
    expect(panel().getByText('T2とつなげる')).toBeTruthy()
    expect(panel().getByText('椅子4席を自動配置')).toBeTruthy()
    for (const kind of ['textbox', 'spinbutton', 'switch'] as const) expect(panel().queryByRole(kind)).toBeNull()
    expect(panel().getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['卓の詳細を閉じる'])
  })

  it('閉じると案内へ戻る', async () => {
    await open()
    fireEvent.click(panel().getByRole('button', { name: '卓の詳細を閉じる' }))
    expect(panel().getByText(/^卓を押すと/)).toBeTruthy()
  })
})

it('卓が1つだけの組は単独の卓として選べ、新しい組には使っていない名前を付ける', () => {
  const list = [{ id: 'a', code: 'A1', store_id: 's', join_group: null }, { id: 'b', code: 'B1', store_id: 's', join_group: 'A' }] as RestaurantTable[]
  expect(joinChoices(list, 'a', 'floor-s').map(choice => choice.value)).toEqual(['', 'table:b'])
  expect(newJoinGroup(list)).toBe('B')
})
