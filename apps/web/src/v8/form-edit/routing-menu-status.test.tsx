// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import RoutingSection from './routing-section'

afterEach(cleanup)

function show(refs: Record<string, unknown>) {
  render(<RoutingSection blocks={[{ id: 'book', kind: 'input', type: 'booking' }] as never} refs={refs as never} routing={{ enabled: true, rules: [], fallback: { menuId: 'm-1' } }} onChange={() => {}} />)
}
const menuField = () => {
  const found = [...document.querySelectorAll<HTMLElement>('[data-entity-picker-field]')].find((el) => el.querySelector('[aria-label$="の出すメニュー"]') || el.querySelector('button')?.getAttribute('aria-label')?.includes('の出すメニュー'))
  if (!found) throw new Error('出すメニューの欄が見つかりません')
  return found
}
const invalid = (el: HTMLElement) => el.querySelector('[aria-invalid="true"]') !== null

describe('予約の行き先のメニュー欄は、候補の読み込みの状態を分けて出す', () => {
  it('候補を読み込み中は、赤くせず読み込み中と出す', () => {
    show({})
    expect(menuField().textContent).toContain('読み込み中')
    expect(invalid(menuField())).toBe(false)
  })
  it('行き先の候補を読み込めず、ほかに読めた候補も無い時はそう出し、赤くしない', () => {
    show({ bookingGroupsError: true })
    expect(menuField().textContent).toContain('予約メニューを読み込めませんでした')
    expect(invalid(menuField())).toBe(false)
  })
  it('行き先の候補を読み込めなくても、読めた予約メニューがあれば開いて選べる', async () => {
    show({ bookingGroupsError: true, bookingMenus: [{ id: 'm-other', name: '別の相談', durationMinutes: 30 }] })
    fireEvent.click(menuField().querySelector('button')!)
    const dialog = await screen.findByRole('dialog', { hidden: true })
    expect(dialog.textContent).toContain('別の相談')
    expect(dialog.textContent).not.toContain('読み込めませんでした')
  })
  it('行き先の候補を読み込めなくても、読めた予約メニューに無い時は選び直しを求める', () => {
    show({ bookingGroupsError: true, bookingMenus: [{ id: 'm-other', name: '別の相談', durationMinutes: 30 }] })
    expect(menuField().textContent).toContain('予約メニューは今は選べません')
    expect(invalid(menuField())).toBe(true)
  })
  it('読み込んだ候補に無い時は、選び直しを求める', () => {
    show({ routingMenus: [{ id: 'm-other', name: '別の相談', durationMinutes: 30 }], routingMenuStaff: { 'm-other': [] } })
    expect(menuField().textContent).toContain('予約メニューは今は選べません')
    expect(invalid(menuField())).toBe(true)
  })
  it('読み込んだ候補にあれば名前を出す', () => {
    show({ routingMenus: [{ id: 'm-1', name: '無料相談', durationMinutes: 30 }], routingMenuStaff: { 'm-1': [{ id: 's', name: '担当' }] } })
    expect(menuField().textContent).toContain('無料相談')
  })
})
