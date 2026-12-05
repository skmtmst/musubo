// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ScrollableTabs from './scrollable-tabs'
import { Tabs } from '../shared/tabs'
import HqSettingsNavV8 from '@/v8/hq/settings-nav'

const SRC = join(__dirname, '..', '..')

beforeEach(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    })
  }
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('横スクロールタブ・キーボード移動・統括設定ナビゲーション', () => {
  it('ScrollableTabs は横スクロール枠と外側の操作領域を分け、はみ出し時に左右送りボタンでスクロールする', () => {
    const scrollBy = vi.fn()
    const scrollTo = vi.fn()
    const scrollIntoView = vi.fn()
    const items = [
      { key: 'a', label: 'タブA', href: '/a', current: false },
      { key: 'b', label: 'タブB', href: '/b', current: true },
      { key: 'c', label: 'タブC', href: '/c', current: false },
    ]
    const { container } = render(React.createElement(ScrollableTabs, {
      items,
      actions: React.createElement('button', { type: 'button' }, '新規作成'),
      label: '分析タブ',
    }))
    const scroller = container.querySelector('.overflow-x-auto') as HTMLElement | null
    expect(scroller).not.toBeNull()
    expect(scroller?.querySelector('.w-max')).not.toBeNull()
    const actionBtn = screen.getByRole('button', { name: '新規作成' })
    expect(scroller?.contains(actionBtn)).toBe(false)

    // はみ出し状態を再現して送りボタンの描画と scrollBy 呼び出しを検証
    if (scroller) {
      Object.defineProperty(scroller, 'clientWidth', { value: 200, configurable: true })
      Object.defineProperty(scroller, 'scrollWidth', { value: 600, configurable: true })
      Object.defineProperty(scroller, 'scrollLeft', { value: 50, configurable: true })
      scroller.scrollBy = scrollBy
      scroller.scrollTo = scrollTo
      fireEvent.scroll(scroller)
    }
    const leftBtn = screen.getByRole('button', { name: '左側のタブを表示' })
    const rightBtn = screen.getByRole('button', { name: '右側のタブを表示' })
    fireEvent.click(rightBtn)
    fireEvent.click(leftBtn)
    expect(scrollBy).toHaveBeenCalledTimes(2)

    const currentLink = container.querySelector('[aria-current="page"]') as HTMLElement | null
    expect(currentLink).not.toBeNull()
    if (currentLink) {
      currentLink.scrollIntoView = scrollIntoView
      fireEvent.focus(currentLink)
      expect(scrollIntoView).toHaveBeenCalled()
    }
  })

  it('共通 Tabs はキーボード矢印でフォーカスを移動し、横スクロールCSSを持つ', () => {
    render(React.createElement(Tabs, {
      items: [
        { key: 't1', label: 'タブ1', current: true, onSelect: vi.fn() },
        { key: 't2', label: 'タブ2', current: false, onSelect: vi.fn() },
      ],
    }))
    const tab1 = screen.getByRole('tab', { name: 'タブ1' })
    const tab2 = screen.getByRole('tab', { name: 'タブ2' })
    tab1.focus()
    fireEvent.keyDown(tab1, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(tab2)
    // CSS の overflow-x: auto は happy-dom で実測不可のため CSS を確認する。
    expect(readFileSync(join(SRC, 'components', 'shared', 'tabs.module.css'), 'utf8')).toContain('overflow-x: auto')
  })

  it('統括の設定は全4画面へのリンクと現在地を示す', () => {
    render(React.createElement(HqSettingsNavV8, { active: 'members' }))
    expect(screen.getByRole('navigation', { name: '統括の設定' })).toBeTruthy()
    const current = screen.getByRole('link', { name: /メンバー/ })
    expect(current.getAttribute('href')).toBe('/hq/members')
    expect(current.getAttribute('aria-current')).toBe('page')
    for (const href of ['/hq/members', '/hq/settings', '/hq/billing', '/hq/support']) {
      expect(document.querySelector(`a[href="${href}"]`)).not.toBeNull()
    }
  })
})
