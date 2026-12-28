// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReservationBoardEntry, RestaurantClosure } from '@line-crm/shared'
import ReservationBoard from './reservation-board'

const DAY = '2026-10-01'
const PREV = '2026-09-30'
const NEXT = '2026-10-02'
const at = (day: string, hm: string) => new Date(`${day}T${hm}:00+09:00`).toISOString()

const weekHours = (periods: Array<{ opensAt: string; closesAt: string }>) =>
  Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods }))

const resources = [
  { id: 't1', label: 'T1', capacity: 2, active: true },
  { id: 't2', label: 'T2', capacity: 4, active: true },
  { id: 't3', label: 'T3', capacity: 4, active: true },
  { id: 't4', label: 'T4', capacity: 6, active: true },
]

const entry = (
  id: string,
  startsAt: string,
  endsAt: string,
  extra: Partial<ReservationBoardEntry> = {},
): ReservationBoardEntry =>
  ({
    id,
    kind: 'seats',
    version: 1,
    scopeId: 'store-1',
    startsAt,
    endsAt,
    status: 'confirmed',
    customerName: id,
    guestCount: 2,
    resourceIds: ['t1'],
    resourceLabel: 'T1',
    source: 'line',
    courseName: 'おまかせコース',
    note: null,
    dining: null,
    holdExpiresAt: null,
    ...extra,
  }) as ReservationBoardEntry

