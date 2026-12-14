// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import LinePreview from './line-preview'
import LiffPhoneFrame from './liff-phone-frame'
afterEach(cleanup)
it.each([undefined, false, true])('compact=%sでも通常のトークとLIFFは短い器から中身ごと縮める', compact => {
  const { container } = render(<><LinePreview compact={compact}><p>長い会話</p></LinePreview><LiffPhoneFrame compact={compact}><p>回答内容</p></LiffPhoneFrame></>)
  const phones = [...container.querySelectorAll('[data-line-preview-part="device-frame"]')]
  expect(phones).toHaveLength(2)
  expect(phones[0].getAttribute('data-compact')).toBe('true')
  expect(phones[1].getAttribute('data-height-mode')).toBe('compact')
  expect(phones.every(el => el.parentElement?.hasAttribute('data-phone-preview-scale'))).toBe(true)
})

import { phonePreviewHeight, phonePreviewNaturalHeight, phonePreviewScale, previewFooterBoundary, previewTrailingHeight } from './phone-preview-sizing'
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

it('縦の伸長は短い器を下限とし、倍率を戻した残り高を上限にする', () => {
  expect(phonePreviewHeight(410, 700, 600, .8)).toBe(700)
  expect(phonePreviewHeight(410, 900, 600, .8)).toBe(750)
  expect(phonePreviewHeight(410, 100, 600, .8)).toBe(410)
  expect(phonePreviewHeight(410, 900, 100, .8)).toBe(410)
  expect(phonePreviewHeight(410, NaN, 600, .8)).toBe(410)
})

it('窓の本文で止め、横並びの情報と本文外のフッターを二重に引かない', () => {
  const view = render(<div role="dialog"><div data-window-body style={{display:'flex',flexDirection:'column',gap:'8px',paddingBottom:'4px'}}><div style={{display:'flex',flexDirection:'row'}}><section data-probe /><div data-probe-height="400">横の情報</div></div><button data-probe-height="24">確認する</button></div><footer data-probe-height="100">保存する</footer></div>)
  const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const height = Number(this.dataset.probeHeight || 0)
    return {top:0,bottom:height,height,width:300,left:0,right:300} as DOMRect
  })
  try {
    expect(previewTrailingHeight(view.container.querySelector('[data-probe]')!, view.container.querySelector('[data-window-body]')!)).toBe(36)
  } finally { spy.mockRestore() }
})

it('入れ子のフォームを下限で測り、描画前に元の高さ・横幅・スクロール位置を保つ', () => {
  const view = render(<div data-parent><section data-device style={{height:'620px',width:'330px'}}><div data-content style={{overflowY:'auto'}}><div data-form style={{overflowY:'auto'}}>内容</div><textarea style={{overflowY:'auto'}} /></div></section></div>)
  const phone = view.container.querySelector<HTMLElement>('[data-device]')!, content = view.container.querySelector<HTMLElement>('[data-content]')!, form = view.container.querySelector<HTMLElement>('[data-form]')!
  const parent = view.container.querySelector<HTMLElement>('[data-parent]')!
  parent.scrollTop = 100
  let long = 500
  form.scrollTop = 24
  const client = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function(this: HTMLElement) {
    expect(phone.style.height).toBe('410px')
    parent.scrollTop = 0 // 短い仮計測でブラウザが親をクランプした状態を再現する。
    return this.tagName === 'TEXTAREA' ? 5000 : this === form ? long : 200
  })
  try {
    expect(phonePreviewNaturalHeight(phone, content, 410)).toBe(710)
    expect(phone.style.height).toBe('620px')
    expect(phone.style.width).toBe('330px')
    expect(form.scrollTop).toBe(24)
    expect(parent.scrollTop).toBe(100)
    long = 80
    expect(phonePreviewNaturalHeight(phone, content, 410)).toBe(410)
    expect(phone.style.height).toBe('620px')
  } finally { client.mockRestore(); scroll.mockRestore() }
})

it('保存帯は自然に短い本文だけで予約し、長い本文・末尾スクロール・stretchの高さで判定を揺らさない', () => {
  const view = render(<div data-page-template="create" style={{paddingBottom:'12px'}}><div data-template-region="content" style={{paddingBottom:'20px'}}><div data-wrap style={{flexGrow:1}}><div style={{display:'contents'}}><div data-natural style={{flexGrow:1}}>入力</div></div></div></div><aside data-preview /><footer data-template-region="footer" style={{position:'static',marginTop:'12px',marginBottom:'12px'}}>保存する</footer></div>)
  let naturalBottom = 500
  const main = view.container.querySelector<HTMLElement>('[data-template-region="content"]')!, node = view.container.querySelector<HTMLElement>('[data-preview]')!, footer = view.container.querySelector<HTMLElement>('footer')!
  const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = this === footer ? 700 : 100
    const bottom = this.hasAttribute('data-natural') ? naturalBottom : this === footer ? 760 : 2000
    return {top,bottom,height:bottom-top,width:300,left:0,right:300} as DOMRect
  })
  try {
    expect(previewFooterBoundary(node, 900)).toBe(804) // 60 + 上下24 + 外側12 を残す。
    naturalBottom = 1300
    expect(previewFooterBoundary(node, 900)).toBe(900)
    main.scrollTop = 800; naturalBottom = 500
    expect(previewFooterBoundary(node, 900)).toBe(900)
    footer.style.position = 'fixed'
    expect(previewFooterBoundary(node, 900)).toBe(700)
  } finally { spy.mockRestore() }
})
