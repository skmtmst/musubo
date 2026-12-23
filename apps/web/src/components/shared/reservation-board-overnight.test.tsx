// @vitest-environment happy-dom
import { cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReservationBoardEntry } from '@line-crm/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ReservationBoard from './reservation-board'

const DAY = '2027-02-01', NEXT = '2027-02-02'
const at = (day: string, time: string) => new Date(`${day}T${time}:00+09:00`).toISOString()
const entry = (id: string, from: string, to: string, extra: Partial<ReservationBoardEntry> = {}): ReservationBoardEntry => ({
  id, kind: 'seats', version: 4, scopeId: 's', startsAt: from, endsAt: to, status: 'confirmed', customerName: id, guestCount: 2,
  resourceIds: ['t1'], source: 'phone', ...extra,
} as ReservationBoardEntry)
const resources = [{ id: 't1', label: 'T1', capacity: 2, active: true }, { id: 't2', label: 'T2', capacity: 2, active: true }]
const evening = entry('夜の予約', at(DAY, '22:00'), at(NEXT, '00:30'))
const dawn = entry('明け方の予約', at(NEXT, '01:00'), at(NEXT, '03:00'), { resourceIds: ['t2'] })
const base = { resources, dates: [DAY], onOpen: () => {}, kind: 'seats' as const }
const setWidth = (width: number) => vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width)
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('0時をまたぐ盤', () => {
  it('翌日の予約を24時より後ろに「翌」を付けて続け、読み上げの時刻もそろえる', () => {
    const open = vi.fn()
    render(<ReservationBoard {...base} entries={[evening]} nextDayEntries={[dawn]} onOpen={open} />)
    expect(within(screen.getByRole('group', { name: '時間の目盛り' })).getByText('翌3:00')).toBeTruthy()
    const button = screen.getByRole('button', { name: /明け方の予約 2名 翌1:00/ })
    expect(button.getAttribute('aria-description')).toContain('翌1:00〜翌3:00')
    const box = button.parentElement!
    expect(parseFloat(box.style.left) + parseFloat(box.style.width)).toBeCloseTo(100)
    expect(screen.getByRole('button', { name: /夜の予約/ }).getAttribute('aria-description')).toContain('22:00〜翌0:30')
    fireEvent.click(button)
    expect(open).toHaveBeenCalledWith('明け方の予約')
  })
  it('翌日の卓が決まっていない予約も、時刻に「翌」を付けて未配席に出す', () => {
    render(<ReservationBoard {...base} entries={[evening]} nextDayEntries={[{ ...dawn, resourceIds: [] }]} />)
    expect(within(screen.getByRole('region', { name: '未配席の予約' })).getByText('翌1:00〜翌3:00')).toBeTruthy()
  })
  it('日にちが変わっても、前の夜から続く予約を残す', () => {
    render(<ReservationBoard {...base} dates={[NEXT]} entries={[evening]} />)
    expect(screen.getByRole('button', { name: /夜の予約/ })).toBeTruthy()
    expect(within(screen.getByRole('group', { name: '時間の目盛り' })).getByText('前日22:00')).toBeTruthy()
  })
  it('24時より後ろへ移すと、翌日の時刻で送る', async () => {
    const move = vi.fn().mockResolvedValue(undefined)
    const { container } = render(<ReservationBoard {...base} entries={[evening]} nextDayEntries={[dawn]} canWrite onMove={move} />)
    fireEvent.dragStart(screen.getByRole('button', { name: /明け方の予約/ }))
    const track = container.querySelector('[data-resource-id="t1"]')!
    // 17:00〜翌3:00 の10時間を 1000px とする。800px は翌1:00。
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 1000 } as DOMRect)
    const drop = createEvent.drop(track)
    Object.defineProperty(drop, 'clientX', { value: 800 })
    fireEvent(track, drop)
    await waitFor(() => expect(move).toHaveBeenCalledWith('明け方の予約', expect.objectContaining({ startsAt: at(NEXT, '01:00'), endsAt: at(NEXT, '03:00'), tableId: 't1' })))
  })
  it('紙の盤と一覧にも、翌日の明け方の予約を1回だけ載せる', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => setTimeout(() => cb(0), 0) as unknown as number)
    let paper = '', blocks = 0, listed = 0, box = '', axisText = ''
    vi.spyOn(window, 'print').mockImplementation(() => {
      const sheet = document.querySelector('[data-reservation-print]')!
      paper = sheet.textContent ?? ''
      // 紙の盤は罫線の表（data-board-paper）で、予約1件が data-state の箱1つ。一覧は盤の外の表の行。
      const dawnBoxes = [...sheet.querySelectorAll('[data-board-paper] [data-state]')].filter((node) => node.textContent?.includes('明け方の予約'))
      blocks = dawnBoxes.length
      box = dawnBoxes[0]?.textContent ?? ''
      axisText = sheet.querySelector('[data-board-paper] thead')?.textContent ?? ''
      listed = [...sheet.querySelectorAll('tbody tr')].filter((node) => !node.closest('[data-board-paper]') && node.textContent?.includes('明け方の予約')).length
    })
    render(<ReservationBoard {...base} entries={[evening]} nextDayEntries={[dawn]} loadPrintEntries={async () => [evening]} />)
    fireEvent.click(screen.getByRole('button', { name: '印刷' }))
    await waitFor(() => expect(paper).toContain('明け方の予約'))
    expect([blocks, listed]).toEqual([1, 1])
    expect(paper).toContain('翌3:00')
    // 紙の盤の箱と目盛りも、日をまたいだ時刻を「翌」で書く（25:00 などにしない）
    expect(box).toMatch(/翌\d+:\d{2}/)
    expect(axisText).toContain('翌')
    expect(axisText).not.toMatch(/2[4-9]:00/)
  })
})

