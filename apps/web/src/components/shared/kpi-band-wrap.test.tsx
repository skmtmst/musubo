// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import KpiBand from './kpi-band'
import KpiCard from './kpi-card'
import { kpiFitChars, kpiFitUnitPx } from './kpi-number-text'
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

it('小数点・桁区切り・日時・複合単位の横幅見積もりを過大にも過小にもしない', () => {
  const px = (chars: number) => chars * 34 * 0.62
  expect(kpiFitChars('12')).toBe(2.06)
  expect(kpiFitChars('1.9')).toBe(2.51)
  expect(kpiFitChars('96,800')).toBe(5.6)
  expect(px(kpiFitChars('2026/12/13'))).toBeGreaterThan(194.53)
  expect(px(kpiFitChars('01/13 11:00'))).toBeGreaterThan(199.55)
  expect(kpiFitChars('')).toBe(1)
  expect(kpiFitUnitPx('件')).toBe(15)
  expect(kpiFitUnitPx('%')).toBe(15)
  expect(kpiFitUnitPx('組・23人')).toBe(55)

  const { container } = render(
    <KpiBand layout="link-row" maxColumns={5}>
      <KpiCard aria-label="予約" presentation="band" title="今日の予約" value={7} unit="組・23人" detail="初めて 2" />
      <KpiCard aria-label="無断率" presentation="band" title="無断キャンセル率" value={1.9} unit="%" detail="期間内" />
      <KpiCard aria-label="日付" presentation="band" title="次回予定" value={null} valueText="2026/12/13" unit="" detail="予定日" />
      <KpiCard aria-label="未取得" presentation="band" title="今日の入金" value={null} unit="円" detail="未設定" />
    </KpiBand>,
  )
  const fitOf = (label: string) => screen.getByLabelText(label).querySelector<HTMLElement>('[data-kpi-fit]')?.style
  expect(fitOf('予約')?.getPropertyValue('--kpi-fit-chars')).toBe('1.03')
  expect(fitOf('予約')?.getPropertyValue('--kpi-fit-unit')).toBe('55px')
  expect(fitOf('無断率')?.getPropertyValue('--kpi-fit-chars')).toBe('2.51')
  expect(fitOf('無断率')?.getPropertyValue('--kpi-fit-unit')).toBe('15px')
  expect(fitOf('日付')?.getPropertyValue('--kpi-fit-chars')).toBe('9.54')
  expect(fitOf('日付')?.getPropertyValue('--kpi-fit-unit')).toBe('0px')
  expect(fitOf('未取得')?.getPropertyValue('--kpi-fit-chars')).toBe('1.72')
  expect(fitOf('未取得')?.getPropertyValue('--kpi-fit-unit')).toBe('0px')
  expect(container.querySelectorAll('[data-kpi-strip]')).toHaveLength(1)
})
