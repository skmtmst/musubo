// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import Button from '@/components/shared/button'
import { TemplateEditFrame } from './frame'

afterEach(() => cleanup())

it('window を渡すと、同じ中身と下の帯の操作を一覧の上の窓（幅960）で出す', () => {
  const onClose = vi.fn()
  render(<TemplateEditFrame boardId="EFV8l" title="リッチメッセージを作る" description="1枚の画像を面に分けて、押した面ごとに動く"
    side={<p>届き方の見本</p>} footerInfo={<p>公開しても送信しません</p>}
    footerActions={<><Button>キャンセル</Button><Button>下書きを保存</Button><Button variant="primary">保存して公開</Button></>}
    window={{ onClose }}>
    <label>テンプレート名<input /></label>
  </TemplateEditFrame>)
  const dialog = screen.getByRole('dialog', { name: 'リッチメッセージを作る' })
  expect(dialog.style.getPropertyValue('--dialog-design-width')).toBe('960px')
  expect(document.querySelector('[data-page-template="create"]')).toBeNull()
  expect(within(dialog.querySelector('[data-template-region="content"]') as HTMLElement).getByLabelText('テンプレート名')).toBeTruthy()
  expect(within(dialog.querySelector('[data-template-region="preview"]') as HTMLElement).getByText('届き方の見本')).toBeTruthy()
  const actions = dialog.querySelector('[data-dialog-actions]') as HTMLElement
  expect(within(actions).getAllByRole('button').map((button) => button.textContent)).toEqual(['キャンセル', '下書きを保存', '保存して公開'])
  expect(within(actions).getByText('公開しても送信しません')).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: '閉じる' }))
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('window を渡さなければ、今までどおりページで出す', () => {
  render(<TemplateEditFrame boardId="EFV8l" title="リッチメッセージを作る" description="説明" side={<p>見本</p>} footerActions={<Button>キャンセル</Button>}>
    <p>中身</p>
  </TemplateEditFrame>)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.querySelector('[data-page-template="create"]')).toBeTruthy()
})
