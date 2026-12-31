// @vitest-environment happy-dom
/*
 * 日付の選択（★管理画面 `Fw065`）。値は YYYY-MM-DD のまま、表示は日本語。
 */
import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DateField, { formatLabel, parseDate } from './date-field'

// 今年の日付は年を省いて出す。期待値と同じ2026年に時計を置く。
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T03:00:00Z') }) })
afterEach(() => { vi.useRealTimers() })

afterEach(() => cleanup())

function Harness({ initial = '2026-09-23', min, displayFormat }: { initial?: string; min?: string; displayFormat?: 'full' | 'short' }) {
  const [value, setValue] = useState(initial)
  return (
    <>
      <DateField value={value} onChange={setValue} min={min} displayFormat={displayFormat} aria-label="配信日" />
      <output data-testid="value">{value}</output>
    </>
  )
}

describe('日付の選択（★管理画面）', () => {
  it('短い表示でも年を含む全文と日付の選択を保持する', () => {
    render(<Harness displayFormat="short" />)
    const trigger = screen.getByRole('button', { name: '配信日' })
    expect(trigger.textContent).toContain('9/23（水）')
    expect(trigger.title).toBe('2026年9月23日（水）')
    fireEvent.click(trigger)
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'ArrowRight' })
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: '確定' }))
    expect(screen.getByTestId('value').textContent).toBe('2026-09-24')
    expect(trigger.textContent).toContain('9/24（木）')
    expect(trigger.title).toBe('2026年9月24日（木）')
  })

  it('表示は「2026年9月23日（水）」、値は YYYY-MM-DD', () => {
    render(<Harness />)
    expect(screen.getByRole('button', { name: '配信日' }).textContent).toContain('2026年9月23日（水）')
    expect(formatLabel(parseDate('2026-09-23')!)).toBe('2026年9月23日（水）')
    expect(parseDate('2026-09-23T10:00')!.getDate()).toBe(23)
    expect(parseDate('')).toBeNull()
  })

  it('開くと6週（42日）の暦で、選んだ日に焦点がある', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: '配信日' }))
    expect(screen.getByRole('dialog', { name: '日付を選ぶ' })).toBeTruthy()
    expect(screen.getAllByRole('gridcell')).toHaveLength(42)
    expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^2026年9月23日（水）/)
  })

  it('矢印と Enter で選び、確定すると値が替わって閉じる', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: '配信日' }))
    const grid = screen.getByRole('grid')
    fireEvent.keyDown(grid, { key: 'ArrowRight' })
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'ArrowDown' })
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: '確定' }))
    expect(screen.getByTestId('value').textContent).toBe('2026-10-01')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('PageDown で次の月へ送る（月末は月の長さに合わせる）', () => {
    render(<Harness initial="2026-01-31" />)
    fireEvent.click(screen.getByRole('button', { name: '配信日' }))
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'PageDown' })
    expect(screen.getByRole('grid').getAttribute('aria-label')).toBe('2026年2月')
    expect(screen.getByRole('grid').getAttribute('data-slide')).toBe('next')
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: '確定' }))
    expect(screen.getByTestId('value').textContent).toBe('2026-02-28')
  })

  it('最小日より前は選べない', () => {
    render(<Harness min="2026-09-10" />)
    fireEvent.click(screen.getByRole('button', { name: '配信日' }))
    fireEvent.click(screen.getByRole('button', { name: '2026年9月9日（水）' }))
    expect(screen.getByTestId('value').textContent).toBe('2026-09-23')
    expect(screen.getByRole('button', { name: '2026年9月9日（水）' }).getAttribute('aria-disabled')).toBe('true')
  })

  it('Esc で閉じ、焦点は欄へ戻る。× で空にできる', () => {
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: '配信日' })
    fireEvent.click(trigger)
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(screen.getByRole('button', { name: '日付を消す' }))
    expect(screen.getByTestId('value').textContent).toBe('')
    expect(trigger.textContent).toContain('日付を選ぶ')
  })
})

it('日を押したらすぐ値が入り、確定を押さずに外を押して閉じても選んだ日を保つ', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-28T03:00:00Z'))
  try {
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: '配信日' })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('button', { name: '2026年9月24日（木）' }))
    expect(screen.getByTestId('value').textContent).toBe('2026-09-24')
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByTestId('value').textContent).toBe('2026-09-24')
    fireEvent.click(trigger)
    expect(screen.getByRole('button', { name: '2026年9月24日（木）' }).getAttribute('data-selected')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '今日' }))
    expect(screen.getByTestId('value').textContent).toBe('2026-09-28')
  } finally {
    vi.useRealTimers()
  }
})

