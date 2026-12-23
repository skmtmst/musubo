// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FolderDotName } from '@/components/shared/folder-dot'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (path: string) => readFileSync(join(HERE, path), 'utf8')

const fx = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() },
  params: new URLSearchParams(),
  account: { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => fx.router,
  usePathname: () => '/webinars',
  useSearchParams: () => fx.params,
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => fx.account }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true, usePermissionAccess: () => true }))
vi.mock('@/components/feature-gate', () => ({
  default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      webinars: { ...actual.api.webinars, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      autoReplies: { ...actual.api.autoReplies, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
    },
  }
})

import WebinarsPage from './webinars/page'
import AutoRepliesPage from './auto-replies/page'

beforeEach(() => {
  fx.params = new URLSearchParams()
})

afterEach(cleanup)

describe('レスポンシブ構造と共通検索・フォルダ表示の実描画契約', () => {
  it('FolderDotName は狭い幅でも所属フォルダを色の丸の title で伝える', () => {
    const { container } = render(
      React.createElement(FolderDotName, { folder: { name: '来店客', color: 'blue' } }, 'VIPタグ'),
    )
    expect(container.querySelector('[title="フォルダ：来店客"]')).not.toBeNull()
    expect(screen.getByText('VIPタグ')).toBeTruthy()
  })

  it('自動応答とウェビナーは共通検索欄を描画し、潰れる旧検索行を持たない', async () => {
    for (const Page of [AutoRepliesPage, WebinarsPage]) {
      const view = render(React.createElement(Page))
      await screen.findByRole('searchbox')
      expect(view.container.querySelector('[data-search-row]')).toBeNull()
      view.unmount()
    }
  })
})

describe('03-C-はみ1: 友だち一覧の検索行は収まらない分を折り返す', () => {
  it('V8の検索欄と道具の段は縮められる', () => {
    const css = read('../v8/friends/list/list.module.css')
    const toolbarCss = read('../components/shared/list-toolbar.module.css')
    expect(toolbarCss).toMatch(/\.slotsRow\s*\{[^}]*min-width: 0/s)
    expect(toolbarCss).toMatch(/\.searchSlot\s*\{[^}]*flex:\s*0 1 var\(--list-search-width, var\(--tpl-list-search-w\)\)/s)
    expect(toolbarCss).toMatch(/\.searchSlot\s*\{[^}]*min-width: min\(var\(--list-search-width, var\(--tpl-list-search-min\)\), 100%\)/s)
    expect(css).not.toMatch(/min-width:\s*(?:880|1180)px/)
  })
})
