// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import TapSideEffects from './tap-side-effects'
import { EntityPickerField } from './entity-picker'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

afterEach(cleanup)

it('押した時に付けるタグは、読み込み中・失敗・権限なしの時に「今は選べません」と決めつけない', () => {
  const view = render(<TapSideEffects tags={[]} tagsStatus="loading" tagIds={['tag-a']} onChange={() => {}} />)
  // 行を開き、選ぶ欄の札まで出した状態で確かめる。
  fireEvent.click(document.querySelector<HTMLElement>('button[data-action-name]')!)
  expect(document.querySelector('[data-entity-picker-field], button[aria-label^="タグを付ける"]')).toBeTruthy()
  expect(screen.queryByText(/現在は選べません|今は選べない/)).toBeNull()
  view.rerender(<TapSideEffects tags={[]} tagsStatus="error" tagIds={['tag-a']} onChange={() => {}} />)
  expect(screen.getAllByText(/タグを読み込めませんでした/).length).toBeGreaterThan(0)
  expect(screen.queryByText(/現在は選べません|今は選べない/)).toBeNull()
  view.rerender(<TapSideEffects tags={[]} tagsStatus="forbidden" tagIds={['tag-a']} onChange={() => {}} />)
  expect(screen.queryByText(/現在は選べません|今は選べない/)).toBeNull()
  view.rerender(<TapSideEffects tags={[{ id: 'tag-b', name: '別のタグ' }]} tagsStatus="ready" tagIds={['tag-a']} onChange={() => {}} />)
  expect(screen.getAllByText(/今は選べないタグ/).length).toBeGreaterThan(0)
})

it('まとめて選ぶ窓では、見つからない選択を外してから選び直せる', () => {
  const change = vi.fn()
  render(<EntityPickerField multiple kind="tag" label="タグを付ける" noun="タグ" items={[{ id: 'tag-b', name: '別のタグ' }]} value={['tag-gone']} candidatesStatus="ready" onChange={change} />)
  fireEvent.click(screen.getByRole('button', { name: /タグを付ける/ }))
  const dialog = screen.getAllByRole('dialog').at(-1)!
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '見つからないタグを外す' }))
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /別のタグ/ }))
  fireEvent.click(within(dialog).getByRole('button', { name: /^選択する/ }))
  expect(change).toHaveBeenCalledWith(['tag-b'])
})
