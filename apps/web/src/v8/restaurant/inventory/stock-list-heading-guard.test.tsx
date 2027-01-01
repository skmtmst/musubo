// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import StockListHeading from './stock-list-heading'

vi.mock('@/components/shared/date-field', () => ({
  default: ({
    disabled,
    onChange,
  }: {
    disabled?: boolean
    onChange: (value: string) => void
  }) => (
    <button
      type="button"
      data-disabled-prop={String(Boolean(disabled))}
      onClick={() => onChange('2026-11-04')}
    >
      change-stock-date
    </button>
  ),
}))

afterEach(() => {
  cleanup()
})

describe('StockListHeading の処理中日付変更ガード', () => {
  it('処理中は日付変更コールバックを止める', () => {
    const onChange = vi.fn()

    render(<StockListHeading date="2026-11-03" busy onChange={onChange} />)

    const button = screen.getByRole('button', { name: 'change-stock-date' })
    expect(button.getAttribute('data-disabled-prop')).toBe('true')
    fireEvent.click(button)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('待機中は選んだ日付をそのまま通知する', () => {
    const onChange = vi.fn()

    render(<StockListHeading date="2026-11-03" busy={false} onChange={onChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'change-stock-date' }))
    expect(onChange).toHaveBeenCalledWith('2026-11-04')
  })
})

describe('StockListHeading の並び', () => {
  it('見出しと説明→案内→日付（左）とその日の操作（右）の順に置く', () => {
    render(<StockListHeading date="2026-11-03" busy={false} onChange={vi.fn()}
      notes={<p>先に読む案内</p>} action={<button type="button">この日の配分を変更</button>} />)

    const date = screen.getByRole('button', { name: 'change-stock-date' })
    const action = screen.getByRole('button', { name: 'この日の配分を変更' })
    const row = action.parentElement!
    expect(row.firstElementChild!.contains(date)).toBe(true)
    expect(row.lastElementChild).toBe(action)
    expect(row.contains(screen.getByText(/^時間帯ごとの在庫/))).toBe(false)
    const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(screen.getByText(/^時間帯ごとの在庫/), screen.getByText('先に読む案内'))).toBe(true)
    expect(follows(screen.getByText('先に読む案内'), date)).toBe(true)
  })
})
