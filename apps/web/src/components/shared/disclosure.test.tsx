// @vitest-environment happy-dom
/* 開閉する欄（★管理画面 `v9M8P8`）。中身はネイティブの details/summary。 */
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import Disclosure from './disclosure'

afterEach(() => cleanup())

describe('開閉する欄（★管理画面）', () => {
  it('details/summary で、閉じている時は要約を出す', () => {
    const { container } = render(<Disclosure title="配信の詳細設定" hint="3項目"><p>中身</p></Disclosure>)
    const details = container.querySelector('details')!
    expect(details.open).toBe(false)
    expect(container.querySelector('summary')!.textContent).toContain('配信の詳細設定')
    expect(container.querySelector('summary')!.textContent).toContain('3項目')
  })

  it('defaultOpen で開いた状態から始まる', () => {
    const { container } = render(<Disclosure title="詳細" defaultOpen><p>中身</p></Disclosure>)
    expect(container.querySelector('details')!.open).toBe(true)
  })

  it('選択中の欄は見出し左に緑印を付ける', () => {
    const { container } = render(<Disclosure title="LINE来店フォロー" selected><p>中身</p></Disclosure>)
    expect(container.querySelector('summary')?.hasAttribute('data-selected')).toBe(true)
  })

  it('description と size="body" を渡すと見出しと説明文を共通のカード枠で表示する', () => {
    const { container } = render(
      <Disclosure title="Messaging API" description="送信用設定" size="body"><p>中身</p></Disclosure>,
    )
    const details = container.querySelector('details')!
    expect(details.getAttribute('data-appearance')).toBe('card')
    expect(details.getAttribute('data-size')).toBe('body')
    const summary = container.querySelector('summary')!
    expect(summary.textContent).toContain('Messaging API')
    expect(summary.textContent).toContain('送信用設定')
  })
})
