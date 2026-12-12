// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import KpiBand from './kpi-band'
import KpiCard from './kpi-card'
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
