// @vitest-environment happy-dom
import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IndustryStyle, StyleDashboardPayments, StyleSnapshot } from '@line-crm/shared'
import { toAnalytics } from './adapter'
import { StyleAnalyticsView } from './analytics'

const period = { from: '2026-09-15T15:00:00Z', to: '2026-10-15T15:00:00Z', timeZone: 'Asia/Tokyo', dateBasis: 'payment' as const }
const payment: StyleDashboardPayments = { status: 'available', paidAmount: 12345, paidCount: 3, refundedAmount: 1200, refundedCount: 1, pendingCount: 2, expiredCount: 4, holdMinutes: 30, source: '/api/booking/admin/payments', period }
function snapshot(payments: StyleDashboardPayments | undefined = payment): StyleSnapshot & { analytics: Record<string, unknown> } {
  return { style: 'restaurant', asOf: '2026-10-21T03:00:00Z', ...period, dateBasis: 'visit', range: 'month',
    metrics: { bookings: { value: 17, status: 'available', unit: '件', formula: '取消を除く予約' } }, previous: {}, items: [], newBookings: [], resultId: 'fixture', payments,
    analytics: { dailyComparison: { current: [{ date: '2026-10-15', metrics: { bookings: { value: 17, status: 'available', unit: '件', formula: '開始日' } } }] }, menus: [{ menuId: 'course', bookings: 17, visits: 13, cancellations: 2 }] } }
}
function show(payments: StyleDashboardPayments | undefined = payment, error = false) {
  const onRetry = vi.fn()
  render(<StyleAnalyticsView data={toAnalytics('restaurant', snapshot(payments), 'payments', {})} error={error} onTab={() => {}} onRetry={onRetry} onRowOpen={() => {}} />)
  return onRetry
}
afterEach(cleanup)

describe('支払いの分析', () => {
  it('小タブで入金へ切り替えると予約のグラフとコース表を使わず、予約へ戻すと元の内容を保つ', () => {
    function Analysis() {
      const [tab, setTab] = useState('reservations')
      return <StyleAnalyticsView data={toAnalytics('restaurant', snapshot(), tab, { course: '夕食コース' })} error={false} onTab={setTab} onRetry={() => {}} onRowOpen={() => {}} />
    }
    render(<Analysis />)
    expect(screen.getByRole('img', { name: '日ごとの予約（来店日で数える）のグラフ' })).toBeTruthy()
    expect(screen.getByText('夕食コース')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'お支払い' }))
    expect(screen.getByRole('button', { name: 'お支払い' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(screen.getByLabelText('入金額')).getByText('¥12,345')).toBeTruthy()
    expect(within(screen.getByLabelText('返金額')).getByText('¥1,200')).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.queryByText('夕食コース')).toBeNull()
    expect(screen.queryByText(/まだ取得していません|準備中/)).toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByText(/日本時間/).textContent).toBe('9月16日（水）〜10月15日（木）（日本時間）。')
    fireEvent.click(screen.getByRole('button', { name: '予約', exact: true }))
    expect(screen.getByRole('img', { name: '日ごとの予約（来店日で数える）のグラフ' })).toBeTruthy()
    expect(screen.getByText('夕食コース')).toBeTruthy()
    expect(within(screen.getByLabelText('予約の件数')).getByText('17')).toBeTruthy()
  })

  it.each<IndustryStyle>(['restaurant', 'salon', 'consult', 'lesson'])('%sも同じ期間の支払い値だけを表示する', (style) => {
    const data = toAnalytics(style, snapshot(), 'payments', {})
    expect(data.cards.map(c => [c.id, c.valueText])).toEqual([['paidAmount', '¥12,345'], ['paidCount', '3'], ['refundedAmount', '¥1,200'], ['refundedCount', '1'], ['pendingCount', '2'], ['expiredCount', '4']])
    expect(data.chart).toBeNull()
    expect(data.table).toBeNull()
  })

  it('取得済みの0件は0と表示するが、欠けた個別値は未取得と表示する', () => {
    const zero = { ...payment, paidAmount: 0, paidCount: 0, refundedAmount: 0, refundedCount: 0, pendingCount: 0, expiredCount: 0 }
    show(zero)
    expect(within(screen.getByLabelText('入金額')).getByText('¥0')).toBeTruthy()
    expect(within(screen.getByLabelText('入金件数')).getByText('0')).toBeTruthy()
    cleanup()
    const incomplete = { ...zero, refundedAmount: undefined } as unknown as StyleDashboardPayments
    show(incomplete)
    expect(within(screen.getByLabelText('返金額')).getByText('—')).toBeTruthy()
    expect(within(screen.getByLabelText('返金額')).queryByText('¥0')).toBeNull()
  })

  it.each([
    ['missing', undefined, '選択した期間の支払い集計はまだ取得できていません。'],
    ['unavailable', { status: 'unavailable' } as const, 'このアカウントの支払い集計は利用できません。'],
    ['forbidden', { status: 'forbidden' } as const, '支払いの記録を表示する権限がありません。'],
    ['today-only', { ...payment, period: undefined }, '選択した期間の支払い集計はまだ取得できていません。'],
    ['other-period', { ...payment, period: { ...period, from: '2026-10-01T00:00:00Z' } }, '選択した期間の支払い集計はまだ取得できていません。'],
    ['other-zone', { ...payment, period: { ...period, timeZone: 'UTC' } }, '選択した期間の支払い集計はまだ取得できていません。'],
  ])('%sでは0件や予約値で埋めず、切り替え入口を保つ', (_name, payments, message) => {
    const data = toAnalytics('restaurant', { ...snapshot(), payments }, 'payments', {})
    render(<StyleAnalyticsView data={data} error={false} onTab={() => {}} onRetry={() => {}} onRowOpen={() => {}} />)
    expect(screen.getByText(message)).toBeTruthy()
    expect(screen.getByRole('button', { name: '予約', exact: true })).toBeTruthy()
    expect(screen.queryByLabelText('入金額')).toBeNull()
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('集計の読取失敗は再試行でき、古い入金額を表示しない', () => {
    const retry = show(payment, true)
    expect(screen.getByText('分析を読み込めませんでした')).toBeTruthy()
    expect(screen.queryByLabelText('入金額')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /もう一度読み込む/ }))
    expect(retry).toHaveBeenCalledOnce()
  })
})

