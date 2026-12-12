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

it.each([false, true])('見本と情報を分けて渡すと、ページ／窓（%s）の右欄と狭幅の入口が同じ順になる', inWindow => {
  render(<TemplateEditFrame boardId="preview-order" title="編集" description="説明" window={inWindow ? { onClose: vi.fn() } : undefined}
    preview={inDialog => <p>{inDialog ? '窓の見本' : '右欄の見本'}</p>} side={<p>設定と利用先</p>}><input aria-label="編集中の名前" defaultValue="変更中" /></TemplateEditFrame>)
  const aside = document.querySelector('[data-template-region="preview"]')!
  expect(aside.textContent!.indexOf('右欄の見本')).toBeLessThan(aside.textContent!.indexOf('設定と利用先'))
  fireEvent.click(screen.getByRole('button', { name: 'プレビューを見る' }))
  const dialog = screen.getByRole('dialog', { name: inWindow ? '届き方' : 'LINEの見え方' })
  expect(dialog.textContent!.indexOf('窓の見本')).toBeLessThan(dialog.textContent!.indexOf('設定と利用先'))
  fireEvent.click(within(dialog).getByRole('button', { name: '閉じる' }))
  expect((screen.getByLabelText('編集中の名前') as HTMLInputElement).value).toBe('変更中')
})

it('閲覧のみの窓で右欄がない場合は、空の列や見本を開く入口を出さない', () => {
  render(<TemplateEditFrame boardId="empty-preview" title="閲覧のみ" description="説明" window={{ onClose: vi.fn() }} side={null}><p>中身の確認は一覧でできます</p></TemplateEditFrame>)
  expect(document.querySelector('[data-template-region="preview"]')).toBeNull()
  expect(screen.queryByRole('button', { name: 'プレビューを見る' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'プレビューを隠す' })).toBeNull()
})
