// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ReservationBoardEntry, RestaurantFloor } from '@line-crm/shared'
import ReservationBoard from './reservation-board'
import { ApiError } from '@/lib/api/transport/errors'

const entry: ReservationBoardEntry = {
  id: 'reservation-unassigned', kind: 'seats', version: 1, scopeId: 'store-1',
  startsAt: '2026-10-31T12:00:00Z', endsAt: '2026-10-31T14:00:00Z',
  status: 'confirmed', customerName: '見本 114', guestCount: 2,
  resourceIds: [], resourceLabel: null, source: 'phone', courseName: null,
  note: null, dining: null, holdExpiresAt: null,
}
const floor: RestaurantFloor = { id: 'floor-1', storeId: 'store-1', name: '1階', width: 600, height: 400, version: 1, outline: [], fixtures: [], tables: [] }

afterEach(cleanup)

const row = () => within(screen.getByRole('region', { name: '未配席の予約' }))
const free = [{ id: 't-1', label: '2人卓', maxCapacity: 2 }, { id: 't-2', label: '窓側', maxCapacity: 4 }]
const tables = [{ id: 't-1', label: 'T1', capacity: 2, active: true }, { id: 't-2', label: 'T2', capacity: 4, active: true }]
const board = (props: Partial<React.ComponentProps<typeof ReservationBoard>> = {}) =>
  render(<ReservationBoard entries={[entry]} resources={tables} dates={['2026-10-31']} axis="resource" canWrite onOpen={vi.fn()} loadFreeTables={async () => free} onMove={async () => {}} {...props} />)

it.each(['resource', 'floor'] as const)('席の%s表示では、卓が決まっていない予約の時間・人数・名前を出し、名前から詳細を開ける', axis => {
  const open = vi.fn()
  render(<ReservationBoard entries={[entry]} resources={[]} dates={['2026-10-31']} axis={axis} floor={floor} onOpen={open} />)
  expect(row().getByRole('heading', { name: '卓が決まっていない予約（未配席） 1件 要確認' })).toBeTruthy()
  expect(row().getByText('21:00〜23:00')).toBeTruthy()
  expect(row().getByText('2名')).toBeTruthy()
  fireEvent.click(row().getByRole('button', { name: '見本 114・21:00〜23:00・2名' }))
  expect(open).toHaveBeenCalledExactlyOnceWith('reservation-unassigned')
  expect(row().queryByRole('button', { name: /の卓を決める/ })).toBeNull()
})

it('卓を決めるを押すと、その時間に空いている卓から選び、同じ時間のまま卓だけを送る', async () => {
  const move = vi.fn().mockResolvedValue(undefined), load = vi.fn().mockResolvedValue(free)
  board({ onMove: move, loadFreeTables: load })
  fireEvent.click(row().getByRole('button', { name: /の卓を決める/ }))
  const first = await screen.findByRole('menuitem', { name: /T1/ })
  expect(first.textContent).toContain('おすすめ')
  expect(load).toHaveBeenCalledExactlyOnceWith(entry)
  fireEvent.click(screen.getByRole('menuitem', { name: /T2/ }))
  await waitFor(() => expect(move).toHaveBeenCalledExactlyOnceWith('reservation-unassigned', { kind: 'seats', expectedVersion: 1, startsAt: entry.startsAt, endsAt: entry.endsAt, tableId: 't-2' }))
})

it.each([
  [new ApiError(409, '卓が重なる', 'table_conflict'), /先に別の予約が入りました/],
  [new ApiError(409, '入る卓がない', 'availability_conflict'), /ほかの卓が決まっていない予約が入れなくなります/],
  [new ApiError(409, 'version_conflict'), /内容が変わっています/],
  [new ApiError(500, 'server'), /決まったか確認できませんでした/],
  [new TypeError('offline'), /決まったか確認できませんでした/],
])('決められなかった理由を分けて知らせ、もう一度選べる（%s）', async (error, message) => {
  board({ onMove: vi.fn().mockRejectedValue(error) })
  fireEvent.click(row().getByRole('button', { name: /の卓を決める/ }))
  fireEvent.click(await screen.findByRole('menuitem', { name: /T1/ }))
  expect(await row().findByText(message)).toBeTruthy()
  await waitFor(() => expect((row().getByRole('button', { name: /の卓を決める/ }) as HTMLButtonElement).disabled).toBe(false))
})

it('調べるのに時間がかかっても、一覧が開いた時に最初の卓へ焦点が入る', async () => {
  let finish = (_: typeof free) => {}
  board({ loadFreeTables: () => new Promise(resolve => { finish = resolve }) })
  fireEvent.click(row().getByRole('button', { name: /の卓を決める/ }))
  await new Promise(resolve => setTimeout(resolve, 400))
  expect(screen.queryByRole('menu')).toBeNull()
  finish(free)
  const first = await screen.findByRole('menuitem', { name: /T1/ })
  await waitFor(() => expect(document.activeElement).toBe(first))
})

