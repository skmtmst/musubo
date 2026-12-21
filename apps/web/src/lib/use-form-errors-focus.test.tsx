// @vitest-environment happy-dom
import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useFormErrors } from './use-form-errors'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('focuses the API error field after its saving state commits, even if a frame ran before that commit', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length })
  function SavingForm() {
    const [saving, setSaving] = useState(true)
    const fields = useFormErrors()
    fields.define('name', '名前', () => null)
    return <><input aria-label="名前" disabled={saving} {...fields.bind('name')} />
      <button onClick={() => { fields.setServerErrors({ name: '名前を直してください' }); setSaving(false) }}>保存の失敗</button>
      <span>{fields.error('name')}</span></>
  }
  render(<SavingForm />)
  const input = screen.getByRole('textbox', { name: '名前' }) as HTMLInputElement
  expect(input.disabled).toBe(true)
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: '保存の失敗' }))
    // Model a frame that runs before React commits the queued enable update.
    frames.splice(0).forEach(frame => frame(0))
  })
  expect(input.disabled).toBe(false)
  act(() => { frames.splice(0).forEach(frame => frame(1)) })
  expect(screen.getByText('名前を直してください')).toBeTruthy()
  expect(document.activeElement).toBe(input)
})

/* 画像・動画の枠のように、包みの最初の入力が隠れたファイル入力（aria-hidden・tabindex=-1）でも、見えている操作へ移る。 */
it('包みの中の隠れたファイル入力を飛ばし、押せる操作へスクロールして焦点を移す', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length })
  const scrolled: Element[] = []
  const original = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { scrolled.push(this) }
  try {
    function MediaForm() {
      const fields = useFormErrors()
      fields.define('image', '画像', () => '画像を設定してください', { required: true })
      return <><div {...fields.bind('image')} data-testid="image-box">
        <input type="file" aria-hidden="true" tabIndex={-1} aria-label="画像（ファイル）" />
        <button type="button">画像を追加</button>
      </div><button onClick={() => fields.submit()}>保存</button></>
    }
    render(<MediaForm />)
    act(() => { fireEvent.click(screen.getByRole('button', { name: '保存' })) })
    act(() => { frames.splice(0).forEach(frame => frame(0)) })
    const add = screen.getByRole('button', { name: '画像を追加' })
    expect(document.activeElement).toBe(add)
    expect(scrolled).toContain(add)
  } finally { HTMLElement.prototype.scrollIntoView = original }
})

/* 対照：包みの中の入力の種類ごとに、焦点がどこへ移るかを決める（見えている入力は今までどおり先に選ぶ）。 */
it.each([
  ['見えている入力', <input key="i" aria-label="名前" />, '名前'],
  ['hidden 属性の入力', <input key="i" hidden aria-label="隠れた名前" />, '画像を追加'],
  ['aria-hidden の入力', <input key="i" aria-hidden="true" aria-label="読まない名前" />, '画像を追加'],
  ['tabIndex=-1 の入力', <input key="i" tabIndex={-1} aria-label="Tab で届かない名前" />, '画像を追加'],
])('包みの中が%sの時の移り先', (_case, entry, target) => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length })
  function Form() {
    const fields = useFormErrors()
    fields.define('box', '欄', () => '入力してください', { required: true })
    return <><div {...fields.bind('box')}>{entry}<button type="button">画像を追加</button></div><button onClick={() => fields.submit()}>保存</button></>
  }
  render(<Form />)
  act(() => { fireEvent.click(screen.getByRole('button', { name: '保存' })) })
  act(() => { frames.splice(0).forEach(frame => frame(0)) })
  const active = document.activeElement as HTMLElement
  expect(active.getAttribute('aria-label') ?? active.textContent).toBe(target)
})