describe('概要の支払い内訳も同じ正規集計を使う', () => {
  const overview = (style: IndustryStyle, payments: StyleDashboardPayments | undefined) => toAnalytics(style, { ...snapshot(), payments }, style === 'restaurant' ? 'reservations' : 'overview', {})
  it.each<IndustryStyle>(['restaurant', 'salon', 'consult', 'lesson'])('%sの概要は実入金・返金・期限切れを出し、未提供の割合と予定額を作らない', style => {
    const data = overview(style, payment)
    expect(data.side.find(card => card.id === 'pay')?.rows).toEqual([
      { label: '入金額（オンライン）', value: '¥12,345' }, { label: '先払いの割合', value: '—' },
      { label: '店舗払い（予定の額）', value: '—' }, { label: '返金', value: '1件 ¥1,200' }, { label: '期限切れの枠', value: '4件' },
    ])
    render(<StyleAnalyticsView data={data} error={false} onTab={() => {}} onRetry={() => {}} onRowOpen={() => {}} />)
    const side = screen.getByLabelText('お支払い（この期間）')
    expect(within(side).getByText('¥12,345')).toBeTruthy()
    expect(within(side).getByText('1件 ¥1,200')).toBeTruthy()
    expect(within(side).getByText('4件')).toBeTruthy()
  })

  it.each([
    ['missing', undefined], ['forbidden', { status: 'forbidden' } as const], ['unavailable', { status: 'unavailable' } as const],
    ['today-only', { ...payment, period: undefined }], ['wrong-period', { ...payment, period: { ...period, to: '2026-10-16T15:00:00Z' } }],
    ['wrong-zone', { ...payment, period: { ...period, timeZone: 'UTC' } }],
  ])('%sの概要は他期間・無権限の値や0を出さない', (_label, value) => {
    const data = overview('salon', value)
    const side = data.side.find(card => card.id === 'pay')!
    expect(side.rows.every(row => row.value === '—')).toBe(true)
    expect(side.note).toContain(value?.status === 'forbidden' ? '権限がありません' : value?.status === 'unavailable' ? '利用できません' : 'まだ取得できていません')
    expect(data.cards.find(card => card.id === 'bookings')?.valueText).toBe('17')
    expect(data.chart).toBeTruthy()
  })

  it('概要でも実測の0円/0件と個別欠測を分ける', () => {
    const data = overview('salon', { ...payment, paidAmount: 0, refundedCount: 0, refundedAmount: 0, expiredCount: 0 })
    const rows = data.side.find(card => card.id === 'pay')!.rows
    expect(rows.map(row => row.value)).toEqual(['¥0', '—', '—', '0件 ¥0', '0件'])
    const partial = overview('salon', { ...payment, paidAmount: undefined, refundedAmount: undefined } as unknown as StyleDashboardPayments)
    expect(partial.side.find(card => card.id === 'pay')!.rows.map(row => row.value)).toEqual(['—', '—', '—', '1件 —', '4件'])
  })
})