it('承認待ちは札で分かる。退店済みだけのときは件数を出さない', () => {
  const view = board({ entries: [{ ...entry, status: 'pending' }] })
  expect(row().getByText('承認待ち')).toBeTruthy()
  view.unmount()
  board({ entries: [{ ...entry, departedAt: '2026-10-31T14:00:00Z' }] })
  expect(row().getByRole('heading', { name: '卓が決まっていない予約（未配席）' })).toBeTruthy()
})

it('紙には全件を出し、押すものを出さない', () => {
  render(<ReservationBoard paper entries={['a', 'b', 'c', 'd', 'e'].map(id => ({ ...entry, id }))} resources={tables} dates={['2026-10-31']} axis="resource" onOpen={vi.fn()} />)
  expect(row().getAllByRole('listitem')).toHaveLength(5)
  expect(row().queryByRole('button', { name: /を見る|卓を決める/ })).toBeNull()
})

it('空いている卓が無いとき・読み込めないときは、理由を出して次の操作を残す', async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue([])
  board({ loadFreeTables: load })
  fireEvent.click(row().getByRole('button', { name: /の卓を決める/ }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'もう一度調べる' }))
  expect(await screen.findByRole('menuitem', { name: 'この時間に空いている卓がありません' })).toBeTruthy()
  expect(screen.getByRole('menuitem', { name: '予約の内容を見る' })).toBeTruthy()
})

it('退店済みは数えず、卓を決めるも出さない。4件からは畳んで残りを開ける', () => {
  const entries = ['a', 'b', 'c', 'd'].map((id, index) => ({ ...entry, id, customerName: `見本 ${id}`, departedAt: index === 0 ? '2026-10-31T14:00:00Z' : null }))
  board({ entries })
  expect(row().getByRole('heading', { name: '卓が決まっていない予約（未配席） 3件 要確認' })).toBeTruthy()
  expect(row().getAllByRole('button', { name: /の卓を決める/ })).toHaveLength(3)
  expect(row().queryByText('見本 aさん')).toBeNull()
  fireEvent.click(row().getByRole('button', { name: 'ほか1件を見る' }))
  expect(row().getByText('見本 aさん')).toBeTruthy()
  expect(row().getAllByRole('button', { name: /の卓を決める/ })).toHaveLength(3)
  fireEvent.click(row().getByRole('button', { name: '閉じる' }))
  expect(row().queryByText('見本 aさん')).toBeNull()
})

it('人の予約には未配席の見出しがないため、札に未配席を残す', () => {
  const open = vi.fn()
  render(<ReservationBoard kind="people" entries={[{ ...entry, kind: 'people' }]} resources={[]} dates={['2026-10-31']} onOpen={open} />)
  expect(screen.queryByRole('region', { name: '未配席の予約' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '見本 114・未配席' }))
  expect(open).toHaveBeenCalledExactlyOnceWith('reservation-unassigned')
})

it('時間の盤では、卓の数が多くても先に気づけるよう未配席を目盛りと卓の行より前に置く', () => {
  const resources = Array.from({ length: 18 }, (_, index) => ({ id: `t-${index}`, label: `卓${index}`, capacity: 4, active: true }))
  const { container } = render(<ReservationBoard entries={[entry]} resources={resources} dates={['2026-10-31']} axis="resource" onOpen={vi.fn()} />)
  const row = screen.getByRole('region', { name: '未配席の予約' })
  const firstTable = [...container.querySelectorAll('strong')].find(node => node.textContent?.includes('卓0'))!
  expect(row.compareDocumentPosition(screen.getByRole('group', { name: '時間の目盛り' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(row.compareDocumentPosition(firstTable) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('印刷の盤でも、卓が決まっていない予約を盤の前に畳まず全件出し、卓を決める操作は出さない', () => {
  const many = Array.from({ length: 5 }, (_, index) => ({ ...entry, id: `u-${index}`, customerName: `見本 ${index}` }))
  const { container } = render(<ReservationBoard paper entries={many} resources={tables} dates={['2026-10-31']} axis="resource" onOpen={vi.fn()} />)
  const region = screen.getByRole('region', { name: '未配席の予約' })
  for (const e of many) expect(within(region).getByText(new RegExp(e.customerName))).toBeTruthy()
  expect(within(region).queryByRole('button', { name: /卓を決める|ほか/ })).toBeNull()
  expect(region.compareDocumentPosition(container.querySelector('[data-board-paper]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})
