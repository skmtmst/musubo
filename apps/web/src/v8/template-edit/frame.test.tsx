// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import Button from '@/components/shared/button'
import { TemplateEditFrame } from './frame'

afterEach(() => cleanup())

it('作る手順は、窓ではなくページで出す', () => {
  render(<TemplateEditFrame boardId="EFV8l" title="リッチメッセージを作る" description="説明" side={<p>見本</p>} footerActions={<Button>キャンセル</Button>}>
    <p>中身</p>
  </TemplateEditFrame>)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.querySelector('[data-page-template="create"]')).toBeTruthy()
})

it('見本と情報を分けて渡すと、右欄と狭幅の入口が同じ順になる', () => {
  render(<TemplateEditFrame boardId="preview-order" title="編集" description="説明"
    preview={inDialog => <p>{inDialog ? '窓の見本' : '右欄の見本'}</p>} side={<p>設定と利用先</p>}><input aria-label="編集中の名前" defaultValue="変更中" /></TemplateEditFrame>)
  const aside = document.querySelector('[data-template-region="preview"]')!
  expect(aside.textContent!.indexOf('右欄の見本')).toBeLessThan(aside.textContent!.indexOf('設定と利用先'))
  fireEvent.click(screen.getByRole('button', { name: 'プレビューを見る' }))
  const dialog = screen.getByRole('dialog', { name: 'LINEの見え方' })
  expect(dialog.textContent!.indexOf('窓の見本')).toBeLessThan(dialog.textContent!.indexOf('設定と利用先'))
  fireEvent.click(within(dialog).getByRole('button', { name: '閉じる' }))
  expect((screen.getByLabelText('編集中の名前') as HTMLInputElement).value).toBe('変更中')
})