describe('コースごとの予約の名前（12/21 健太の点検 7 番）', () => {
  it('内部の ID や unknown をそのまま出さない', () => {
    const s = snapshot()
    s.analytics.menus = [{ menuId: 'course', bookings: 3, visits: 2, cancellations: 0 }, { menuId: 'unknown', bookings: 1, visits: 1, cancellations: 0 }, { menuId: 'b3f1c2d4-gone', bookings: 1, visits: 0, cancellations: 1 }, { menuId: 'null', bookings: 2, visits: 2, cancellations: 0 }]
    const value = toAnalytics('restaurant', s, 'reservations', { course: '夕食コース' })
    expect(value.table?.rows.map((row) => row.name)).toEqual(['夕食コース', 'コースが分からない', 'いまは無いコース', '席のみ'])
    expect(value.table?.rows.flatMap((row) => row.cells.map((c) => c.note)).filter(Boolean)).toEqual([])
  })
  it('いまは無いコースが何件あっても1行にまとめ、どの列の合計も変えない', () => {
    const s = snapshot()
    const rate = (numerator: number, denominator: number) => ({ value: numerator / denominator, numerator, denominator, status: 'available' as const, unit: '割合', formula: '無断 / 予約' })
    const menus = [
      { menuId: 'gone-1', bookings: 3, visits: 2, cancellations: 1, noShowRate: rate(1, 3) }, { menuId: 'course', bookings: 4, visits: 4, cancellations: 0, noShowRate: rate(0, 4) },
      { menuId: 'gone-2', bookings: 7, visits: 5, cancellations: 2, noShowRate: rate(1, 7) }, { menuId: 'unknown', bookings: 1, visits: 1, cancellations: 0, noShowRate: rate(0, 1) },
    ]
    s.analytics.menus = menus
    const rows = toAnalytics('restaurant', s, 'reservations', { course: '夕食コース' }).table!.rows
    expect(rows.map((row) => [row.name, ...row.cells.map((c) => c.text)])).toEqual([
      ['いまは無いコース', '10', '7', '3', '20%'], ['夕食コース', '4', '4', '0', '0%'], ['コースが分からない', '1', '1', '0', '0%'],
    ])
    for (const [index, key] of (['bookings', 'visits', 'cancellations'] as const).entries()) expect(rows.reduce((total, row) => total + Number(row.cells[index].text), 0)).toBe(menus.reduce((total, menu) => total + menu[key], 0))
    s.analytics.menus = menus.map((menu) => menu.menuId === 'gone-2' ? { ...menu, noShowRate: undefined } : menu)
    expect(toAnalytics('restaurant', s, 'reservations', { course: '夕食コース' }).table!.rows[0].cells.map((c) => c.text)).toEqual(['10', '7', '3', '—'])
  })
  it('件数不足で伏せた行が1つでもあれば、まとめた行の無断率も伏せ、件数は足す', () => {
    const s = snapshot()
    const row = (menuId: string, bookings: number, hidden: boolean) => ({ menuId, bookings, visits: bookings, cancellations: 0, noShowRate: { value: hidden ? null : 1 / bookings, numerator: 1, denominator: bookings, status: hidden ? 'insufficient_sample' as const : 'available' as const, unit: '割合', formula: '無断 / 予約' } })
    const cells = (...menus: ReturnType<typeof row>[]) => { s.analytics.menus = menus; return toAnalytics('restaurant', s, 'reservations', {}).table!.rows.map((r) => r.cells.map((c) => c.text)) }
    expect(cells(row('gone-1', 2, true), row('gone-2', 2, true))).toEqual([['4', '4', '0', '—']])
    expect(cells(row('gone-1', 8, false), row('gone-2', 2, true))).toEqual([['10', '10', '0', '—']])
    expect(cells(row('gone-1', 2, true), row('gone-2', 8, false))).toEqual([['10', '10', '0', '—']])
    expect(cells(row('gone-1', 12, false), row('gone-2', 8, false))).toEqual([['20', '20', '0', '10%']])
  })
  it('飲食店の分析は中身のある切り口だけを出す（12/21 健太の点検 1 番）', () => {
    expect(toAnalytics('restaurant', snapshot(), 'reservations', {}).tabs.map((tab) => tab.id)).toEqual(['reservations', 'payments', 'checkout'])
  })
})
