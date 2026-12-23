// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
const image = vi.hoisted(() => vi.fn())
vi.mock('./media-library-upload', () => ({ uploadImageFile: image }))
import ImageUploader from './image-uploader'

afterEach(() => { cleanup(); image.mockReset() })
const reason = '閲覧のみのため画像を変えられません'
function choose(container: HTMLElement) { fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } }) }

it('画像取り込みへ理由を渡し、値と消す口を残して起動0にする', () => {
  const onChange = vi.fn()
  const view = render(<ImageUploader mode="url" value={{ mode: 'url', url: 'https://cdn.test/a.png' }} onChange={onChange} lockedReason={reason} />)
  expect(screen.getByRole('img').getAttribute('src')).toBe('https://cdn.test/a.png')
  const remove = screen.getByRole('button', { name: '削除する' }) as HTMLButtonElement
  expect(remove.disabled).toBe(false)
  expect(remove.getAttribute('aria-disabled')).toBe('true')
  fireEvent.focus(remove)
  expect(screen.getByRole('tooltip').textContent).toBe(reason)
  fireEvent.click(remove); choose(view.container)
  expect(image).not.toHaveBeenCalled()
  expect(onChange).not.toHaveBeenCalled()
})

it('URL を手で入れる口は出さない（保存済みのURLの画像は表示する）', () => {
  render(<ImageUploader mode="url" value={{ mode: 'url', url: 'https://cdn.test/a.png' }} onChange={vi.fn()} />)
  expect(screen.getByRole('img').getAttribute('src')).toBe('https://cdn.test/a.png')
  expect(screen.queryByRole('button', { name: /URL/ })).toBeNull()
  expect(screen.queryByRole('textbox')).toBeNull()
})

it('取り込み後にも権限を確かめ、許可中の通常uploadだけ1回反映する', async () => {
  let allowed = true, finish!: (url: string) => void
  const onChange = vi.fn()
  image.mockImplementation(() => new Promise<string>((resolve) => { finish = resolve }))
  const view = render(<ImageUploader mode="line-image" value={null} onChange={onChange} canChangeNow={() => allowed} />)
  choose(view.container)
  expect(image).toHaveBeenCalledTimes(1)
  allowed = false
  await act(async () => finish('https://cdn.test/late.png'))
  expect(onChange).not.toHaveBeenCalled()
  allowed = true
  view.rerender(<ImageUploader mode="line-image" value={null} onChange={onChange} canChangeNow={() => allowed} />)
  choose(view.container)
  await act(async () => finish('https://cdn.test/new.png'))
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ mode: 'line-image', originalContentUrl: 'https://cdn.test/new.png', previewImageUrl: 'https://cdn.test/new.png' })
})

it('本人未確定は理由なしdisabledで取り込まず、役割が確定した後は通常の取り込みを通す', async () => {
  const onChange = vi.fn(), props = { mode: 'url' as const, value: null, onChange }
  const view = render(<ImageUploader {...props} canChangeNow={() => false} />)
  expect(view.container.querySelector('[data-permission-locked]')).toBeNull()
  choose(view.container)
  expect(image).not.toHaveBeenCalled()
  image.mockResolvedValue('https://cdn.test/new.png')
  view.rerender(<ImageUploader {...props} canChangeNow={() => true} />)
  await act(async () => { choose(view.container) })
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ mode: 'url', url: 'https://cdn.test/new.png' })
})
