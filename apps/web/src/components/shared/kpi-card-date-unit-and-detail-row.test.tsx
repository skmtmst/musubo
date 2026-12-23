// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import KpiCard from './kpi-card'

/**
 * 数の帯の2つの決まり。
 * - 日付の値（「1月16日」）の月・日は単位と同じ小ささの要素で描く。文字の並びは変えない。時間・件数は分けない。
 * - 説明の行があるかは、読み込み前から渡した説明で決める（読み込み中に数字入りの説明を隠しても、行の有無は変えない）。
 */
describe('数の帯：日付の単位と説明の行', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
  afterEach(() => { act(() => root.unmount()); host.remove() })
  const number = () => host.querySelector('[data-kpi-number]')

  it('「1月16日」の月・日だけを単位の要素にし、読み上げる文字は「1月16日」のまま', () => {
    act(() => root.render(<KpiCard presentation="band" title="初回請求日" value={null} valueText="1月16日" unit="" detail="" />))
    expect(number()?.textContent).toBe('1月16日')
    expect([...host.querySelectorAll('[data-kpi-inline-unit]')].map((n) => n.textContent)).toEqual(['月', '日'])
  })

  it('時間・件数の値は分けない（「2時間」はひと続きの文字）', () => {
    act(() => root.render(<KpiCard presentation="band" title="最長停止" value={null} valueText="2時間" unit="" detail="" />))
    expect(number()?.textContent).toBe('2時間')
    expect(host.querySelector('[data-kpi-inline-unit]')).toBeNull()
  })

  it('読み込み中に数字入りの説明を隠しても、説明の行があることは変えない（高さが動かない）', () => {
    act(() => root.render(<KpiCard presentation="band" title="今日の予約" value={3} unit="件" detail="12名" loading />))
    const row = () => host.querySelector('[data-kpi-detail]')
    expect(row()?.textContent).toBe('')
    expect(row()?.hasAttribute('data-kpi-detail-present')).toBe(true)
    act(() => root.render(<KpiCard presentation="band" title="今日の予約" value={3} unit="件" detail="12名" />))
    expect(row()?.textContent).toBe('12名')
    expect(row()?.hasAttribute('data-kpi-detail-present')).toBe(true)
  })

  it('説明を渡さないカードは、読み込み中も後も説明の行がない', () => {
    act(() => root.render(<KpiCard presentation="band" title="統合ユーザー" value={1} unit="人" detail="" loading />))
    expect(host.querySelector('[data-kpi-detail-present]')).toBeNull()
    act(() => root.render(<KpiCard presentation="band" title="統合ユーザー" value={1} unit="人" detail="" />))
    expect(host.querySelector('[data-kpi-detail-present]')).toBeNull()
  })
})
