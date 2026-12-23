// @vitest-environment happy-dom
/*
 * 絞り込みの浮き窓の中の選ぶ欄から窓を開いても、浮き窓は閉じず、選んだ値が欄に入る。
 * 中の窓の Escape・中の窓を押すことでは浮き窓を閉じない。中の窓を閉じると焦点は押した欄へ戻る。
 * 浮き窓と関係なく開いた窓では、浮き窓は閉じる。
 */
import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FilterPopover } from './filter-popover'
import EntitySelect from './entity-select'
import Dialog from './dialog'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))
afterEach(() => { cleanup() })

function Example({ unrelated = false }: { unrelated?: boolean }) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  return <>
    <FilterPopover open={open} onClose={() => setOpen(false)} label="絞り込み"
      trigger={<button onClick={() => setOpen((now) => !now)}>絞り込み</button>}
      actions={<button onClick={() => setOpen(false)}>閉じる</button>}>
      <EntitySelect aria-label="担当で絞り込む" noun="担当者" size="full" value={value} onChange={setValue}
        options={[{ value: '', label: 'すべて' }, { value: 'u1', label: '山田' }]} />
    </FilterPopover>
    <Dialog open={unrelated} onClose={() => {}} title="関係ない窓"><p>関係ない窓</p></Dialog>
    <output data-testid="value">{value}</output>
  </>
}

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
const popover = () => screen.queryByRole('button', { name: '担当で絞り込む' })
const picker = () => screen.getAllByRole('dialog').find((dialog) => within(dialog).queryByRole('radio', { name: '山田' }))

it('中の欄から窓を開いて選ぶと、浮き窓は残り、値が入り、焦点は欄へ戻る', async () => {
  render(<Example />)
  fireEvent.click(screen.getByRole('button', { name: '絞り込み' }))
  const field = popover()!
  fireEvent.pointerDown(field)
  fireEvent.click(field)
  await flush()
  expect(popover()).toBeTruthy()
  const window = picker()!
  fireEvent.pointerDown(within(window).getByRole('radio', { name: '山田' }))
  fireEvent.click(within(window).getByRole('radio', { name: '山田' }))
  fireEvent.click(within(window).getByRole('button', { name: /^選択する/ }))
  await flush()
  expect(screen.getByTestId('value').textContent).toBe('u1')
  expect(popover()).toBeTruthy()
  expect(document.activeElement).toBe(popover())
})

it('中の窓の Escape は中の窓だけを閉じ、もう一度の Escape で浮き窓を閉じる', async () => {
  render(<Example />)
  fireEvent.click(screen.getByRole('button', { name: '絞り込み' }))
  fireEvent.click(popover()!)
  await flush()
  expect(picker()).toBeTruthy()
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  await flush()
  expect(picker()).toBeUndefined()
  expect(popover()).toBeTruthy()
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  await flush()
  expect(popover()).toBeNull()
})

it('浮き窓と関係なく開いた窓では、浮き窓は閉じる', async () => {
  const { rerender } = render(<Example />)
  fireEvent.click(screen.getByRole('button', { name: '絞り込み' }))
  expect(popover()).toBeTruthy()
  await flush()
  rerender(<Example unrelated />)
  await flush()
  expect(popover()).toBeNull()
})
