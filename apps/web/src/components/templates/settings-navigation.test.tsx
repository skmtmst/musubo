// @vitest-environment happy-dom
import React, { useEffect } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import SettingsNavigation from './settings-navigation'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

test('狭い板で目次を開閉しても、中身の認証・メニュー状態を破棄しない', () => {
  let mounted = 0, unmounted = 0
  function Menu() {
    useEffect(() => { mounted += 1; return () => { unmounted += 1 } }, [])
    return <nav data-settings-nav="inline" aria-label="設定の中のメニュー"><a href="/pools">プール</a></nav>
  }
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 900 } as DOMRect)
  render(<div data-page-template="settings"><SettingsNavigation><Menu /></SettingsNavigation></div>)
  const toggle = screen.getByRole('button', { name: '設定内の移動' })
  expect(screen.queryByRole('link', { name: 'プール' })).toBeNull()
  fireEvent.click(toggle)
  expect(screen.getByRole('link', { name: 'プール' }).getAttribute('href')).toBe('/pools')
  fireEvent.click(toggle)
  expect(screen.queryByRole('link', { name: 'プール' })).toBeNull()
  expect(mounted).toBe(1)
  expect(unmounted).toBe(0)
})

test('キーボードで開き、Escapeで閉じたら開くボタンへ戻る', () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 900, bottom: 100, left: 24 } as DOMRect)
  render(<div data-page-template="settings"><SettingsNavigation><nav data-settings-nav="inline"><a href="/pools">プール</a></nav></SettingsNavigation></div>)
  const toggle = screen.getByRole('button', { name: '設定内の移動' })
  fireEvent.keyDown(toggle, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(screen.getByRole('link', { name: 'プール' }))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(toggle)
})

test('外を押す・目次を選ぶ・Tabで外へ移ると閉じる', () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 900, bottom: 100, left: 24 } as DOMRect)
  render(<div data-page-template="settings"><SettingsNavigation><nav data-settings-nav="inline"><a href="/pools" onClick={event => event.preventDefault()}>プール</a></nav></SettingsNavigation><button>本文の操作</button></div>)
  const toggle = screen.getByRole('button', { name: '設定内の移動' })
  fireEvent.click(toggle)
  fireEvent.pointerDown(document.body)
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(toggle)
  fireEvent.click(screen.getByRole('link', { name: 'プール' }))
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(toggle)
  fireEvent.focusIn(screen.getByRole('button', { name: '本文の操作' }))
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
})

test('独自の分類欄は狭幅でも目次メニューへ移さない', () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 900 } as DOMRect)
  render(<div data-page-template="settings"><SettingsNavigation><button>カテゴリを選ぶ</button></SettingsNavigation></div>)
  expect(screen.getByRole('button', { name: 'カテゴリを選ぶ' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: '設定内の移動' })).toBeNull()
})
