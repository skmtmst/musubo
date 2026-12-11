// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CreatePage } from './create-page'

beforeEach(() => { window.localStorage.clear() })
afterEach(cleanup)
const page = (title: string) => <CreatePage title={title} preview={<p>{`${title}の見本`}</p>} footerActions={null}><p>入力欄</p></CreatePage>
const aside = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-template-region="preview"]')!

it('右欄は常時表示し、開閉ボタンの行や空の入れ物を残さない', () => {
  const view = render(page('カルーセルを作る'))
  const rail = aside(view.container)
  expect(rail.hidden).toBe(false)
  expect(screen.queryByRole('button', { name: 'プレビューを隠す' })).toBeNull()
  expect(view.container.querySelector('[data-preview-toggle]')).toBeNull()
  expect(rail.children).toHaveLength(1)
  expect(rail.firstElementChild?.textContent).toBe('カルーセルを作るの見本')
})

it('以前に隠した保存値があっても、別の画面でも常時表示する', () => {
  window.localStorage.setItem('musubo:create-preview-hidden', '1')
  const first = render(page('カルーセルを作る'))
  expect(aside(first.container).hidden).toBe(false)
  first.unmount()
  const second = render(page('リッチメニューを作る'))
  expect(aside(second.container).hidden).toBe(false)
  expect(second.container.querySelector('[data-preview-toggle]')).toBeNull()
})

it('ほかのタブが古い非表示の保存値を更新しても、並んだ右欄を畳まない', () => {
  const view = render(<>{page('左')}{page('右')}</>)
  act(() => {
    window.localStorage.setItem('musubo:create-preview-hidden', '1')
    window.dispatchEvent(new Event('storage'))
    window.dispatchEvent(new Event('musubo:create-preview-hidden-change'))
  })
  expect([...view.container.querySelectorAll<HTMLElement>('[data-template-region="preview"]')].map(node => node.hidden)).toEqual([false, false])
})

it('開閉ボタンがなくても入力の変更を右欄と狭幅用の窓へ反映する', () => {
  function Editor() {
    const [text, setText] = useState('変更前')
    return <CreatePage title="編集" preview={<p>{text}</p>} footerActions={null}><input aria-label="本文" value={text} onChange={event => setText(event.target.value)} /></CreatePage>
  }
  const view = render(<Editor />)
  fireEvent.change(screen.getByRole('textbox', { name: '本文' }), { target: { value: '変更後' } })
  expect(aside(view.container).textContent).toBe('変更後')
  fireEvent.click(screen.getByRole('button', { name: 'プレビューを見る' }))
  expect(screen.getByRole('dialog').textContent).toContain('変更後')
})

it('プレビューの無い画面には、列も開くボタンも出さない', () => {
  const view = render(<CreatePage title="設定" footerActions={null}><p>入力欄</p></CreatePage>)
  expect(view.container.querySelector('[data-template-region="preview"]')).toBeNull()
  expect(screen.queryByRole('button', { name: /プレビュー/ })).toBeNull()
})
