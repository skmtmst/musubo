// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import LinePreview from './line-preview'
import LiffPhoneFrame from './liff-phone-frame'
afterEach(cleanup)
it.each([undefined, false, true])('LINEもお客さま画面も短い枠へ統一し、過去のcompact=%s指定で長く戻さない', compact => {
  const { container } = render(<><LinePreview compact={compact}><p>長い会話</p></LinePreview><LiffPhoneFrame compact={compact}><p>回答内容</p></LiffPhoneFrame></>)
  const phones = [...container.querySelectorAll('[data-line-preview-part="device-frame"]')]
  expect(phones).toHaveLength(2)
  expect(phones.every(el => el.getAttribute('data-compact') === 'true')).toBe(true)
  expect(phones.every(el => el.parentElement?.hasAttribute('data-phone-preview-scale'))).toBe(true)
})

import { phonePreviewScale } from './phone-preview-sizing'
it.each([
  [326, 600, 326 / 330],
  [330, 205, 0.5],
  [165, 205, 0.5],
  [660, 820, 1],
])('幅%s・残り高さ%sへ器と中身を同じ倍率で収める', (width, height, expected) => {
  expect(phonePreviewScale(width, height, 330, 410)).toBeCloseTo(expected)
})
it('非表示・まだ測れない状態は拡大せず、見えたときに測り直せる', () => {
  expect(phonePreviewScale(0, 100, 330, 410)).toBe(1)
  expect(phonePreviewScale(330, NaN, 330, 410)).toBe(1)
})

it('画面下端でも読めない極小倍率やゼロから原寸への跳ね戻りにしない', () => {
  expect(phonePreviewScale(326, 8, 330, 410)).toBe(0.4)
  expect(phonePreviewScale(326, 0, 330, 410)).toBe(0.4)
})

import Drawer from './drawer'
it('引き出しの横の余白だけでは高さ固定の境界にせず、viewport指定のときだけ固定する', () => {
  const props = { open: true, modal: false, title: '見本', onClose: () => {}, viewportInset: true }
  const view = render(<Drawer {...props}><p>中身</p></Drawer>)
  expect(view.container.querySelector('[data-window-body]')?.hasAttribute('data-phone-preview-boundary')).toBe(false)
  view.rerender(<Drawer {...props} heightMode="viewport"><p>中身</p></Drawer>)
  expect(view.container.querySelector('[data-window-body]')?.hasAttribute('data-phone-preview-boundary')).toBe(true)
})
