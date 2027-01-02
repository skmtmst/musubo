// @vitest-environment happy-dom
/* 「今日の確認」の［畳む］の矢印は、押した後に本当に狭まる向きを指す。幅の判定は実物を使う。 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import TodayView from '@/v8/restaurant/reservations/today'
import { tables } from '@/v8/restaurant/booking-kit/test-data'
import type { IndustryStyle } from './model'
import { TodayCheck } from './today-check'

vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1' }) }))
vi.mock('@/v8/restaurant/reservations/use-ledger-floor', () => ({ useLedgerFloor: () => ({ floor: null, error: null, reload: vi.fn() }) }))

let width = 0
const observers = new Set<() => void>()
const resize = (next: number) => act(() => { width = next; observers.forEach(run => run()) })

beforeEach(() => {
  window.localStorage.clear()
  observers.clear()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly run: () => void) {}
    observe() { observers.add(this.run) }
    unobserve() {}
    disconnect() { observers.delete(this.run) }
  })
  const computed = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = computed(element, pseudo)
    if (!(element instanceof HTMLElement) || !element.hasAttribute('data-board')) return style
    return new Proxy(style, { get: (target, key) => key === 'containerName' ? 'v8-page' : Reflect.get(target, key) })
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const board = (children: ReactNode) => render(<div data-board>{children}</div>)
const dashboard = (style: IndustryStyle) => <TodayCheck cards={[]} accountId="account-1" style={style} canWrite onAction={() => {}} />
const ledger = <TodayView rows={[]} later={[]} tables={tables} day={new Date('2026-10-31T00:00:00+09:00')} isToday={false} busy={false} canWrite={false} source="all" onSource={vi.fn()} onDay={vi.fn()} onAdd={vi.fn()} onOpen={vi.fn()} onDetail={vi.fn()} onReload={vi.fn()} storeId="store-1" onView={vi.fn()} />

const card = () => screen.getByRole('region', { name: '今日の確認' })
const fold = () => within(card()).getByRole('button', { name: '今日の確認を畳む' })
const arrow = (button: HTMLElement) => ['up', 'right', 'down', 'left'].filter(way => button.querySelector(`.lucide-chevron-${way}`)).join()

it.each([
  ['飲食のダッシュボード', () => dashboard('restaurant'), 1101, 'right'],
  ['飲食のダッシュボード', () => dashboard('restaurant'), 1100, 'up'],
  ['サロンのダッシュボード', () => dashboard('salon'), 1400, 'up'],
  ['予約台帳', () => ledger, 1101, 'right'],
  ['予約台帳', () => ledger, 1100, 'up'],
] as const)('%s（%#）は、右の帯へ狭まる時だけ右を指す', (_name, view, size, way) => {
  width = size
  board(view())
  expect(arrow(fold())).toBe(way)
  fireEvent.click(fold())
  expect(card().hasAttribute('data-today-rail')).toBe(way === 'right')
  expect(arrow(within(card()).getByRole('button', { name: '今日の確認を開く' }))).toBe(way === 'right' ? 'left' : 'down')
})

it('開いたまま幅が変わると、矢印も押した後の向きに合わせて変わる', () => {
  width = 1400
  board(dashboard('restaurant'))
  expect(arrow(fold())).toBe('right')
  resize(1000)
  expect(arrow(fold())).toBe('up')
  fireEvent.click(fold())
  expect(card().hasAttribute('data-today-rail')).toBe(false)
  resize(1400)
  expect(card().hasAttribute('data-today-rail')).toBe(true)
})
