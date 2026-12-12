// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useDialogActionWidth } from './use-dialog-action-width'

function Actions({ width = 432, danger = true, busy = false, long = false }) {
  const ref = useDialogActionWidth()
  return <div ref={ref} data-window-actions style={{ width, boxSizing: 'border-box', columnGap: 8 }}>
    <button style={{ width: 102 }}>キャンセル</button>
    <button data-variant={danger ? 'danger' : 'primary'} aria-busy={busy} style={{ width: long ? 216 : 137 }}>{busy ? '処理中' : '停止する'}</button>
  </div>
}
afterEach(cleanup)
it('赤い末尾操作は予約幅に合わせ、処理中も同幅を保つ', () => {
  const view = render(<Actions />)
  const root = view.container.firstElementChild as HTMLElement
  expect(root.style.getPropertyValue('--dialog-equal-action-width')).toBe('137px')
  expect(root.querySelectorAll('[data-dialog-equal-action]')).toHaveLength(2)
  expect(root.style.getPropertyValue('--dialog-equal-pair-width')).toBe('282px')
  expect(root.hasAttribute('data-dialog-equal-stacked')).toBe(false)
  view.rerender(<Actions busy />)
  expect(root.style.getPropertyValue('--dialog-equal-action-width')).toBe('137px')
  expect(root.querySelectorAll('[data-dialog-equal-action]')).toHaveLength(2)
})
it('長文の同幅ペアが収まらなければ明示的な中央縦積みに切り替える', () => {
  const view = render(<Actions long />)
  const root = view.container.firstElementChild as HTMLElement
  expect(root.style.getPropertyValue('--dialog-equal-action-width')).toBe('216px')
  expect(root.hasAttribute('data-dialog-equal-stacked')).toBe(true)
  view.rerender(<Actions long width={512} />)
  expect(root.hasAttribute('data-dialog-equal-stacked')).toBe(false)
})
it('通常の保存ボタンは同幅化せず、危険操作から戻すと指定を解除する', () => {
  const view = render(<Actions long />)
  view.rerender(<Actions danger={false} />)
  const root = view.container.firstElementChild as HTMLElement
  expect(root.style.getPropertyValue('--dialog-equal-action-width')).toBe('')
  expect(root.querySelectorAll('[data-dialog-equal-action]')).toHaveLength(0)
  expect(root.hasAttribute('data-dialog-equal-group')).toBe(false)
  expect(root.style.getPropertyValue('--dialog-equal-pair-width')).toBe('')
  expect(root.hasAttribute('data-dialog-equal-stacked')).toBe(false)
})
