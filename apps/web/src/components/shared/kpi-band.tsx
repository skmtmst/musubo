'use client'

import { Children, Fragment, isValidElement, useLayoutEffect, useRef, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react'
import { ArrowRight } from 'lucide-react'
import { formatNumber } from '@/lib/format'
import kpiStyles from './kpi-card.module.css'

/** 4つ並びのときの並べ方（管理画面 の見た目）。 */
export const gridFourUpClassName = 'grid grid-cols-2 gap-3 xl:grid-cols-4'

/**
 * 数の帯の包み（Pp3nS・全画面共通）。
 *
 * KpiCard を子に並べるだけで、v8 では1本の帯になる（隙間0・
 * 黒7%の右線・帯の上下線だけ）。1枚ずつ KpiCard を置いて
 * いる所は、並べる div をこの部品へ置き換えるだけで帯になる
 * （並べ方 gridClassName はそのまま渡すので 互換経路は不変）。
 */
export default function KpiBand({
  children,
  gridClassName = gridFourUpClassName,
  className,
  presentation = 'band',
  border,
  edgeInset,
  density,
  layout,
  maxColumns,
  frame,
  appearance,
  connections,
  ...rest
}: {
  children: ReactNode
  /** 従来の並べ方（`grid grid-cols-2 gap-3 xl:grid-cols-4` など）。管理画面 の見た目を保つ。 */
  gridClassName?: string
  presentation?: 'band'
  className?: string
  /** 隣に線やカードが無い所では、帯をカードの枠つきで置く。 */
  frame?: 'card'
  /**
   * 数のカードの形（案A）。マスを線で区切らず、1マスずつ白いカードにして間を空ける。
   * 題の左に灰の小箱の印、右上に状態の小さな札、0 は薄い灰の数字、流れの数は右下に細いグラフ。
   */
  appearance?: 'cards'
  /** 隣り合う指標の流れ。layoutより優先して横並びにする。割合が不明でも矢印は残す。順序は子のマスと同じ。 */
  connections?: readonly { label: string; value?: string }[]
  /** 型が区切りを持つ帯はinset-top、マスの間だけ区切る帯はdividers。 */
  border?: 'inset-top' | 'dividers'
  /** 親の本文が左右の余白を持つ場合、帯の両端では重ねない。 */
  edgeInset?: 'parent'
  /** 段や引き出しの中で使う小さい帯。 */
  layout?: 'booking' | 'link-row' | 'flow-summary'
  /** Keep every selected metric, wrapping into existing bands after this many columns. */
  maxColumns?: number
  density?: 'compact'
} & Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'className'>) {
  const stripRef = useRef<HTMLDivElement>(null)
  const hasConnections = Boolean(connections)
  const wraps = maxColumns !== undefined && Number.isInteger(maxColumns) && maxColumns > 0 && Children.toArray(children).length > maxColumns
  useLayoutEffect(() => {
    const strip = stripRef.current
    if (!strip || appearance === 'cards' || hasConnections) return
    const observed = new Set<HTMLElement>()
    const measuredSizes = new WeakMap<Element, string>()
    let hasAppliedGap = false
    let frame = 0
    let resize: ResizeObserver | null = null
    const sizeKey = (width: number, height: number) => `${Math.round(width)}x${Math.round(height)}`
    // 余白は数の行の寸法に含まれない。自然な行の高さを測り、折り返した分だけ
    // 同じ段の隣へ足す。補足の行数・メーター・カードの最低高さは変えない。
    const alignRows = () => {
      const cards = Array.from(strip.querySelectorAll<HTMLElement>(
        '[data-design-version][data-kpi-presentation="band"], [data-design-version][data-kpi-presentation="cell"]',
      )).filter(card => card.closest('[data-kpi-strip]') === strip)
      const rows = cards.flatMap(card => {
        const row = card.querySelector<HTMLElement>(':scope > [data-kpi-fit]')
        return row ? [{ card, row, trailing: Boolean(row.querySelector('[data-kpi-delta-slot]:not(:empty), [data-kpi-action-slot]')) }] : []
      })
      const current = new Set(rows.map(({ row }) => row))
      for (const row of observed) if (!current.has(row)) {
        resize?.unobserve(row)
        row.style.removeProperty('--kpi-wrap-gap')
        observed.delete(row)
      }
      for (const row of current) if (!observed.has(row)) {
        resize?.observe(row)
        observed.add(row)
      }
      if (!rows.some(item => item.trailing)) {
        if (hasAppliedGap) {
          for (const { row } of rows) {
            if (row.style.getPropertyValue('--kpi-wrap-gap')) row.style.removeProperty('--kpi-wrap-gap')
          }
          hasAppliedGap = false
        }
        return
      }
      const stripBox = strip.getBoundingClientRect()
      measuredSizes.set(strip, sizeKey(stripBox.width, stripBox.height))
      const groups: { top: number; rows: { row: HTMLElement; end: number; trailing: boolean }[] }[] = []
      for (const { card, row, trailing } of rows) {
        if (card.closest('[hidden]')) continue
        const box = card.getBoundingClientRect(), value = row.getBoundingClientRect()
        measuredSizes.set(row, sizeKey(value.width, value.height))
        if (!card.getClientRects().length || !value.width || !value.height) continue
        let group = groups.find(group => Math.abs(group.top - box.top) <= 1)
        if (!group) { group = { top: box.top, rows: [] }; groups.push(group) }
        group.rows.push({ row, end: value.bottom - box.top, trailing })
      }
      const gaps = new Map<HTMLElement, number>()
      for (const group of groups) {
        if (!group.rows.some(row => row.trailing)) continue
        const end = Math.max(...group.rows.map(row => row.end))
        for (const item of group.rows) gaps.set(item.row, Math.round(Math.max(0, end - item.end) * 100) / 100)
      }
      let nextHasGap = false
      for (const { row } of rows) {
        const gap = gaps.get(row) ?? 0
        if (gap < 0.5) {
          if (row.style.getPropertyValue('--kpi-wrap-gap')) row.style.removeProperty('--kpi-wrap-gap')
        } else {
          nextHasGap = true
          if (row.style.getPropertyValue('--kpi-wrap-gap') !== `${gap}px`) row.style.setProperty('--kpi-wrap-gap', `${gap}px`)
        }
      }
      hasAppliedGap = nextHasGap
    }
    // 観測中に書くと帯自身の高さも変わるため、通知からの更新は次の描画へまとめる。
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(() => { frame = 0; alignRows() })
    }
    resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
      if (!hasAppliedGap && !strip.querySelector('[data-kpi-delta-slot]:not(:empty), [data-kpi-action-slot]')) return
      if (!entries?.length || entries.some((entry) => {
        const box = entry.borderBoxSize?.[0]
        const previous = measuredSizes.get(entry.target)
        return !box || !previous || sizeKey(box.inlineSize, box.blockSize) !== previous
      })) schedule()
    })
    const mutations = new MutationObserver(schedule)
    resize?.observe(strip)
    mutations.observe(strip, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] })
    window.addEventListener('resize', schedule)
    alignRows()
    return () => {
      resize?.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', schedule)
      window.cancelAnimationFrame(frame)
      for (const row of observed) row.style.removeProperty('--kpi-wrap-gap')
    }
  }, [appearance, hasConnections, wraps])
  // 流れの子はKpiCardを直接置く。最も長い数に合わせ全マスを同じ大きさで縮め、単独の帯は従来どおり。
  const flowFit = connections ? Children.toArray(children).reduce((fit, child) => {
    if (!isValidElement<{ value?: number | null; valueText?: string; unit?: string; signed?: boolean }>(child)) return fit
    const text = child.props.valueText ?? formatNumber(child.props.value)
    const sign = child.props.signed && (child.props.value ?? 0) > 0 ? 1 : 0
    return { chars: Math.max(fit.chars, text.length + sign), unit: Math.max(fit.unit, (child.props.unit?.length ?? 0) * 12 + 2) }
  }, { chars: 1, unit: 0 }) : undefined
  if (maxColumns !== undefined && Number.isInteger(maxColumns) && maxColumns > 0) {
    const items = Children.toArray(children)
    if (items.length > maxColumns) {
      const rows: ReactNode[][] = []
      for (let start = 0; start < items.length; start += maxColumns) rows.push(items.slice(start, start + maxColumns))
      return <div data-shared-part="kpi-band-rows" {...rest} style={{ ...rest.style, '--kpi-band-row-columns': maxColumns } as CSSProperties}>
        {rows.map((row, index) => <KpiBand key={index} gridClassName={gridClassName} className={className} presentation={presentation} border={border} edgeInset={edgeInset} density={density} layout={layout} appearance={appearance} connections={connections?.slice(index * maxColumns, index * maxColumns + row.length - 1)}>{row}</KpiBand>)}
      </div>
    }
  }
  return (
    <div
      ref={stripRef}
      className={`${kpiStyles.strip} ${gridClassName}${className ? ` ${className}` : ''}`}
      data-kpi-layout={connections ? 'flow' : layout}
      data-kpi-flow-rates={connections?.some(connection => (connection.value?.length ?? 0) > 5) ? 'below' : undefined}
      data-kpi-border={border}
      data-kpi-frame={frame}
      data-kpi-appearance={appearance}
      data-kpi-edge-inset={edgeInset}
      data-kpi-density={density}
      data-shared-part="kpi-band"
      data-kpi-strip
      data-kpi-presentation={presentation}
      {...rest}
      style={flowFit ? { ...rest.style, '--kpi-flow-fit-chars': flowFit.chars, '--kpi-flow-fit-unit': `${flowFit.unit}px` } as CSSProperties : rest.style}
    >
      {connections ? Children.toArray(children).map((child, index) => <Fragment key={index}>
        {child}
        {connections[index] ? <span className={kpiStyles.connection} data-kpi-connection role="img" aria-label={`${connections[index].label}${connections[index].value ? `：${connections[index].value}` : ''}`}>
          <ArrowRight size={16} aria-hidden="true" />
          {connections[index].value ? <span>{connections[index].value}</span> : null}
        </span> : null}
      </Fragment>) : children}
    </div>
  )
}