const closureItem: RestaurantClosure = {
  id: 'c-1',
  storeId: 'store-1',
  name: '点検',
  startDate: DAY,
  endDate: DAY,
  allDay: false,
  startTime: '17:00',
  endTime: '18:30',
  kind: 'maintenance',
  memo: '設備点検',
  tableIds: ['t3'],
  notifyMedia: false,
  createdBy: null,
  createdByName: null,
  createdAt: '2026-09-01T00:00:00Z',
  updatedAt: '2026-09-01T00:00:00Z',
  version: 1,
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('予約の盤（時間）の紙の省略帯と印の説明', () => {
  it('予約の無い営業時間外を斜線の帯にまとめ、頭の省略文・凡例・紙の中の印を一致させ、画面の盤は変えない', async () => {
    const entries: ReservationBoardEntry[] = [
      entry('前夜から続くお客さま', at(PREV, '23:00'), at(DAY, '01:00'), { resourceIds: ['t1'] }),
      entry('株式会社見本商事営業本部とても長いお名前のお客さま', at(DAY, '18:00'), at(DAY, '20:00'), {
        resourceIds: ['t1'],
        guestCount: 4,
        currentAllergy: 'えび・そば',
      }),
      entry('押さえ枠', at(DAY, '20:30'), at(DAY, '22:00'), {
        resourceIds: ['t1'],
        status: 'pending',
        holdExpiresAt: '2099-01-01T00:00:00Z',
      }),
      entry('取消のお客さま', at(DAY, '18:00'), at(DAY, '19:30'), {
        resourceIds: ['t2'],
        status: 'cancelled',
      }),
      entry('無断取消のお客さま', at(DAY, '20:00'), at(DAY, '21:30'), {
        resourceIds: ['t2'],
        status: 'no_show',
      }),
      entry('重なり1組目', at(DAY, '19:00'), at(DAY, '21:00'), { resourceIds: ['t4'] }),
      entry('重なり2組目', at(DAY, '19:30'), at(DAY, '21:30'), { resourceIds: ['t4'] }),
    ]
    const nextDayEntries: ReservationBoardEntry[] = [
      entry('明け方の予約', at(NEXT, '01:00'), at(NEXT, '03:00'), { resourceIds: ['t2'] }),
      entry('夜通しの予約', at(DAY, '22:00'), at(NEXT, '01:30'), { resourceIds: ['t1'] }),
    ]

    const withoutHours = render(
      <ReservationBoard
        entries={entries}
        nextDayEntries={nextDayEntries}
        resources={resources}
        dates={[DAY]}
        onOpen={() => {}}
      />,
    )
    const screenBefore = withoutHours.container.querySelector('[data-reservation-board]')!.innerHTML
    withoutHours.unmount()

    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => setTimeout(() => cb(0), 0) as unknown as number)
    let headerText = ''
    let legendText = ''
    let cutLabels: string[] = []
    let states: Array<{ state: string | undefined; text: string }> = []
    let axisTimes: string[] = []
    let row4Height = ''

    vi.spyOn(window, 'print').mockImplementation(() => {
      const sheet = document.querySelector('[data-reservation-print]')!
      headerText = sheet.querySelector('p.text-body')?.textContent ?? ''
      legendText = sheet.querySelector('[data-paper-legend]')?.textContent ?? ''
      cutLabels = [...sheet.querySelectorAll('[data-paper-cut-label]')].map((el) => el.textContent ?? '')
      states = [...sheet.querySelectorAll('[data-board-paper] tbody [data-state]')].map((el) => ({
        state: (el as HTMLElement).dataset.state,
        text: el.textContent ?? '',
      }))
      axisTimes = [...sheet.querySelectorAll('[data-board-paper] thead [style]')].map((el) => el.textContent ?? '')
      const rows = [...sheet.querySelectorAll('[data-board-paper] tbody tr')]
      row4Height = (rows[3]?.querySelector('td') as HTMLElement | null)?.style.height ?? ''
    })

    const withHours = render(
      <ReservationBoard
        entries={entries}
        nextDayEntries={nextDayEntries}
        closures={[closureItem]}
        openingHours={weekHours([{ opensAt: '17:00', closesAt: '24:00' }])}
        resources={resources}
        dates={[DAY]}
        printContext="見本 渋谷店 ／ 予約元：すべて ／ 有効な予約・押さえ"
        title="10月1日（木）の予約"
        onOpen={() => {}}
      />,
    )

    // 画面の盤のHTMLは営業時間や休業を渡す前後で変わらない
    const screenAfter = withHours.container.querySelector('[data-reservation-board]')!.innerHTML
    expect(screenAfter).toBe(screenBefore)

    fireEvent.click(screen.getByRole('button', { name: '印刷' }))
    await waitFor(() => expect(headerText).toContain('1:00〜17:00 は予約がないため省略'))

    expect(headerText).toBe('見本 渋谷店 ／ 予約元：すべて ／ 有効な予約・押さえ ／ 1:00〜17:00 は予約がないため省略')
    expect(cutLabels).toEqual(['1:00〜17:00予約なし・省略'])
    expect(legendText).toContain('確定')
    expect(legendText).toContain('押さえ・承認待ち')
    expect(legendText).toContain('取消・休み')
    expect(legendText).toContain('重なり・無断取消')
    expect(legendText).toContain('太い縦線＝1時間・細い縦線＝30分')

    expect(axisTimes).toContain('前日23:00')
    expect(axisTimes).toContain('1:00')
    expect(axisTimes).toContain('17:00')
    expect(axisTimes).toContain('翌1:00')
    expect(axisTimes).toContain('翌3:00')
    expect(axisTimes).not.toContain('9:00')

    expect(states.some((s) => s.state === 'confirmed' && s.text.includes('4名') && s.text.includes('⚠ えび・そば'))).toBe(true)
    expect(states.some((s) => s.state === 'hold' && s.text.includes('・押さえ'))).toBe(true)
    expect(states.some((s) => s.state === 'cancelled' && s.text.includes('・取消'))).toBe(true)
    expect(states.some((s) => s.state === 'closed' && s.text.includes('設備点検') && s.text.includes('・休み'))).toBe(true)
    expect(states.some((s) => s.state === 'no_show' && s.text.includes('・無断取消'))).toBe(true)
    expect(states.filter((s) => s.state === 'attention')).toHaveLength(2)
    // 重なる2件がある卓の行は2段ぶんの高さに広がる
    expect(parseFloat(row4Height)).toBeGreaterThan(80)
  })

  it('省く時間が無い日は省略帯も頭の省略文も出さない', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => setTimeout(() => cb(0), 0) as unknown as number)
    let headerText = ''
    let cutCount = -1

    vi.spyOn(window, 'print').mockImplementation(() => {
      const sheet = document.querySelector('[data-reservation-print]')!
      headerText = sheet.querySelector('p.text-body')?.textContent ?? ''
      cutCount = sheet.querySelectorAll('[data-paper-cut]').length
    })

    render(
      <ReservationBoard
        entries={[entry('夜の予約', at(DAY, '18:30'), at(DAY, '20:30'))]}
        openingHours={weekHours([{ opensAt: '17:00', closesAt: '23:00' }])}
        resources={resources}
        dates={[DAY]}
        printContext="見本 渋谷店 ／ 有効な予約・押さえ"
        onOpen={() => {}}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '印刷' }))
    await waitFor(() => expect(cutCount).toBe(0))
    expect(headerText).toBe('見本 渋谷店 ／ 有効な予約・押さえ')
    expect(headerText).not.toContain('省略')
  })

  it('画面の盤と紙の盤で予約・友だち情報・控え・読取不能の注意が一致し、予約なしの時は控えを出さない', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => setTimeout(() => cb(0), 0) as unknown as number)
    const entries: ReservationBoardEntry[] = [
      entry('両方のお客さま', at(DAY, '17:00'), at(DAY, '19:00'), {
        resourceIds: ['t1'],
        allergies: [{ kind: 'option', value: 'えび' }, { kind: 'option', value: '卵' }],
        currentAllergy: 'えび、卵',
        friendAllergy: '["海老","そば"]',
        friendAllergyStatus: 'ready',
      }),
      entry('予約なし友だちあり', at(DAY, '19:30'), at(DAY, '21:30'), {
        resourceIds: ['t1'],
        allergies: [{ kind: 'option', value: 'なし' }],
        currentAllergy: 'なし',
        friendAllergy: '["くるみ"]',
        friendAllergyStatus: 'ready',
      }),
      entry('控えのみのお客さま', at(DAY, '17:00'), at(DAY, '19:00'), {
        resourceIds: ['t2'],
        allergies: [],
        currentAllergy: null,
        friendAllergy: null,
        friendAllergyStatus: 'ready',
        dining: { allergy: 'かに', allergyValues: ['かに'], anniversary: null, seatPreference: null, courseId: null, capturedAt: '2026-09-01T00:00:00Z' },
      }),
      entry('読取不能のお客さま', at(DAY, '19:30'), at(DAY, '21:30'), {
        resourceIds: ['t2'],
        allergies: [],
        currentAllergy: null,
        friendAllergy: null,
        friendAllergyStatus: 'unreadable',
      }),
      entry('控え＋読取不能のお客さま', at(DAY, '18:00'), at(DAY, '20:00'), {
        resourceIds: ['t3'],
        allergies: [],
        currentAllergy: null,
        friendAllergy: null,
        friendAllergyStatus: 'unreadable',
        dining: { allergy: 'そば', allergyValues: ['そば'], anniversary: null, seatPreference: null, courseId: null, capturedAt: '2026-09-01T00:00:00Z' },
      }),
      entry('予約なし控えあり', at(DAY, '18:00'), at(DAY, '20:00'), {
        resourceIds: ['t4'],
        allergies: [{ kind: 'option', value: 'なし' }],
        currentAllergy: 'なし',
        friendAllergy: null,
        friendAllergyStatus: 'ready',
        dining: { allergy: '落花生', allergyValues: ['落花生'], anniversary: null, seatPreference: null, courseId: null, capturedAt: '2026-09-01T00:00:00Z' },
      }),
    ]

    let paperWarnings: string[] = []
    let paperListText = ''
    vi.spyOn(window, 'print').mockImplementation(() => {
      const sheet = document.querySelector('[data-reservation-print]')!
      paperWarnings = [...sheet.querySelectorAll('[data-board-paper] [data-paper-warning]')].map(
        (el) => el.textContent ?? '',
      )
      paperListText = sheet.querySelector('table:not([data-board-paper])')?.textContent ?? ''
    })

    const view = render(
      <ReservationBoard
        entries={entries}
        openingHours={weekHours([{ opensAt: '17:00', closesAt: '22:00' }])}
        resources={resources}
        dates={[DAY]}
        onOpen={() => {}}
      />,
    )
    const screenWarnings = [...view.container.querySelectorAll('[data-booking-warning-text]')].map(
      (el) => el.textContent ?? '',
    )

    fireEvent.click(screen.getByRole('button', { name: '印刷' }))
    await waitFor(() => expect(paperWarnings.length).toBeGreaterThan(0))

    const expected = [
      '⚠ えび・卵・そば',
      '⚠ くるみ',
      '⚠ かに',
      '⚠ 友だち情報を確認できません',
      '⚠ そば・友だち情報を確認できません',
    ]
    expect(screenWarnings).toEqual(expected)
    expect(paperWarnings).toEqual(expected)
    expect(paperWarnings.some((w) => w.includes('落花生'))).toBe(false)
    expect(paperListText).toContain('アレルギー：友だち情報を確認できません')
    expect(paperListText).toContain('アレルギー：そば（友だち情報を確認できません）')
  })

  it('loadPrintEntriesが無い画面ではブラウザ標準の印刷（beforeprint）でも紙の盤を出し、狭い幅の印刷ボタンにも読み上げ名とtitleを付ける', () => {
    const view = render(
      <ReservationBoard
        entries={[entry('標準印刷のお客さま', at(DAY, '18:00'), at(DAY, '20:00'), { currentAllergy: 'えび' })]}
        openingHours={weekHours([{ opensAt: '17:00', closesAt: '23:00' }])}
        resources={resources}
        dates={[DAY]}
        title="10月1日（木）の予約"
        onOpen={() => {}}
      />,
    )

    const printButton = screen.getByRole('button', { name: '印刷' })
    expect(printButton.getAttribute('aria-label')).toBe('印刷')
    expect(printButton.getAttribute('title')).toBe('印刷')
    expect(document.querySelector('[data-reservation-print]')).toBeNull()

    window.dispatchEvent(new Event('beforeprint'))
    const sheet = document.querySelector('[data-reservation-print]')
    expect(sheet).not.toBeNull()
    expect(sheet?.querySelector('[data-board-paper]')?.textContent).toContain('標準印刷のお客さま')
    expect(sheet?.querySelector('[data-board-paper]')?.textContent).toContain('⚠ えび')
    expect(view.container.querySelector('[data-reservation-board]')?.getAttribute('data-print-active')).toBe('true')

    window.dispatchEvent(new Event('afterprint'))
    expect(document.querySelector('[data-reservation-print]')).toBeNull()
    expect(view.container.querySelector('[data-reservation-board]')?.getAttribute('data-print-active')).toBeNull()
  })

  it('loadPrintEntriesがある20件超の一覧・絞り込み中・読込中のCmd+Pでは予約表を出さず案内文だけにし、印刷ボタンでは再取得した全件と最新アレルギーを出す', async () => {
    const RELOAD_GUIDE =
      'この紙には予約を出していません。画面の［印刷］を押すと、全部の予約と最新のアレルギーを読み直して印刷します。'
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => setTimeout(() => cb(0), 0) as unknown as number)

    const allTwentyFive = Array.from({ length: 25 }, (_, index) =>
      entry(`一覧予約${index + 1}番`, at(DAY, '18:00'), at(DAY, '20:00'), {
        id: `row-${index + 1}`,
        resourceIds: [`t${(index % 4) + 1}`],
        currentAllergy: index === 24 ? 'くるみ・落花生' : index === 0 ? '旧アレルギー' : null,
      }),
    )
    const firstPageTwenty = allTwentyFive.slice(0, 20)
    const refreshedTwentyFive = allTwentyFive.map((item, index) =>
      index === 0 ? { ...item, currentAllergy: 'えび・そば' } : item,
    )

    let resolveReload!: (rows: ReservationBoardEntry[]) => void
    const loadPrintEntries = vi.fn(
      () =>
        new Promise<ReservationBoardEntry[]>((resolve) => {
          resolveReload = resolve
        }),
    )

    let printedText = ''
    let printedRowCount = 0
    vi.spyOn(window, 'print').mockImplementation(() => {
      window.dispatchEvent(new Event('beforeprint'))
      const sheet = document.querySelector('[data-reservation-print]')!
      printedText = sheet.textContent ?? ''
      printedRowCount = sheet.querySelectorAll('tbody tr').length
      window.dispatchEvent(new Event('afterprint'))
    })

    // 1. 20件を超える一覧（画面には1ページ目の20件だけ）で Cmd+P
    const view = render(
      <ReservationBoard
        axis="list"
        columns="dining"
        entries={firstPageTwenty}
        resources={resources}
        dates={[DAY]}
        loadPrintEntries={loadPrintEntries}
        title="予約一覧"
        printContext="見本 渋谷店 ／ 有効な予約"
        onOpen={() => {}}
      />,
    )

    window.dispatchEvent(new Event('beforeprint'))
    let sheet = document.querySelector('[data-reservation-print]')
    expect(sheet).not.toBeNull()
    expect(sheet?.textContent?.trim()).toBe(RELOAD_GUIDE)
    expect(sheet?.querySelector('table')).toBeNull()
    expect(sheet?.querySelector('[data-board-paper]')).toBeNull()
    expect(sheet?.textContent).not.toContain('一覧予約1番')
    expect(view.container.querySelector('[data-reservation-board]')?.getAttribute('data-print-active')).toBe('true')
    window.dispatchEvent(new Event('afterprint'))
    expect(document.querySelector('[data-reservation-print]')).toBeNull()

    // 2. 絞り込み中（画面には1件だけ表示中）の時間×卓で Cmd+P
    view.rerender(
      <ReservationBoard
        axis="resource"
        columns="dining"
        entries={[firstPageTwenty[0]!]}
        resources={resources}
        dates={[DAY]}
        loadPrintEntries={loadPrintEntries}
        title="10月1日（木）の予約"
        printContext="見本 渋谷店 ／ 予約元：LINE"
        onOpen={() => {}}
      />,
    )
    window.dispatchEvent(new Event('beforeprint'))
    sheet = document.querySelector('[data-reservation-print]')
    expect(sheet?.textContent?.trim()).toBe(RELOAD_GUIDE)
    expect(sheet?.querySelector('table')).toBeNull()
    expect(sheet?.textContent).not.toContain('一覧予約1番')
    window.dispatchEvent(new Event('afterprint'))

    // 3. ［印刷］ボタンを押して loadPrintEntries 読み込み中に Cmd+P を押した時も途中の行を出さない
    fireEvent.click(screen.getByRole('button', { name: '印刷' }))
    expect(loadPrintEntries).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-reservation-print]')).toBeNull()

    window.dispatchEvent(new Event('beforeprint'))
    sheet = document.querySelector('[data-reservation-print]')
    expect(sheet?.textContent?.trim()).toBe(RELOAD_GUIDE)
    expect(sheet?.querySelector('table')).toBeNull()
    expect(sheet?.textContent).not.toContain('旧アレルギー')
    window.dispatchEvent(new Event('afterprint'))

    // 4. 読み込み完了後の［印刷］ボタンからの印刷では、全25件と最新のアレルギーが出る
    resolveReload(refreshedTwentyFive)
    await waitFor(() => expect(printedText).toContain('一覧予約25番'))
    expect(printedText).toContain('くるみ・落花生')
    expect(printedText).toContain('えび・そば')
    expect(printedText).not.toContain('旧アレルギー')
    expect(printedText).not.toContain(RELOAD_GUIDE)
    // 卓4行（時間×卓の紙）＋一覧25行
    expect(printedRowCount).toBe(4 + 25)
  })

  it('window.printがすぐ戻るブラウザでもafterprintまで印刷用の紙を保ち、押せないまま固まらず、afterprint不発時も次の印刷・操作・離脱で片づく', async () => {
    const RELOAD_GUIDE =
      'この紙には予約を出していません。画面の［印刷］を押すと、全部の予約と最新のアレルギーを読み直して印刷します。'
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => setTimeout(() => cb(0), 0) as unknown as number)
    // iPad Safari 等のように window.print() が afterprint を待たず即座に戻る環境を再現
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {})

    let nextRows: ReservationBoardEntry[] = [entry('古い予約A', at(DAY, '18:00'), at(DAY, '20:00'), { id: 'old-a', currentAllergy: 'えび' })]
    let pendingResolve: ((rows: ReservationBoardEntry[]) => void) | null = null
    const loadPrintEntries = vi.fn(() => {
      if (pendingResolve === null && nextRows[0]?.id === 'new-b') {
        return new Promise<ReservationBoardEntry[]>((resolve) => {
          pendingResolve = resolve
        })
      }
      return Promise.resolve(nextRows)
    })

    const view = render(
      <ReservationBoard
        entries={[entry('画面の予約', at(DAY, '17:00'), at(DAY, '19:00'), { id: 'screen-1' })]}
        resources={resources}
        dates={[DAY]}
        loadPrintEntries={loadPrintEntries}
        title="10月1日（木）の予約"
        onOpen={() => {}}
      />,
    )

    const screenPrintButton = () => within(view.container).getByRole('button', { name: '印刷' }) as HTMLButtonElement

    // 1. ［印刷］を押して window.print() が即座に戻った直後も、afterprint までは紙が残り、ボタンは押せないまま固まらない
    fireEvent.click(screenPrintButton())
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1))
    const printButton = screenPrintButton()
    expect(document.querySelector('[data-reservation-print]')?.textContent).toContain('古い予約A')
    expect(view.container.querySelector('[data-reservation-board]')?.getAttribute('data-print-active')).toBe('true')
    expect(printButton.disabled).toBe(false)
    expect(printButton.getAttribute('aria-busy')).not.toBe('true')

    // 2. afterprint が来たら基本どおり紙を片づける
    window.dispatchEvent(new Event('afterprint'))
    expect(document.querySelector('[data-reservation-print]')).toBeNull()
    expect(view.container.querySelector('[data-reservation-board]')?.getAttribute('data-print-active')).toBeNull()

    // 3. afterprint が来ないまま次の［印刷］を押した時：読み込み中は古い紙を即座に消し、新しい予約だけを紙に出す
    fireEvent.click(screenPrintButton())
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(2))
    expect(document.querySelector('[data-reservation-print]')?.textContent).toContain('古い予約A')

    nextRows = [entry('新しい予約B', at(DAY, '19:00'), at(DAY, '21:00'), { id: 'new-b', currentAllergy: 'そば' })]
    fireEvent.click(screenPrintButton())
    // 読み込み開始と同時に前の紙は消える（古い予約Aが残らない）
    expect(document.querySelector('[data-reservation-print]')).toBeNull()
    expect(pendingResolve).not.toBeNull()
    pendingResolve!(nextRows)
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(3))
    const nextSheet = document.querySelector('[data-reservation-print]')
    expect(nextSheet?.textContent).toContain('新しい予約B')
    expect(nextSheet?.textContent).not.toContain('古い予約A')

    // 4. afterprint が来ないまま画面を操作（pointerdown）したら片づき、その後の Cmd+P に古い紙を出さない
    fireEvent.pointerDown(document.body)
    expect(document.querySelector('[data-reservation-print]')).toBeNull()
    expect(view.container.querySelector('[data-reservation-board]')?.getAttribute('data-print-active')).toBeNull()
    window.dispatchEvent(new Event('beforeprint'))
    expect(document.querySelector('[data-reservation-print]')?.textContent?.trim()).toBe(RELOAD_GUIDE)
    window.dispatchEvent(new Event('afterprint'))

    // 5. afterprint が来ないまま keydown でも片づく
    pendingResolve = () => {}
    nextRows = [entry('操作確認の予約C', at(DAY, '20:00'), at(DAY, '22:00'), { id: 'new-c' })]
    fireEvent.click(screenPrintButton())
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(4))
    expect(document.querySelector('[data-reservation-print]')?.textContent).toContain('操作確認の予約C')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(document.querySelector('[data-reservation-print]')).toBeNull()

    // 6. afterprint が来ないまま画面を離れた時（pagehide / unmount）も紙を残さない
    fireEvent.click(screenPrintButton())
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(5))
    expect(document.querySelector('[data-reservation-print]')).not.toBeNull()
    window.dispatchEvent(new Event('pagehide'))
    expect(document.querySelector('[data-reservation-print]')).toBeNull()

    fireEvent.click(screenPrintButton())
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(6))
    expect(document.querySelector('[data-reservation-print]')).not.toBeNull()
    view.unmount()
    expect(document.querySelector('[data-reservation-print]')).toBeNull()
  })

  it.each(['seats', 'people'] as const)(
    '%s盤でwindow.print直後の最初のbeforeprintは再取得した紙を保ち、afterprint不発のまま次のbeforeprintが来ても古い紙を残さない',
    async (kind) => {
      const RELOAD_GUIDE =
        'この紙には予約を出していません。画面の［印刷］を押すと、全部の予約と最新のアレルギーを読み直して印刷します。'
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => setTimeout(() => cb(0), 0) as unknown as number)
      const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {})

      const boardResources =
        kind === 'seats'
          ? resources
          : [{ id: 'staff-1', label: '担当A', capacity: 1, active: true }]
      const resourceId = kind === 'seats' ? 't1' : 'staff-1'
      const startHm = kind === 'seats' ? '18:00' : '10:00'
      const endHm = kind === 'seats' ? '20:00' : '11:30'

      const loadPrintEntries = vi.fn(() =>
        Promise.resolve([
          entry('印刷時点の古い予約A', at(DAY, startHm), at(DAY, endHm), {
            id: 'loaded-a',
            kind,
            resourceIds: [resourceId],
            resourceLabel: boardResources[0]!.label,
          }),
        ]),
      )

      const view = render(
        <ReservationBoard
          kind={kind}
          entries={[
            entry('画面の予約', at(DAY, startHm), at(DAY, endHm), {
              id: 'screen-1',
              kind,
              resourceIds: [resourceId],
              resourceLabel: boardResources[0]!.label,
            }),
          ]}
          resources={boardResources}
          dates={[DAY]}
          loadPrintEntries={loadPrintEntries}
          title="10月1日（木）の予約"
          onOpen={() => {}}
        />,
      )

      fireEvent.click(within(view.container).getByRole('button', { name: '印刷' }))
      await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1))
      expect(document.querySelector('[data-reservation-print]')?.textContent).toContain('印刷時点の古い予約A')

      // ボタン印刷に対する最初の beforeprint では再取得した紙をそのまま保つ
      window.dispatchEvent(new Event('beforeprint'))
      expect(document.querySelector('[data-reservation-print]')?.textContent).toContain('印刷時点の古い予約A')
      expect(document.querySelector('[data-reservation-print]')?.textContent).not.toContain(RELOAD_GUIDE)

      // afterprint も画面操作も無いまま次の beforeprint（Cmd+P 等）が来た時は古い紙を残さない
      window.dispatchEvent(new Event('beforeprint'))
      const nextSheet = document.querySelector('[data-reservation-print]')
      expect(nextSheet?.textContent?.trim()).toBe(RELOAD_GUIDE)
      expect(nextSheet?.textContent).not.toContain('印刷時点の古い予約A')
    },
  )

  it.each(['seats', 'people'] as const)(
    '%s盤でafterprint不発のまま予約データ・表示軸・印刷条件が変わったら古い紙を片づける',
    async (kind) => {
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => setTimeout(() => cb(0), 0) as unknown as number)
      const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {})

      const boardResources =
        kind === 'seats'
          ? resources
          : [{ id: 'staff-1', label: '担当A', capacity: 1, active: true }]
      const resourceId = kind === 'seats' ? 't1' : 'staff-1'
      const startHm = kind === 'seats' ? '18:00' : '10:00'
      const endHm = kind === 'seats' ? '20:00' : '11:30'

      const makeRow = (id: string, name: string) =>
        entry(name, at(DAY, startHm), at(DAY, endHm), {
          id,
          kind,
          resourceIds: [resourceId],
          resourceLabel: boardResources[0]!.label,
        })

      const initialEntries = [makeRow('row-1', '最初の予約')]
      const updatedEntries = [makeRow('row-2', '更新後の予約')]
      const thirdEntries = [makeRow('row-3', '再更新後の予約')]
      const loadPrintEntries = vi.fn(() => Promise.resolve([makeRow('printed-1', '古い印刷紙の予約')]))

      const renderProps = (
        rows: ReservationBoardEntry[],
        axis: 'resource' | 'list' = 'resource',
        printContext = '見本 渋谷店 ／ 予約元：すべて',
      ) => (
        <ReservationBoard
          kind={kind}
          axis={axis}
          entries={rows}
          resources={boardResources}
          dates={[DAY]}
          loadPrintEntries={loadPrintEntries}
          printContext={printContext}
          title="10月1日（木）の予約"
          onOpen={() => {}}
        />
      )

      const view = render(renderProps(initialEntries))
      const clickPrint = () => fireEvent.click(within(view.container).getByRole('button', { name: '印刷' }))

      // 1. invoked 状態（beforeprint 前）で予約データが変わったら古い紙を片づける
      clickPrint()
      await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1))
      expect(document.querySelector('[data-reservation-print]')?.textContent).toContain('古い印刷紙の予約')
      expect(view.container.querySelector('[data-reservation-board]')?.getAttribute('data-print-active')).toBe('true')

      view.rerender(renderProps(updatedEntries))
      expect(document.querySelector('[data-reservation-print]')).toBeNull()
      expect(view.container.querySelector('[data-reservation-board]')?.getAttribute('data-print-active')).toBeNull()

      // 2. seen-beforeprint 状態（最初の beforeprint 後・afterprint 不発）で予約データが変わっても片づける
      clickPrint()
      await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(2))
      window.dispatchEvent(new Event('beforeprint'))
      expect(document.querySelector('[data-reservation-print]')?.textContent).toContain('古い印刷紙の予約')

      view.rerender(renderProps(thirdEntries))
      expect(document.querySelector('[data-reservation-print]')).toBeNull()
      expect(view.container.querySelector('[data-reservation-board]')?.getAttribute('data-print-active')).toBeNull()

      // 3. 表示軸や印刷条件が変わった時も古い紙を片づける
      clickPrint()
      await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(3))
      window.dispatchEvent(new Event('beforeprint'))
      expect(document.querySelector('[data-reservation-print]')).not.toBeNull()

      view.rerender(renderProps(thirdEntries, 'list'))
      expect(document.querySelector('[data-reservation-print]')).toBeNull()

      clickPrint()
      await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(4))
      expect(document.querySelector('[data-reservation-print]')).not.toBeNull()

      view.rerender(renderProps(thirdEntries, 'list', '見本 渋谷店 ／ 予約元：LINE'))
      expect(document.querySelector('[data-reservation-print]')).toBeNull()
    },
  )
})
