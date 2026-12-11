// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Button from '@/components/shared/button'
import { CreateDialog } from './create-dialog'

afterEach(() => { cleanup(); window.localStorage.clear() })

function open(props: Partial<React.ComponentProps<typeof CreateDialog>> = {}) {
  const onClose = vi.fn()
  render(<CreateDialog
    title="リッチメニューを作る" onClose={onClose}
    steps={<nav aria-label="作る手順">形と画像</nav>}
    preview={<p>スマホの見本</p>}
    footerLead={<Button>下書きを保存</Button>}
    footerActions={<><Button>キャンセル</Button><Button variant="primary">次へ</Button></>}
    {...props}
  ><label>メニュー名<input /></label></CreateDialog>)
  return { onClose, dialog: screen.getByRole('dialog', { name: 'リッチメニューを作る' }) }
}

describe('作る手順を窓で出す型（CreateDialog）', () => {
  it('題・段の印・入力欄・右の列・下の帯を1つの窓に入れる', () => {
    const { dialog } = open()
    expect(dialog.style.getPropertyValue('--dialog-design-width')).toBe('960px')
    expect(within(dialog).getByRole('navigation', { name: '作る手順' })).toBeTruthy()
    const body = dialog.querySelector('[data-template-region="body"]') as HTMLElement
    const content = body.querySelector('[data-template-region="content"]') as HTMLElement
    const preview = body.querySelector('[data-template-region="preview"]') as HTMLElement
    expect(within(content).getByLabelText('メニュー名')).toBeTruthy()
    expect(within(preview).getByText('スマホの見本')).toBeTruthy()
    /* 段の印は入力欄の中（縦に流れる所）に置かない。 */
    expect(content.contains(within(dialog).getByRole('navigation', { name: '作る手順' }))).toBe(false)
    const actions = dialog.querySelector('[data-dialog-actions]') as HTMLElement
    expect(within(actions.querySelector('[data-dialog-action-leading]') as HTMLElement).getByRole('button', { name: '下書きを保存' })).toBeTruthy()
    expect(within(actions).getByRole('button', { name: '次へ' })).toBeTruthy()
  })

  it('×で閉じる。閉じるかどうかは呼ぶ側が決める（窓は自分で消えない）', () => {
    const { onClose, dialog } = open()
    fireEvent.click(within(dialog).getByRole('button', { name: '閉じる' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog', { name: 'リッチメニューを作る' })).toBeTruthy()
  })

  it('右の列は［プレビューを隠す］で畳み、題の行の［プレビューを見る］で戻す', () => {
    const { dialog } = open()
    const preview = dialog.querySelector('[data-template-region="preview"]') as HTMLElement
    fireEvent.click(within(preview).getByRole('button', { name: 'プレビューを隠す' }))
    expect(preview.hidden).toBe(true)
    const show = dialog.querySelector('[data-preview-toggle="show"]') as HTMLElement
    fireEvent.click(within(show).getByRole('button', { name: 'プレビューを見る' }))
    expect(preview.hidden).toBe(false)
  })

  it('右の列を渡さなければ、列も開閉のボタンも出さない', () => {
    const { dialog } = open({ preview: undefined })
    expect(dialog.querySelector('[data-template-region="preview"]')).toBeNull()
    expect(within(dialog).queryByRole('button', { name: /プレビュー/ })).toBeNull()
  })
})