it('日を押した後にEscやキャンセルで閉じると開く前の日付に戻し、確定では二重通知せず閉じる', () => {
  const seen: string[] = []
  function Tracked() {
    const [value, setValue] = useState('2026-09-23')
    return <DateField value={value} onChange={(next) => { seen.push(next); setValue(next) }} aria-label="配信日" />
  }
  render(<Tracked />)
  const trigger = screen.getByRole('button', { name: '配信日' })
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('button', { name: '2026年9月24日（木）' }))
  expect(seen).toEqual(['2026-09-24'])
  fireEvent.keyDown(screen.getByRole('grid'), { key: 'Escape' })
  expect(seen).toEqual(['2026-09-24', '2026-09-23'])
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('button', { name: '2026年9月25日（金）' }))
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  expect(seen).toEqual(['2026-09-24', '2026-09-23', '2026-09-25', '2026-09-23'])
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('button', { name: '2026年9月25日（金）' }))
  fireEvent.click(screen.getByRole('button', { name: '確定' }))
  expect(seen).toEqual(['2026-09-24', '2026-09-23', '2026-09-25', '2026-09-23', '2026-09-25'])
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('編集中に外から値が変われば古い選択を確定も巻き戻しもできない', () => {
  const onChange = vi.fn()
  const view = render(<DateField value="2026-09-23" onChange={onChange} aria-label="配信日" />)
  fireEvent.click(screen.getByRole('button', { name: '配信日' }))
  fireEvent.click(screen.getByRole('button', { name: '2026年9月24日（木）' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith('2026-09-24')
  onChange.mockClear()
  view.rerender(<DateField value="2026-09-25" onChange={onChange} aria-label="配信日" />)
  expect((screen.getByRole('button', { name: '確定' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByRole('status').textContent).toContain('ほかで日付が変わりました。開き直してください')
  fireEvent.click(screen.getByRole('button', { name: '確定' }))
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  expect(onChange).not.toHaveBeenCalled()
})

it('暦の確定は主ボタン、キャンセルは副ボタン、今日と消すは文字操作', () => {
  render(<Harness />)
  fireEvent.click(screen.getByRole('button', { name: '配信日' }))
  expect(screen.getByRole('button', { name: '確定' }).getAttribute('data-variant')).toBe('primary')
  expect(screen.getByRole('button', { name: 'キャンセル' }).getAttribute('data-variant')).toBe('secondary')
  expect(screen.getByRole('button', { name: '今日' }).getAttribute('data-variant')).toBe('text')
  expect(screen.getByRole('button', { name: '消す' }).getAttribute('data-variant')).toBe('text')
})

describe('生年月日の欄', () => {
  function Birthday({ initial = '' }: { initial?: string }) {
    const [value, setValue] = useState(initial)
    return <><DateField birthday clearable value={value} onChange={setValue} displayFormat="date" aria-label="生年月日" /><output data-testid="birthday">{value}</output></>
  }
  const open = (initial?: string) => { render(<Birthday initial={initial} />); fireEvent.click(screen.getByRole('button', { name: '生年月日' })) }
  const confirm = () => screen.getByRole('button', { name: '確定' }) as HTMLButtonElement

  it('空なら1990年1月から開き、年→月→日の順に選べる。年・月だけでは確定できない', () => {
    open()
    expect(screen.queryByRole('button', { name: '今日' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '1990年。年を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: '1988年' }))
    fireEvent.click(screen.getByRole('button', { name: '4月' }))
    expect(screen.getByText('日を選んでください')).toBeTruthy()
    expect(confirm().disabled).toBe(true)
    fireEvent.click([...screen.getByRole('grid').querySelectorAll('button')].find((day) => day.textContent === '12')!)
    expect(screen.queryByText('日を選んでください')).toBeNull()
    fireEvent.click(confirm())
    expect(screen.getByTestId('birthday').textContent).toBe('1988-04-12')
    expect(screen.getByRole('button', { name: '生年月日' }).textContent).toContain('1988年4月12日')
  })

  it('入っている人はその年月から開き、今日より後の月は選べない', () => {
    open('1975-08-03')
    fireEvent.click(screen.getByRole('button', { name: '1975年。年を選ぶ' }))
    const now = new Date()
    expect(screen.queryByRole('button', { name: `${now.getFullYear() + 1}年` })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: `${now.getFullYear()}年` }))
    for (let month = 1; month <= 12; month++) expect((screen.getByRole('button', { name: `${month}月` }) as HTMLButtonElement).disabled).toBe(month > now.getMonth() + 1)
  })
})
