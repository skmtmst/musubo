// @vitest-environment happy-dom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
import FolderEditorDialog from './folder-editor-dialog'
afterEach(cleanup)
function Host() {
  const [name, setName] = useState('')
  const [color, setColor] = useState<string | null>('#3b82f6')
  return <FolderEditorDialog nameError={undefined} open title="フォルダを追加" name={name} onNameChange={setName} color={color} onColorChange={setColor} allowClear onCancel={() => {}} onConfirm={() => {}} />
}
it('フォルダの9色を初めから選べ、色なしを追加しない', () => {
  render(<Host />)
  expect(screen.getAllByRole('radio')).toHaveLength(9)
  expect(screen.queryByRole('radio', { name: '色なし' })).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: '赤' }))
  expect(screen.getByRole('radio', { name: '赤' }).getAttribute('aria-checked')).toBe('true')
})
it('名前の上限を変えず字数を表示し、追加と取消の呼び名をそろえる', async () => {
  render(<Host />)
  const name = screen.getByRole('textbox', { name: 'フォルダ名' })
  expect(name.getAttribute('maxlength')).toBe('100')
  fireEvent.change(name, { target: { value: '購入' } })
  await waitFor(() => expect(screen.getByText('2/100文字')).toBeTruthy())
  expect(screen.getByRole('button', { name: 'フォルダを追加' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'キャンセル' })).toBeTruthy()
})
it('名前だけを保存する窓は色を出さず、空欄の検査を呼出元へ渡せる', () => {
  const confirm = vi.fn()
  render(<FolderEditorDialog nameError={undefined} open title="フォルダを追加" name="" onNameChange={() => {}} color={null} onColorChange={() => {}} showColor={false} allowEmptyConfirm maxLength={80} onConfirm={confirm} onCancel={() => {}} />)
  expect(screen.queryByRole('radiogroup')).toBeNull()
  expect(screen.queryByRole('button', { name: /フォルダの色/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'フォルダを追加' }))
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('textbox', { name: 'フォルダ名' }).getAttribute('maxlength')).toBe('80')
})

it('名前の誤りを入力欄の説明として結び付ける', () => {
  render(<FolderEditorDialog open title="フォルダを追加" name="" nameError="フォルダ名を入力してください" onNameChange={() => {}} onCancel={() => {}} />)
  const input = screen.getByRole('textbox', { name: 'フォルダ名' })
  expect(input.getAttribute('aria-invalid')).toBe('true')
  const descriptions = (input.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent ?? '').join(' ')
  expect(descriptions).toContain('フォルダ名を入力してください')
})
