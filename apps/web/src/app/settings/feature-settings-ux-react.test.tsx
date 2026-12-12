// @vitest-environment happy-dom
/*
 * V8 サクサク感（設定）：
 * - 読み込み中はカードの形の骨組みが出て「読み込み中…」の文字は無い
 * - 保存ボタンは「保存中 → ✓ 保存しました」でボタンの中だけ変わる
 */
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'
import React, { act } from 'react'
import { screen } from '@testing-library/react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearFeatureSettingsCache } from '@/lib/feature-settings-cache'

const fixture = vi.hoisted(() => ({
  accountId: 'account-a',
  hang: false,
  conflict: false,
  puts: [] as Record<string, unknown>[],
}))

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: React.ReactNode }) => <a href={href}>{children}</a>,
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/settings',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fixture.accountId, loading: false }),
}))

const { default: SettingsPage } = await import('./page')

const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' },
})

function featureResponse() {
  return {
    success: true,
    data: {
      features: { scenarios: true, broadcasts: true, templates: true, forms: true },
      sidebarItemOrder: {}, specializedFeatureKeys: [], version: 3,
    },
  }
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  clearToastsForTest()
  fixture.accountId = 'account-a'
  fixture.hang = false
  fixture.conflict = false
  fixture.puts = []
  clearFeatureSettingsCache()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  })
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (fixture.hang) return new Promise<Response>(() => {})
    const path = String(input)
    if (path.includes('/api/staff/me')) return Promise.resolve(response({ success: true, data: { role: 'owner' } }))
    if (path.includes('/api/settings/features/impact')) {
      return response({ success: true, data: { requiresConfirmation: false } })
    }
    if (path.includes('/api/settings/features') && (init?.method ?? 'GET') === 'GET') {
      return response(featureResponse())
    }
    if (path.includes('/api/settings/features') && init?.method === 'PUT') {
      fixture.puts.push(JSON.parse(String(init.body)))
      if (fixture.conflict) { fixture.conflict = false; return response({ success: false, error: 'changed' }, 409) }
      return response({ success: true, data: featureResponse().data })
    }
    if (path.includes('/api/analytics/usage')) return response({ success: true, data: { categories: [] } })
    return response({ success: false, error: 'not found' }, 404)
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.documentElement.removeAttribute('data-theme')
})

async function settle() {
  await act(async () => {
    await Promise.resolve()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  })
}

async function flush() {
  for (let i = 0; i < 10; i++) {
    await act(async () => { await Promise.resolve() })
  }
}

function setInputValue(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  setter.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('V8 設定のサクサク感', () => {
  it('読み込み中は骨組みが出て「読み込み中」の文字は無い', async () => {
    document.documentElement.dataset.theme = 'v8'
    fixture.hang = true
    vi.useFakeTimers()
    try {
      await act(async () => {
        root.render(<><SettingsPage /><ToastHost /></>)
      })
      await act(async () => {
        vi.advanceTimersByTime(350)
      })
      expect(host.querySelector('[aria-busy="true"]')).not.toBeNull()
      expect(host.querySelectorAll('[data-skeleton]').length).toBeGreaterThan(0)
      expect(host.textContent).not.toContain('読み込み中')
    } finally {
      vi.useRealTimers()
    }
  })

  it('保存した後はトーストを1つ出す', async () => {
    document.documentElement.dataset.theme = 'v8'
    await act(async () => {
      root.render(<><SettingsPage /><ToastHost /></>)
    })
    await flush()
    // スイッチを1つ切って未保存にする。
    const firstSwitch = host.querySelector('[role="switch"]:not([aria-label*="まとめて"])') as HTMLElement
    expect(firstSwitch).not.toBeNull()
    await act(async () => { firstSwitch.click() })
    await flush()
    // 理由を書いて保存する。
    const reason = host.querySelector('#feature-settings-reason') as HTMLInputElement
    await act(async () => { setInputValue(reason, '使っていない機能を止めるため') })
    const saveButton = [...host.querySelectorAll('button')].find(
      (button) => button.textContent?.includes('機能設定を保存'),
    ) as HTMLButtonElement
    await act(async () => { saveButton.click() })
    await flush()
    expect(document.body.querySelector('[role="status"]')?.textContent).toContain('保存しました')
  })
  it('先にほかの人が保存した時は編集を保ち、比べた後だけ再保存する', async () => {
    await act(async () => { root.render(<><SettingsPage /><ToastHost /></>) })
    await flush()
    const firstSwitch = host.querySelector('[role="switch"]:not([aria-label*="まとめて"])') as HTMLElement
    await act(async () => { firstSwitch.click() })
    const reason = host.querySelector('#feature-settings-reason') as HTMLInputElement
    await act(async () => { setInputValue(reason, '使わない機能を止める') })
    fixture.conflict = true
    const findButton = (text: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement
    await act(async () => { findButton('機能設定を保存').click() })
    await flush()
    expect(fixture.puts).toHaveLength(1)
    expect(host.querySelector('[data-design-node="ziYCN"]')).not.toBeNull()
    expect(reason.value).toBe('使わない機能を止める')
    await act(async () => { findButton('違いを比べる').click() })
    expect(screen.queryByRole('dialog')?.textContent).toContain('保存済み オン → 編集中 オフ')
    expect(fixture.puts).toHaveLength(1)
    const confirm = screen.queryByRole('dialog')?.querySelectorAll('button')
    const button = [...confirm ?? []].find((b) => b.textContent?.trim() === '比べてから保存')!
    await act(async () => { button.click() })
    await flush()
    expect(fixture.puts).toHaveLength(2)
    expect(fixture.puts[1].reason).toBe('使わない機能を止める')
  })

})
