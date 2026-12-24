// @vitest-environment happy-dom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import FolderEditorDialog from './folder-editor-dialog'
import FolderAddDialog from './folder-add-dialog'
import { api } from '@/lib/api'

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())

vi.mock('@/contexts/account-context', () => ({ useOptionalAccount: () => ({ selectedAccountId: 'selected-account' }) }))
vi.mock('@/lib/api', () => ({ api: { folders: { create: vi.fn(), update: vi.fn() } } }))
afterEach(() => { cleanup(); vi.clearAllMocks() })

function Host({ onCancel = vi.fn() }: { onCancel?: () => void }) {
  const [name, setName] = useState('')
  const [color, setColor] = useState<string | null>(null)
  return <FolderEditorDialog nameError={undefined} open title="フォルダを追加" name={name} onNameChange={setName}
    color={color} onColorChange={setColor} colors={[{ value: '#3b82f6', name: '青' }, { value: '#ef4444', name: '赤' }]}
    allowClear onCancel={onCancel} />
}

it('名前と常設の色を共通窓に置き、指定した色の選択を保つ', async () => {
  await act(async () => { render(<Host />) })
  const row = document.querySelector('[data-folder-name-color]')!
  expect(row.contains(screen.getByRole('textbox', { name: 'フォルダ名' }))).toBe(true)
  expect(row.contains(screen.getByRole('radiogroup', { name: 'フォルダの色' }))).toBe(true)
  expect(screen.getAllByRole('radio')).toHaveLength(2)
  expect(screen.queryByRole('radio', { name: '色なし' })).toBeNull()
})

it('常設の色を選び、矢印キーでも変えられる。変換中Escで窓を閉じない', async () => {
  const onCancel = vi.fn()
  await act(async () => { render(<Host onCancel={onCancel} />) })
  fireEvent.click(screen.getByRole('radio', { name: '赤' }))
  expect(screen.getByRole('radio', { name: '赤' }).getAttribute('aria-checked')).toBe('true')
  fireEvent.keyDown(screen.getByRole('radio', { name: '赤' }), { key: 'Home' })
  expect(screen.getByRole('radio', { name: '青' }).getAttribute('aria-checked')).toBe('true')
  fireEvent.keyDown(screen.getByRole('radio', { name: '青' }), { key: 'Escape', isComposing: true })
  expect(onCancel).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'フォルダを追加' })).toBeTruthy()
})

it('共通の追加窓はIME確定で送らず、名前・色・所属を送り、失敗時は入力を残して再試行できる', async () => {
  vi.mocked(api.folders.create).mockRejectedValueOnce(Object.assign(new Error('同じ名前のフォルダがあります'), { status: 409, code: 'FOLDER_NAME_CONFLICT' }))
    .mockResolvedValueOnce({ success: true, data: { id: 'f-new' } } as never)
  const onAdded = vi.fn(), onClose = vi.fn()
  await act(async () => { render(<FolderAddDialog onReload={() => {}} kind="template" accountId="a-1" onAdded={onAdded} onClose={onClose} />) })
  const input = screen.getByRole('textbox', { name: 'フォルダ名' })
  fireEvent.change(input, { target: { value: ' 購入 ' } })
  expect(screen.getAllByRole('radio')).toHaveLength(9)
  fireEvent.click(screen.getByRole('radio', { name: '赤' }))
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
  expect(api.folders.create).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'フォルダを追加' })) })
  expect(api.folders.create).toHaveBeenCalledWith({ kind: 'template', name: '購入', color: '#ef4444', accountId: 'a-1' })
  expect(document.body.textContent).toContain('同じ名前のフォルダがあります。別の名前にしてください。')
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect((input as HTMLInputElement).value).toBe(' 購入 ')
  expect(screen.getByRole('radio', { name: '赤' }).getAttribute('aria-checked')).toBe('true')
  expect(onClose).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'フォルダを追加' })) })
  expect(onAdded).toHaveBeenCalledTimes(1)
  expect(onClose).toHaveBeenCalledTimes(1)
})


it('F22: a folder created from a shared dialog belongs to the selected account', async () => {
  vi.mocked(api.folders.create).mockResolvedValue({ success: true, data: { id: 'folder-new' } } as never)
  render(<FolderAddDialog onReload={() => {}} kind="scenario" onAdded={() => {}} onClose={() => {}} />)
  fireEvent.change(screen.getByRole('textbox', { name: 'フォルダ名' }), { target: { value: 'Campaign' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'フォルダを追加' })) })
  expect(api.folders.create).toHaveBeenCalledWith(expect.objectContaining({ kind: 'scenario', accountId: 'selected-account' }))
})

it('N-147: 同じ窓で名前と色を更新し、フォルダの所属をAPIへ渡してから閉じる', async () => {
  const folder = { id: 'existing-folder', kind: 'template', name: 'Before', parentId: null, displayOrder: 1,
    color: '#3b82f6', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' }
  const updated = { ...folder, name: 'After', color: '#ef4444' }
  vi.mocked(api.folders.update).mockResolvedValue({ success: true, data: updated })
  const onAdded = vi.fn(), onClose = vi.fn()
  render(<FolderAddDialog onReload={() => {}} kind="template" folder={folder} accountId="a-1" onAdded={onAdded} onClose={onClose} />)
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: 'フォルダ名' }), { target: { value: ' After ' } })
  fireEvent.click(screen.getByRole('radio', { name: '赤' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する' })) })
  expect(api.folders.create).not.toHaveBeenCalled()
  expect(api.folders.update).toHaveBeenCalledWith(folder.id, { name: 'After', color: '#ef4444' }, 'a-1')
  expect(onAdded).toHaveBeenCalledWith(updated)
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('その場の小さい色ボタンは明示指定すれば従来どおり上へ開く', async () => {
  render(<FolderEditorDialog nameError={undefined} open title="フォルダを追加" name="購入" onNameChange={() => {}} color={null} onColorChange={() => {}} colorAppearance="button" onCancel={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: 'フォルダの色：色なし' }))
  expect(screen.getByRole('radiogroup')).toBeTruthy()
  expect(document.querySelector('[data-menu-portal]')?.getAttribute('data-placement')).toBe('up')
})

it('色が未設定の既存フォルダは名前だけ保存しても色を付けない', async () => {
  const folder = { id: 'uncolored', kind: 'template', name: 'Before', parentId: null, displayOrder: 1, color: null, createdAt: '', updatedAt: '' }
  vi.mocked(api.folders.update).mockResolvedValue({ success: true, data: { ...folder, name: 'After' } })
  render(<FolderAddDialog onReload={() => {}} kind="template" folder={folder} accountId="a-1" onAdded={() => {}} onClose={() => {}} />)
  expect(screen.getAllByRole('radio').every(radio => radio.getAttribute('aria-checked') === 'false')).toBe(true)
  fireEvent.change(screen.getByRole('textbox', { name: 'フォルダ名' }), { target: { value: 'After' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する' })) })
  expect(api.folders.update).toHaveBeenCalledWith('uncolored', { name: 'After', color: null }, 'a-1')
})
