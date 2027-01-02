// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import ReasonList from './reason-list'

afterEach(cleanup)

it('見出しの名前が付いた一覧に、相手と理由の全文を省略せずに並べる', () => {
  const text = '理由の文'.repeat(40)
  render(<ReasonList title="外す理由" items={[{ id: 'a', subject: '銀座店 ほか 1店', subjectFull: '銀座店・新宿店', text }]} />)
  const row = within(screen.getByRole('list', { name: '外す理由' })).getByRole('listitem')
  expect(within(row).getByText(text)).toBeTruthy()
  expect(within(row).getByText('銀座店 ほか 1店')).toBeTruthy()
})

it('理由が無ければ見出しも出さない', () => {
  const { container } = render(<ReasonList title="外す理由" items={[]} />)
  expect(container.innerHTML).toBe('')
})
