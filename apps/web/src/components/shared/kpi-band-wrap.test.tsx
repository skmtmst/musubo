// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import KpiBand from './kpi-band'
import KpiCard from './kpi-card'
import { kpiFitChars, kpiFitUnitPx, kpiRowChars, kpiRowUnitPx } from './kpi-number-text'
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
it.each([0, 5])('%s metrics preserve the original single band', count => {
  const { container } = render(<KpiBand maxColumns={5} aria-label="Metrics">{Array.from({ length: count }, (_, i) => <KpiCard key={i} title={`Metric ${i}`} value={i} />)}</KpiBand>)
  expect(container.querySelectorAll('[data-kpi-strip]')).toHaveLength(1)
  expect(container.querySelector('[data-shared-part="kpi-band-rows"]')).toBeNull()
  expect(screen.getByLabelText('Metrics').children.length).toBe(count)
})
it('32 metrics wrap without loss or reordering and retain unknown versus zero', () => {
  const { container } = render(<KpiBand id="all-metrics" maxColumns={5} aria-label="All metrics" layout="link-row">{Array.from({ length: 32 }, (_, i) => <KpiCard key={i} aria-label={`Metric ${i}`} title={`Metric ${i}`} value={i === 1 ? null : i} />)}</KpiBand>)
  expect(container.querySelectorAll('#all-metrics')).toHaveLength(1)
  const rows = Array.from(screen.getByLabelText('All metrics').children)
  expect(rows.map(row => row.children.length)).toEqual([5, 5, 5, 5, 5, 5, 2])
  expect(rows.flatMap(row => Array.from(row.children).map(card => card.getAttribute('aria-label')))).toEqual(Array.from({ length: 32 }, (_, i) => `Metric ${i}`))
  expect(screen.getByLabelText('Metric 0').textContent).toContain('0')
  expect(screen.getByLabelText('Metric 1').textContent).toContain('—')
})

it.each([0, NaN, -1, Infinity, 0.5])('invalid maxColumns %s preserves a finite original band', maxColumns => {
  const { container } = render(<KpiBand maxColumns={maxColumns}>{Array.from({ length: 6 }, (_, i) => <span key={i}>{i}</span>)}</KpiBand>)
  expect(container.querySelectorAll('[data-kpi-strip]')).toHaveLength(1)
  expect(container.querySelector('[data-kpi-strip]')?.children.length).toBe(6)
})

it('ResizeObserver がない環境でも数字と単位を描画する', () => {
  vi.stubGlobal('ResizeObserver', undefined)
  render(<KpiBand><KpiCard presentation="band" title="今日の予約" value={7} unit="組" /></KpiBand>)
  expect(screen.getByText('7')).toBeTruthy()
  expect(screen.getByText('組')).toBeTruthy()
})

it('文字縮小の見積もりと札の折り返し見積もりを分け、どちらも過大・過小にしない', () => {
  const px = (chars: number) => chars * 34 * 0.62
  expect(kpiFitChars('3→4通目')).toBe(5)
  expect(kpiFitChars('01/13 11:00')).toBe(9.35)
  expect(kpiFitChars('¥123,456,789')).toBe(10.9)
  expect(kpiFitChars('1.9')).toBe(2.45)
  expect(kpiFitChars('1,041 / 5,000')).toBe(11.9)
  expect(kpiFitChars('9.8 → 9.2')).toBe(7.9)
  expect(kpiFitUnitPx('組・23人')).toBe(54)

  expect(px(kpiRowChars('2026/12/13'))).toBeGreaterThan(194.53)
  expect(px(kpiRowChars('01/13 11:00'))).toBeGreaterThan(199.55)
  expect(kpiRowChars('1.9')).toBe(2.51)
  expect(kpiRowUnitPx('組・23人')).toBe(55)

  const { container } = render(
    <KpiBand layout="link-row" maxColumns={5}>
      <KpiCard aria-label="予約" presentation="band" title="今日の予約" value={7} unit="組・23人" detail="初めて 2" />
      <KpiCard aria-label="無断率" presentation="band" title="無断キャンセル率" value={1.9} unit="%" detail="期間内" />
      <KpiCard aria-label="日付" presentation="band" title="次回予定" value={null} valueText="2026/12/13" unit="" detail="予定日" />
      <KpiCard aria-label="離脱" presentation="band" title="離脱が多い所" value={null} valueText="3→4通目" unit="" detail="離脱" />
      <KpiCard aria-label="未取得" presentation="band" title="今日の入金" value={null} unit="円" detail="未設定" />
    </KpiBand>,
  )
  const fitOf = (label: string) => screen.getByLabelText(label).querySelector<HTMLElement>('[data-kpi-fit]')?.style
  expect(fitOf('予約')?.getPropertyValue('--kpi-fit-chars')).toBe('1')
  expect(fitOf('予約')?.getPropertyValue('--kpi-fit-unit')).toBe('54px')
  expect(fitOf('予約')?.getPropertyValue('--kpi-row-chars')).toBe('1.03')
  expect(fitOf('予約')?.getPropertyValue('--kpi-row-unit')).toBe('55px')
  expect(fitOf('無断率')?.getPropertyValue('--kpi-fit-chars')).toBe('2.45')
  expect(fitOf('無断率')?.getPropertyValue('--kpi-row-chars')).toBe('2.51')
  expect(fitOf('日付')?.getPropertyValue('--kpi-fit-chars')).toBe('8.9')
  expect(fitOf('日付')?.getPropertyValue('--kpi-row-chars')).toBe('9.54')
  expect(fitOf('離脱')?.getPropertyValue('--kpi-fit-chars')).toBe('5')
  expect(fitOf('離脱')?.getPropertyValue('--kpi-row-chars')).toBe('7.22')
  expect(fitOf('未取得')?.getPropertyValue('--kpi-fit-chars')).toBe('1')
  expect(fitOf('未取得')?.getPropertyValue('--kpi-fit-unit')).toBe('0px')
  expect(fitOf('未取得')?.getPropertyValue('--kpi-row-unit')).toBe('0px')
  expect(container.querySelectorAll('[data-kpi-strip]')).toHaveLength(1)
})

