// @vitest-environment happy-dom
import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import FavoriteFiltersMenu, { favoriteFilterChoices, type FavoriteFilterGroup } from './favorite-filters-menu'
import ListToolbar from './list-toolbar'

afterEach(cleanup)

test('状態と追加条件を1つの口で選び、0を含む件数と選択中の印を保つ', async () => {
  const change = vi.fn()
  function Fixture() {
    const [value, setValue] = useState('all')
    return <ListToolbar search={{ value: '', placeholder: '記録を探す', onChange: () => {} }} favoriteFilters={{ groups: [favoriteFilterChoices({ id: 'state', label: '状態', value, defaultValue: 'all', onChange: next => { setValue(next); change(next) }, options: [{ value: 'all', label: 'すべて', count: 9666 }, { value: 'failed', label: '失敗', count: 0 }, { value: 'blocked', label: '確認できない', disabled: true }] })] }} />
  }
  render(<Fixture />)
  expect(screen.getAllByRole('button', { name: /^よく使う絞り込み/ })).toHaveLength(1)
  expect(screen.getByRole('button', { name: 'よく使う絞り込み', exact: true }).closest('[data-toolbar-trailing]')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '失敗' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'よく使う絞り込み', exact: true }))
  const menu = await screen.findByRole('menu', { name: 'よく使う絞り込み' })
  expect(within(menu).getByRole('menuitem', { name: 'すべて 9,666' })).toBeTruthy()
  expect(within(menu).getByRole('menuitem', { name: '確認できない' }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(within(menu).getByRole('menuitem', { name: '失敗 0' }))
  expect(change).toHaveBeenCalledExactlyOnceWith('failed')
  expect(screen.getByRole('button', { name: 'よく使う絞り込み：失敗' }).getAttribute('data-filter-active')).toBe('true')
  expect(screen.queryByRole('menu')).toBeNull()
})

test('選び直しの解除は元のcallbackだけ呼び、URLの初期値をマウント時に書き換えない', async () => {
  const change = vi.fn(), clear = vi.fn()
  const group = favoriteFilterChoices({ id: 'status', label: '状態', value: 'active', defaultValue: 'all', onChange: change, onClear: clear, options: [{ value: 'active', label: '有効' }, { value: 'suspended', label: '止めた' }, { value: 'all', label: 'すべて' }] })
  render(<FavoriteFiltersMenu groups={[group]} />)
  expect(change).not.toHaveBeenCalled()
  expect(clear).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'よく使う絞り込み：有効' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '有効', exact: true }))
  expect(clear).toHaveBeenCalledOnce()
  expect(change).not.toHaveBeenCalled()
})

test('複数条件の一括解除は渡された原子的な処理を1回だけ呼ぶ', async () => {
  const reset = vi.fn(), first = vi.fn(), second = vi.fn()
  const groups: FavoriteFilterGroup[] = [{ id: 'a', heading: '状態', items: [{ id: 'failed', label: '失敗', selected: true, onSelect: first }] }, { id: 'b', heading: '追加条件', items: [{ id: 'test', label: 'テストを含む', selected: true, onSelect: second }] }]
  render(<FavoriteFiltersMenu groups={groups} onClearAll={reset} />)
  fireEvent.click(screen.getByRole('button', { name: /^よく使う絞り込み/ }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'すべて外す' }))
  expect(reset).toHaveBeenCalledOnce()
  expect(first).not.toHaveBeenCalled()
  expect(second).not.toHaveBeenCalled()
})


test('空のグループを除き、最初の実項目に正しい見出しを付ける', async () => {
  render(<FavoriteFiltersMenu groups={[{ id: 'empty', heading: '空の条件', items: [] }, { id: 'status', heading: '結果', items: [{ id: 'all', label: 'すべて', selected: true, isDefault: true, onSelect: () => {} }] }]} />)
  fireEvent.click(screen.getByRole('button', { name: 'よく使う絞り込み', exact: true }))
  const menu = await screen.findByRole('menu', { name: 'よく使う絞り込み' })
  expect(within(menu).queryByText('空の条件')).toBeNull()
  expect(within(menu).getByText('結果')).toBeTruthy()
  expect(menu.querySelector('hr')).toBeNull()
})
