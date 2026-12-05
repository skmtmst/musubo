// @vitest-environment happy-dom
import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import TablePenEditor, { type Draft } from './restaurant-table-pen-editor'

afterEach(cleanup)
it('丸を選ぶと全周・片側・向かい合わせと方向を切り替えられる', () => {
  const initial: Draft = { code: '1', label: '1', seatType: 'table', seatDetailType: 'table', minCapacity: '1', maxCapacity: '4', floorX: '', floorY: '', joinGroup: '', floorId: 'f', shape: 'rectangle', orientation: 'horizontal', smokingPolicy: 'non_smoking', partition: 'open', shoesAllowed: true, isActive: true, visibleOnMap: true, chairArrangement: 'both', chairSide: 'left' }
  function Example() { const [draft, setDraft] = useState(initial); return <TablePenEditor draft={draft} onChange={setDraft} floors={[]} errors={{}} onCapacity={() => {}} count={1} onCount={() => {}} /> }
  const { container } = render(<Example />)
  fireEvent.click(screen.getByRole('button', { name: '丸' }))
  const group = screen.getByRole('group', { name: '椅子の配置' })
  expect(within(group).getByRole('button', { name: 'まわりに均等' }).getAttribute('aria-pressed')).toBe('true')
  const chairs = () => [...container.querySelectorAll<HTMLElement>('[data-round]')]
  expect(chairs()).toHaveLength(4)
  expect(new Set(chairs().map(chair => chair.style.getPropertyValue('--chair-angle'))).size).toBe(4)
  fireEvent.click(within(group).getByRole('button', { name: '片側' }))
  fireEvent.click(within(screen.getByRole('group', { name: '椅子を置く側' })).getByRole('button', { name: '右' }))
  expect(chairs().every(chair => chair.style.getPropertyValue('--chair-x') !== '')).toBe(true)
  expect(chairs().map(chair => chair.style.getPropertyValue('--chair-angle'))).toEqual(['45deg', '75deg', '105deg', '135deg'])
  fireEvent.click(within(group).getByRole('button', { name: '向かい合わせ' }))
  expect(chairs().map(chair => chair.style.getPropertyValue('--chair-angle'))).toEqual(['45deg', '135deg', '225deg', '315deg'])
})

it('四角の卓でも両側・片側・四方と椅子を置く側を切り替えられ、掘りごたつや座敷でも同様に使える', () => {
  const initial: Draft = { code: '1', label: '1', seatType: 'table', seatDetailType: 'table', minCapacity: '1', maxCapacity: '4', floorX: '', floorY: '', joinGroup: '', floorId: 'f', shape: 'rectangle', orientation: 'horizontal', smokingPolicy: 'non_smoking', partition: 'open', shoesAllowed: true, isActive: true, visibleOnMap: true, chairArrangement: 'both', chairSide: null }
  function Example() { const [draft, setDraft] = useState(initial); return <TablePenEditor draft={draft} onChange={setDraft} floors={[]} errors={{}} onCapacity={() => {}} count={1} onCount={() => {}} /> }
  const { container } = render(<Example />)
  const chairs = () => [...container.querySelectorAll<HTMLElement>('[data-side]')]
  const arrangement = screen.getByRole('group', { name: '椅子の配置' })
  const side = () => screen.getByRole('group', { name: '椅子を置く側' })
  expect(container.textContent).toContain('椅子4席を自動配置')
  expect(within(arrangement).getByRole('button', { name: '両側' }).getAttribute('aria-pressed')).toBe('true')
  expect(within(side()).getAllByRole('button').map(b => b.textContent)).toEqual(['上下', '左右'])
  expect(within(side()).getByRole('button', { name: '上下' }).getAttribute('aria-pressed')).toBe('true')
  expect(chairs().map(chair => chair.getAttribute('data-side'))).toEqual(['top', 'top', 'bottom', 'bottom'])

  fireEvent.click(within(side()).getByRole('button', { name: '左右' }))
  expect(chairs().map(chair => chair.getAttribute('data-side'))).toEqual(['left', 'left', 'right', 'right'])
  expect(container.textContent).toContain('椅子4席を両側（左右）に配置')
  expect(container.textContent).not.toContain('自動配置')

  fireEvent.click(within(arrangement).getByRole('button', { name: '片側' }))
  expect(within(side()).getAllByRole('button').map(b => b.textContent)).toEqual(['上', '右', '下', '左'])
  fireEvent.click(within(side()).getByRole('button', { name: '右' }))
  expect(chairs().map(chair => chair.getAttribute('data-side'))).toEqual(['right', 'right', 'right', 'right'])
  expect(container.textContent).toContain('椅子4席を片側（右）に配置')

  fireEvent.click(within(arrangement).getByRole('button', { name: '四方' }))
  expect(screen.queryByRole('group', { name: '椅子を置く側' })).toBeNull()
  expect(chairs().map(chair => chair.getAttribute('data-side'))).toEqual(['top', 'right', 'bottom', 'left'])
  expect(container.textContent).toContain('椅子4席を四方に配置')

  fireEvent.click(screen.getByRole('button', { name: '掘りごたつ' }))
  expect(screen.getByRole('group', { name: '椅子の配置' })).toBeTruthy()
  fireEvent.click(within(arrangement).getByRole('button', { name: '片側' }))
  expect(side()).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '座敷' }))
  expect(screen.getByRole('group', { name: '椅子の配置' })).toBeTruthy()
  expect(side()).toBeTruthy()
})
