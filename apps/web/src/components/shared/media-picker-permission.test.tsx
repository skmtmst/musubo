// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import type { MediaItem } from '@line-crm/shared'
const list = vi.hoisted(() => vi.fn())
const upload = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({ api: { media: { list, contentUrl: (id: string, account: string) => `/api/media/${id}/content?accountId=${account}` }, folders: { list: async () => ({ success: true, data: [] }) } } }))
vi.mock('./media-library-upload', () => ({ uploadToMediaLibrary: upload }))
import MediaPickerDialog from './media-picker-dialog'

const reason = '閲覧のみのためメディアを選び直せません。'
const item = { id: 'media', lineAccountId: 'account', filename: '動画.mp4', kind: 'video', url: 'https://media.example.test/video.mp4' } as MediaItem
const response = { success: true, data: { items: [item], total: 41 } }
const box = () => screen.getByRole('checkbox', { name: '動画.mp4' }) as HTMLInputElement
const confirm = () => screen.getByRole('button', { name: 'このメディアを使う' }) as HTMLButtonElement
const add = () => screen.getByRole('button', { name: 'ファイルから追加' }) as HTMLButtonElement
const search = async (text: string) => {
  fireEvent.change(screen.getByLabelText('ファイル名で探す'), { target: { value: text } })
  await act(async () => { await new Promise<void>(done => setTimeout(done, 350)) })
}
const props = (): ComponentProps<typeof MediaPickerDialog> & { onSelect: ReturnType<typeof vi.fn> } => ({ open: true, accountId: 'account', onClose: vi.fn(), onSelect: vi.fn() })
beforeEach(() => { list.mockReset().mockResolvedValue(response); upload.mockReset() })
afterEach(cleanup)

it('理由付きでも候補は選べ、決めるボタンと追加は灰色・Tab可能・理由付きで拒む', async () => {
  const p = props()
  render(<MediaPickerDialog {...p} lockedReason={reason} />)
  fireEvent.click(await screen.findByRole('checkbox', { name: '動画.mp4' }))
  expect(box().checked).toBe(true)
  for (const button of [confirm(), add()]) {
    expect(button.disabled).toBe(false)
    expect(button.tabIndex).toBe(0)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    act(() => button.focus())
    await waitFor(() => expect(screen.getAllByRole('tooltip').at(-1)?.textContent).toBe(reason))
    fireEvent.click(button)
    fireEvent.keyDown(button, { key: 'Enter' })
    fireEvent.keyDown(button, { key: ' ' })
    act(() => button.blur())
  }
  expect(p.onSelect).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
  expect(p.onClose).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog')).toBeTruthy()
})

it('開いた窓は役割が変わっても候補・選んだもの・検索入力を残し、決めることだけを拒む', async () => {
  const p = props(); const view = render(<MediaPickerDialog {...p} />)
  fireEvent.click(await screen.findByRole('checkbox', { name: '動画.mp4' }))
  view.rerender(<MediaPickerDialog {...p} lockedReason={reason} />)
  expect(box().checked).toBe(true)
  expect(list).toHaveBeenCalledTimes(1)
  fireEvent.click(confirm())
  expect(p.onSelect).not.toHaveBeenCalled()
  expect(p.onClose).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog')).toBeTruthy()
})

it.each(['disabled', 'callback'] as const)('本人未確定の%sだけなら理由なしの普通のdisabled、復旧後は決められる', async which => {
  const p = props(); const denied = which === 'disabled' ? { disabled: true } : { canSelectNow: () => false }
  const view = render(<MediaPickerDialog {...p} {...denied} />)
  fireEvent.click(await screen.findByRole('checkbox', { name: '動画.mp4' }))
  expect(confirm().disabled).toBe(true)
  expect(add().disabled).toBe(true)
  expect(confirm().hasAttribute('data-permission-locked')).toBe(false)
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.click(confirm())
  expect(p.onSelect).not.toHaveBeenCalled()
  view.rerender(<MediaPickerDialog {...p} />)
  fireEvent.click(confirm())
  expect(p.onSelect).toHaveBeenCalledExactlyOnceWith(item)
})

it('表示を描き直す前にleaseが失効した場合も、決める直前で拒む', async () => {
  let allowed = true
  const p = props(); render(<MediaPickerDialog {...p} canSelectNow={() => allowed} />)
  fireEvent.click(await screen.findByRole('checkbox', { name: '動画.mp4' }))
  expect(confirm().disabled).toBe(false)
  allowed = false
  fireEvent.click(confirm())
  expect(p.onSelect).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog')).toBeTruthy()
})

it('拒否中も検索・続きのGETと窓を閉じる操作は維持する', async () => {
  const p = props(); render(<MediaPickerDialog {...p} lockedReason={reason} />)
  await screen.findByRole('checkbox', { name: '動画.mp4' })
  fireEvent.click(screen.getByRole('button', { name: '続きを読み込む' }))
  await waitFor(() => expect(list).toHaveBeenLastCalledWith('account', expect.objectContaining({ offset: 1 })))
  await search('動画')
  await waitFor(() => expect(list).toHaveBeenLastCalledWith('account', expect.objectContaining({ query: '動画', offset: 0 })))
  await screen.findByRole('checkbox', { name: '動画.mp4' })
  expect(confirm().getAttribute('aria-disabled')).toBe('true')
  expect(p.onSelect).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  await waitFor(() => expect(p.onClose).toHaveBeenCalledTimes(1))
})

