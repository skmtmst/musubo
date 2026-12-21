// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { EntityPickerDialog } from './entity-picker'

afterEach(cleanup)

it.each(['予約メニューを選ぶ', '回答フォームを選ぶ', 'テンプレートを選ぶ'])('%s：初期選択の行を件数に含めず、選択は確定できる', (title) => {
  const confirm = vi.fn()
  render(<EntityPickerDialog title={title} folders={[{ id: 'a', name: '通常' }]} items={[
    { id: '', name: '選択してください', isDefault: true },
    ...Array.from({ length: 6 }, (_, index) => ({ id: String(index), name: `候補${index}`, folderId: 'a' })),
  ]} onCancel={() => {}} onConfirm={confirm} />)
  expect(screen.getByText('6件中 1〜6件')).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: '選択してください' }))
  fireEvent.click(screen.getByRole('button', { name: '選択する' }))
  expect(confirm).toHaveBeenCalledWith('')
})

it('初期選択だけのときは0件、続きを出すと実際に見える候補の数を表示する', () => {
  const props = { title: '担当を選ぶ', onCancel() {}, onConfirm() {} }
  const initial = { id: '', name: '選択なし', isDefault: true }
  const view = render(<EntityPickerDialog {...props} items={[initial]} />)
  expect(screen.getByText('0件中 0〜0件')).toBeTruthy()
  view.rerender(<EntityPickerDialog {...props} items={[initial, ...Array.from({ length: 25 }, (_, i) => ({ id: String(i), name: `担当${i}` }))]} />)
  expect(screen.getByText('25件中 1〜19件')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '続きを読み込む' }))
  expect(screen.getByText('25件中 1〜25件')).toBeTruthy()
})
