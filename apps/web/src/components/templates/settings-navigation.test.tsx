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