it('読込待ちで拒否へ変わっても、返った候補を読めてGETを再送しない', async () => {
  let resolve!: (value: typeof response) => void
  list.mockReturnValue(new Promise<typeof response>(done => { resolve = done }))
  const p = props(); const view = render(<MediaPickerDialog {...p} />)
  view.rerender(<MediaPickerDialog {...p} lockedReason={reason} />)
  await act(async () => resolve(response))
  expect(box()).toBeTruthy()
  expect(confirm().getAttribute('aria-disabled')).toBe('true')
  expect(list).toHaveBeenCalledTimes(1)
  expect(p.onSelect).not.toHaveBeenCalled()
})

it('拒否中も失敗を権限不足に化けさせず、読み直して候補を表示できる', async () => {
  list.mockResolvedValueOnce({ success: false, error: '通信の失敗' })
  const p = props(); render(<MediaPickerDialog {...p} lockedReason={reason} />)
  await screen.findByText('メディアを読み込めませんでした')
  fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
  await screen.findByRole('checkbox', { name: '動画.mp4' })
  expect(list).toHaveBeenCalledTimes(2)
  expect(confirm().getAttribute('aria-disabled')).toBe('true')
  expect(p.onSelect).not.toHaveBeenCalled()
})

it('未指定なら権限の印を足さず、選んで決めるとその1件を返す', async () => {
  const p = props(); render(<MediaPickerDialog {...p} />)
  expect(confirm().disabled).toBe(true)
  fireEvent.click(await screen.findByRole('checkbox', { name: '動画.mp4' }))
  for (const button of [confirm(), add()]) {
    expect(button.disabled).toBe(false)
    expect(button.hasAttribute('data-permission-locked')).toBe(false)
    expect(button.hasAttribute('aria-disabled')).toBe(false)
  }
  fireEvent.click(confirm())
  expect(p.onSelect).toHaveBeenCalledExactlyOnceWith(item)
})

it('［ファイルから追加］は開いているフォルダへ入れ、入れたものを選んだ状態にする', async () => {
  const added = { ...item, id: 'new', filename: '新しい動画.mp4' } as MediaItem
  upload.mockResolvedValue({ url: added.url, item: added })
  const p = props(); const view = render(<MediaPickerDialog {...p} kind="video" />)
  await screen.findByRole('checkbox', { name: '動画.mp4' })
  list.mockResolvedValue({ success: true, data: { items: [added, item], total: 2 } })
  const file = new File(['v'], '新しい動画.mp4', { type: 'video/mp4' })
  await act(async () => { fireEvent.change(view.baseElement.querySelector('input[type="file"]')!, { target: { files: [file] } }) })
  expect(upload).toHaveBeenCalledExactlyOnceWith(file, 'account', 'video', undefined, undefined, null)
  await screen.findByRole('checkbox', { name: '新しい動画.mp4' })
  expect((screen.getByRole('checkbox', { name: '新しい動画.mp4' }) as HTMLInputElement).checked).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'この動画を使う' }))
  expect(p.onSelect).toHaveBeenCalledExactlyOnceWith(added)
})

it('追加に失敗したら理由を窓に出し、選んだものと候補は変えない', async () => {
  upload.mockRejectedValue(new Error('ファイルが大きすぎます。'))
  const p = props(); const view = render(<MediaPickerDialog {...p} kind="video" />)
  fireEvent.click(await screen.findByRole('checkbox', { name: '動画.mp4' }))
  await act(async () => { fireEvent.change(view.baseElement.querySelector('input[type="file"]')!, { target: { files: [new File(['v'], 'big.mp4', { type: 'video/mp4' })] } }) })
  expect(screen.getByRole('alert').textContent).toContain('ファイルが大きすぎます。')
  expect(box().checked).toBe(true)
  expect(list).toHaveBeenCalledTimes(1)
})

it('まとめて選ぶ窓は上限まで選べ、入っているものは選び直せず、決めると選んだ順に返す', async () => {
  const photos = ['a', 'b', 'c'].map(id => ({ ...item, id, kind: 'image', filename: `${id}.jpg` }) as MediaItem)
  list.mockResolvedValue({ success: true, data: { items: photos, total: 3 } })
  const onConfirm = vi.fn()
  render(<MediaPickerDialog open accountId="account" kind="image" title="コースの写真を選ぶ" onClose={vi.fn()} multiple={{ max: 1, limit: 5, existing: ['a'], onConfirm }} />)
  await screen.findByRole('checkbox', { name: 'a.jpg' })
  expect(screen.getByText('選んだ 4 / 5枚')).toBeTruthy()
  expect((screen.getByRole('checkbox', { name: 'a.jpg' }) as HTMLInputElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox', { name: 'c.jpg' }))
  expect(screen.getByText('選んだ 5 / 5枚')).toBeTruthy()
  expect((screen.getByRole('checkbox', { name: 'b.jpg' }) as HTMLInputElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '1枚を追加' }))
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith([photos[2]])
})
