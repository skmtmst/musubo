// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import MediaSlot from './media-slot'

afterEach(cleanup)
const file = () => new File(['sample'], 'sample.png', { type: 'image/png' })
const props = { title: '画像を添える', accept: 'image/png,image/jpeg', maxBytes: 5 * 1024 * 1024 }

it('端末の選択とドロップを同じ欄で受け、登録メディアを開かない', () => {
  const onFile = vi.fn(), library = vi.fn(), opened = vi.fn()
  render(<MediaSlot {...props} selectionSource="device" onFile={onFile} onMediaPick={library} />)
  const input = document.querySelector('input[type="file"]')!
  input.addEventListener('click', opened)
  fireEvent.click(screen.getByRole('button', { name: '画像を選ぶ' }))
  expect(opened).toHaveBeenCalledOnce()
  expect(library).not.toHaveBeenCalled()
  const selected = file()
  fireEvent.change(input, { target: { files: [selected] } })
  fireEvent.drop(screen.getByRole('group', { name: props.title }), { dataTransfer: { files: [selected] } })
  expect(onFile).toHaveBeenCalledTimes(2)
  expect(onFile).toHaveBeenLastCalledWith(selected)
  expect(screen.getByText('（PNG・JPEG・5MB まで）')).toBeTruthy()
  expect(screen.getByText(/ファイルをドロップしても/)).toBeTruthy()
})

it('登録メディアの選択は端末の選択を開かず、ドロップも元の処理へ渡す', () => {
  const onFile = vi.fn(), library = vi.fn(), opened = vi.fn()
  render(<MediaSlot {...props} selectionSource="library" onMediaPick={library} onFile={onFile} />)
  document.querySelector('input')!.addEventListener('click', opened)
  fireEvent.click(screen.getByRole('button', { name: '登録メディアから選択する' }))
  expect(library).toHaveBeenCalledOnce()
  expect(opened).not.toHaveBeenCalled()
  fireEvent.drop(screen.getByRole('group', { name: props.title }), { dataTransfer: { files: [file()] } })
  expect(onFile).toHaveBeenCalledOnce()
})

it('端末選択・ドロップの両方で形式と上限を守り、理由を表示する', () => {
  const onFile = vi.fn()
  render(<MediaSlot {...props} onFile={onFile} />)
  fireEvent.change(document.querySelector('input')!, { target: { files: [new File(['text'], 'bad.txt', { type: 'text/plain' })] } })
  expect(screen.getByRole('alert').textContent).toContain('PNG・JPEG')
  const oversized = file(); Object.defineProperty(oversized, 'size', { value: 5 * 1024 * 1024 + 1 })
  fireEvent.drop(screen.getByRole('group', { name: props.title }), { dataTransfer: { files: [oversized] } })
  expect(screen.getByRole('alert').textContent).toContain('大きすぎます')
  expect(onFile).not.toHaveBeenCalled()
})

it('受け取りに失敗しても選び直す口と上限を残す', async () => {
  const upload = vi.fn().mockRejectedValue(new Error('ネットワークに接続できません'))
  render(<MediaSlot {...props} upload={upload} />)
  fireEvent.change(document.querySelector('input')!, { target: { files: [file()] } })
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
  expect(screen.getByRole('button', { name: '画像を選ぶ' })).toBeTruthy()
  expect(screen.getByText('（PNG・JPEG・5MB まで）')).toBeTruthy()
})

it('複数種類のファイルは元の配列で渡し、種類別の上限を欄内で示す', () => {
  const onFiles = vi.fn()
  render(<MediaSlot kind="file" title="ファイルを追加" onFiles={onFiles} limits={[
    { accept: 'image/png,image/jpeg', maxBytes: 10 * 1024 * 1024 },
    { accept: 'video/mp4', maxBytes: 200 * 1024 * 1024 },
  ]} />)
  const files = [file(), new File(['video'], 'sample.mp4', { type: 'video/mp4' })]
  fireEvent.change(document.querySelector('input')!, { target: { files } })
  expect(onFiles).toHaveBeenCalledWith(files)
  expect(screen.getByText('（PNG・JPEG・10MB まで）')).toBeTruthy()
  expect(screen.getByText('（MP4・200MB まで）')).toBeTruthy()
})


it('小さい画像枠で形式違いをドラッグした理由を枠外へ表示する', () => {
  render(<MediaSlot {...props} controlsBelow size="compact" onFile={vi.fn()} />)
  fireEvent.dragEnter(screen.getByRole('group', { name: props.title }), { dataTransfer: { items: [{ kind: 'file', type: 'video/mp4', getAsFile: () => new File(['x'], 'x.mp4', { type: 'video/mp4' }) }] } })
  expect(screen.getByRole('alert').textContent).toContain('PNG・JPEG')
})