it('画面を絞り込んでいても、紙には前の夜からの続きと翌日の明け方を全件載せる', async () => {
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => setTimeout(() => cb(0), 0) as unknown as number)
  let paper = '', marks: Array<[string, string | null]> = []
  vi.spyOn(window, 'print').mockImplementation(() => {
    const sheet = document.querySelector('[data-reservation-print]')!
    paper = sheet.textContent ?? ''
    marks = [...sheet.querySelectorAll('[data-board-paper] thead [data-edge], [data-board-paper] thead span')].map((node) => [node.textContent ?? '', node.getAttribute('data-edge')] as [string, string | null])
  })
  const previous = entry('前夜の予約', at('2027-01-31', '23:00'), at(DAY, '01:00'))
  render(<ReservationBoard {...base} entries={[]} nextDayEntries={[]} printAroundEntries={[previous, dawn]} loadPrintEntries={async () => [evening]} />)
  fireEvent.click(screen.getByRole('button', { name: '印刷' }))
  await waitFor(() => expect(paper).toContain('夜の予約'))
  expect(paper).toContain('前夜の予約')
  expect(paper).toContain('明け方の予約')
  // 前日23:00〜翌3:00の28時間は2時間おきの文字にし、両端は線の内側へ寄せる
  const unique = marks.filter(([text], i) => marks.findIndex(([other]) => other === text) === i)
  expect(unique.map(([text]) => text)).toEqual(['前日23:00', '1:00', '3:00', '5:00', '7:00', '9:00', '11:00', '13:00', '15:00', '17:00', '19:00', '21:00', '23:00', '翌1:00', '翌3:00'])
  expect(unique[0][1]).toBe('start')
  expect(unique.at(-1)![1]).toBe('end')
})

describe('盤の横移動', () => {
  it('夜通しで狭くなる時だけ、前後の時間へ動かす操作を出す', () => {
    setWidth(700)
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollTo').mockImplementation(() => {})
    const long = entry('朝の予約', at(DAY, '09:00'), at(DAY, '10:00'))
    render(<ReservationBoard {...base} entries={[long, evening]} nextDayEntries={[dawn]} />)
    expect(screen.getByRole('group', { name: '時間の表。横に動かせます' }).getAttribute('tabindex')).toBe('0')
    // 今日ではない日は「今の時刻へ」を出さない
    expect(screen.queryByRole('button', { name: '今の時刻へ' })).toBeNull()
    scroll.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '後の時間' }))
    expect(scroll).toHaveBeenCalledTimes(1)
  })
  it('前の日の盤を開いたまま0時を過ぎても、［今の時刻へ］で今に戻れる', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(`${NEXT}T00:30:00+09:00`))
    setWidth(700)
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollTo').mockImplementation(() => {})
    render(<ReservationBoard {...base} entries={[entry('朝の予約', at(DAY, '09:00'), at(DAY, '10:00')), evening]} nextDayEntries={[dawn]} />)
    scroll.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '今の時刻へ' }))
    // 始まりは9時、見せるのは90分前の23時。88px×14時間。
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ left: 1232 }))
  })
  it('幅が足りる夜だけの盤は、横に動かさない', () => {
    setWidth(900)
    render(<ReservationBoard {...base} entries={[entry('夕方', at(DAY, '18:00'), at(DAY, '20:00'))]} />)
    expect(screen.queryByRole('group', { name: '見る時間' })).toBeNull()
  })
  it('動かした後に読み直しで表の始まりが早まっても、見ていた時刻を保つ', () => {
    setWidth(700)
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollTo').mockImplementation(() => {})
    const morning = entry('朝の予約', at(DAY, '09:00'), at(DAY, '10:00'))
    const view = render(<ReservationBoard {...base} entries={[morning, evening]} nextDayEntries={[dawn]} />)
    const scroller = screen.getByRole('group', { name: '時間の表。横に動かせます' })
    Object.defineProperty(scroller, 'scrollLeft', { configurable: true, value: 880 })
    fireEvent.wheel(scroller)
    scroll.mockClear()
    // 88px が1時間。始まりが9時から8時へ早まると、同じ時刻は1時間ぶん右になる。
    view.rerender(<ReservationBoard {...base} entries={[entry('早朝', at(DAY, '08:00'), at(DAY, '09:00')), morning, evening]} nextDayEntries={[dawn]} />)
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ left: 968 }))
  })
})
