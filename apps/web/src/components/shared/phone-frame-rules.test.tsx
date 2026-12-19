// @vitest-environment happy-dom
import React from 'react'
import { render, screen, cleanup } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import LinePreview, { LinePreviewFlex } from './line-preview'
import { PhonePreviewSizingContext } from './phone-preview-scale'
import previewStyles from './line-preview.module.css'
import { installSharedStyles } from './shared-style-test-support'
import LiffPhoneFrame,{LiffPhoneHeightContext} from './liff-phone-frame'
afterEach(() => { cleanup(); delete document.documentElement.dataset.theme })
it('Flex の内容をトーク枠の中に描き、時計は1つだけ出す', () => {
 document.documentElement.dataset.theme = 'v8'
 const content = JSON.stringify({type:'bubble',body:{type:'box',layout:'vertical',contents:[{type:'text',text:'ご来店ありがとうございます'}]}})
 const {container} = render(<LinePreview><LinePreviewFlex content={content}/></LinePreview>)
 expect(container.querySelector('[data-line-preview-part="talk"]')?.textContent).toContain('ご来店ありがとうございます')
 expect(screen.getAllByText('9:41')).toHaveLength(1)
})
it('LIFF 枠で実際の中身・店舗・進み具合・主の色を保つ', () => {
 const {container} = render(<LiffPhoneFrame accountName="店舗A" step={2} accent="#006644" footer={<span>次へ</span>}><p>担当者A</p></LiffPhoneFrame>)
 expect(screen.getByText('担当者A')).toBeTruthy()
 expect(screen.getByText('店舗A')).toBeTruthy()
 expect(container.querySelector('[aria-current="step"]')?.textContent).toBe('2 担当')
 expect(container.querySelector('[data-line-preview-part="device-frame"]')?.getAttribute('style')).toContain('--fe-phone-main: #006644')
 expect(screen.getAllByText('9:41')).toHaveLength(1)
})

it('縦長のLIFF見本はLINEの上帯を保ち、トーク用の短い枠へ縮めない', () => {
 const {container} = render(<LiffPhoneFrame size="full" accountName="店舗A"><p>見本の本文</p></LiffPhoneFrame>)
 expect(container.querySelector('[data-line-preview-part="device-frame"]')?.getAttribute('data-height-mode')).toBe('standard')
 expect(container.querySelector('[data-phone-preview-scale]')).toBeNull()
 expect(screen.getByText('店舗A')).toBeTruthy()
 expect(screen.getByText('見本の本文')).toBeTruthy()
})

it.each([['LINE', LinePreview], ['LIFF', LiffPhoneFrame]] as const)('%sの端末枠は指定時だけ名前付きgroupとなり、未指定・空白では属性を付けない', (_kind, Frame) => {
 const view = render(<Frame><p>端末の本文</p></Frame>)
 const device = () => view.container.querySelector('[data-line-preview-part="device-frame"]')!
 expect(device().hasAttribute('role')).toBe(false)
 expect(device().hasAttribute('aria-label')).toBe(false)
 const structure = device().innerHTML
 view.rerender(<Frame deviceLabel="予約確認の端末見本"><p>端末の本文</p></Frame>)
 expect(screen.getByRole('group', { name: '予約確認の端末見本' })).toBe(device())
 expect(device().innerHTML).toBe(structure)
 view.rerender(<Frame deviceLabel="   "><p>端末の本文</p></Frame>)
 expect(device().hasAttribute('role')).toBe(false)
 expect(device().hasAttribute('aria-label')).toBe(false)
})

it('縦長の高さは指定した舞台の中だけへ引き継ぎ、既定の短い見本へ漏らさない',()=>{
 const {container}=render(<><LiffPhoneHeightContext.Provider value="standard"><LiffPhoneFrame>体験の見本</LiffPhoneFrame></LiffPhoneHeightContext.Provider><LiffPhoneFrame>通常の見本</LiffPhoneFrame></>)
 const frames=[...container.querySelectorAll('[data-line-preview-part="device-frame"]')]
 expect(frames.map(frame=>frame.getAttribute('data-height-mode'))).toEqual(['standard','compact'])
})


it('明示した高さは舞台の高さより優先し、外側の既定は短いままにする',()=>{
 const {container}=render(<><LiffPhoneHeightContext.Provider value="standard"><LiffPhoneFrame heightMode="compact">短い見本</LiffPhoneFrame></LiffPhoneHeightContext.Provider><LiffPhoneHeightContext.Provider value="compact"><LiffPhoneFrame heightMode="standard">縦長の見本</LiffPhoneFrame></LiffPhoneHeightContext.Provider><LiffPhoneFrame>既定の見本</LiffPhoneFrame></>)
 expect([...container.querySelectorAll('[data-line-preview-part="device-frame"]')].map(frame=>frame.getAttribute('data-height-mode'))).toEqual(['compact','standard','compact'])
})

it('本物の比率の指定はその見本の中だけへ引き継ぎ、通常と体験の短い器へ漏らさない',()=>{
 const {container}=render(<><LiffPhoneHeightContext.Provider value="standard"><LiffPhoneFrame>お客さまの見え方</LiffPhoneFrame><LiffPhoneFrame heightMode="compact">体験の見本</LiffPhoneFrame></LiffPhoneHeightContext.Provider><LiffPhoneFrame>通常の見本</LiffPhoneFrame></>)
 const frames=[...container.querySelectorAll('[data-line-preview-part="device-frame"]')]
 expect(frames.map(frame=>frame.getAttribute('data-height-mode'))).toEqual(['standard','compact','compact'])
})

it('カード表示を選んだトーク枠のボタン型テンプレートは縦に潰れず、既定の見本へ漏らさない', async () => {
 const removeStyles = await installSharedStyles([['line-preview', previewStyles]])
 try {
 const content = JSON.stringify({
  type: 'template',
  altText: 'ご予約について',
  template: {
   type: 'buttons',
   title: 'ご予約について',
   text: '内容をご確認ください',
   actions: [
    { type: 'postback', label: '行きます', data: 'go' },
    { type: 'postback', label: '変更したい', data: 'change' },
    { type: 'postback', label: '取り消す', data: 'cancel' },
   ],
  },
 })
 const { container } = render(<><PhonePreviewSizingContext.Provider value="card"><LinePreview title={null}><LinePreviewFlex maxWidth={210} content={content} /></LinePreview></PhonePreviewSizingContext.Provider><LinePreview title={null}><LinePreviewFlex maxWidth={210} content={content} /></LinePreview></>)
 const talk = container.querySelector('[data-line-preview-part="talk"]')!
 const card = talk.lastElementChild as HTMLElement
 expect(card.textContent).toContain('行きます')
 expect(card.textContent).toContain('取り消す')
 expect(getComputedStyle(card).flexShrink).toBe('0')
 const ordinary = container.querySelectorAll('[data-line-preview-part="talk"]')[1].lastElementChild as HTMLElement
 expect(getComputedStyle(ordinary).flexShrink).not.toBe('0')
 } finally { removeStyles() }
})
