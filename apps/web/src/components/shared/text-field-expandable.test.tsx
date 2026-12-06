// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { TextArea } from './text-field'

afterEach(cleanup)

test('expandable の複数行入力は入力済みでも普段1行の印を保ち、1行目＋…の省略と title の全文を持つ', () => {
  const { container } = render(<TextArea aria-label="社内メモ" size="expandable" rows={1} placeholder="友だちには表示されません" />)
  const area = screen.getByLabelText('社内メモ') as HTMLTextAreaElement
  expect(area.hasAttribute('data-expandable')).toBe(true)
  expect(area.hasAttribute('data-filled')).toBe(false)
  expect(area.title).toBe('')
  expect(container.querySelector('[data-expandable-preview]')).toBeNull()

  fireEvent.change(area, { target: { value: '1行目のメモ\n2行目のメモ' } })
  expect(area.hasAttribute('data-filled')).toBe(false)
  expect(area.title).toBe('1行目のメモ\n2行目のメモ')
  expect(container.querySelector('[data-expandable-preview]')?.textContent).toBe('1行目のメモ…')

  fireEvent.change(area, { target: { value: '1行だけのメモ' } })
  expect(area.title).toBe('1行だけのメモ')
  expect(container.querySelector('[data-expandable-preview]')?.textContent).toBe('1行だけのメモ')

  fireEvent.change(area, { target: { value: '' } })
  expect(area.title).toBe('')
  expect(container.querySelector('[data-expandable-preview]')).toBeNull()
})
