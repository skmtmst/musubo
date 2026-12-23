// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import MediaSlot from './media-slot'

afterEach(cleanup)
it('画像を読めない時は壊れた画像を代替へ変え、差し替え・削除とURL変更後の再表示を保つ', () => {
  const onFile = vi.fn(), onRemove = vi.fn()
  const view = render(<MediaSlot title="画像を追加" previewAlt="入力用の画像" value="/missing.png" onFile={onFile} onRemove={onRemove} />)
  fireEvent.error(screen.getByRole('img', { name: '入力用の画像' }))
  const fallback = screen.getByRole('img', { name: '画像を表示できません' })
  expect(fallback.hasAttribute('data-failed')).toBe(true)
  expect(fallback.querySelector('svg.lucide-image-off')).toBeTruthy()
  expect(view.container.querySelector('img')).toBeNull()
  expect(screen.getByRole('button', { name: '差し替える' })).toBeTruthy()
  expect(onFile).not.toHaveBeenCalled()
  view.rerender(<MediaSlot title="画像を追加" previewAlt="入力用の画像" value="/next.png" onFile={onFile} onRemove={onRemove} />)
  expect(screen.getByRole('img', { name: '入力用の画像' }).tagName).toBe('IMG')
  expect(screen.queryByRole('img', { name: '画像を表示できません' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '削除する' }))
  expect(onRemove).toHaveBeenCalledOnce()
})