it('差分や操作の枠がない帯では矩形を読まず、差分がある段だけ折り返し余白をそろえる', async () => {
  const rectCalls = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
  const plain = render(
    <KpiBand>
      <KpiCard presentation="band" title="友だち" value={10} unit="人" />
      <KpiCard presentation="band" title="有効" value={8} unit="人" />
    </KpiBand>,
  )
  expect(rectCalls).not.toHaveBeenCalled()
  plain.unmount()

  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  rectCalls.mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-kpi-fit')) {
      const hasDelta = Boolean(this.querySelector('[data-kpi-delta-slot]:not(:empty)'))
      const bottom = hasDelta ? 54 : 36
      return { top: 0, bottom, width: 160, height: bottom } as DOMRect
    }
    return { top: 0, bottom: 88, width: 200, height: 88 } as DOMRect
  })
  const withDelta = (showDelta: boolean) => (
    <KpiBand>
      <KpiCard presentation="band" title="友だち" value={10} unit="人" />
      <KpiCard presentation="band" title="有効" value={8} unit="人" delta={showDelta ? <span>+2</span> : undefined} />
    </KpiBand>
  )
  const { container, rerender } = render(withDelta(true))
  const fits = [...container.querySelectorAll<HTMLElement>('[data-kpi-fit]')]
  expect(fits[0]?.style.getPropertyValue('--kpi-wrap-gap')).toBe('18px')
  expect(fits[1]?.style.getPropertyValue('--kpi-wrap-gap')).toBe('')
  rerender(withDelta(false))
  await waitFor(() => expect(fits[0]?.style.getPropertyValue('--kpi-wrap-gap')).toBe(''))
})

it('cell 表示のマスを並べた帯でも差分の札が折り返した段だけ隣の余白をそろえる', async () => {
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-kpi-fit')) {
      const hasDelta = Boolean(this.querySelector('[data-kpi-delta-slot]:not(:empty)'))
      const bottom = hasDelta ? 62 : 36
      return { top: 0, bottom, width: 220, height: bottom } as DOMRect
    }
    return { top: 0, bottom: 96, width: 280, height: 96 } as DOMRect
  })
  const { container } = render(
    <KpiBand>
      <KpiCard presentation="cell" title="契約中の月額合計" value={null} unit="" valueText="¥99,400" detail="契約中 3" />
      <KpiCard presentation="cell" title="今月の売上" value={null} unit="" valueText="¥39,600" delta={<span>+9,800 円 前月比</span>} detail="決済失敗 1 社" />
      <KpiCard presentation="cell" title="トライアル中" value={1} unit="社" detail="期限 3日以内 1" />
    </KpiBand>,
  )
  const fits = [...container.querySelectorAll<HTMLElement>('[data-kpi-fit]')]
  expect(fits[0]?.style.getPropertyValue('--kpi-wrap-gap')).toBe('26px')
  expect(fits[1]?.style.getPropertyValue('--kpi-wrap-gap')).toBe('')
  expect(fits[2]?.style.getPropertyValue('--kpi-wrap-gap')).toBe('26px')
})
