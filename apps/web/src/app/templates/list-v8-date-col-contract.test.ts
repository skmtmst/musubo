// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  templatesList: vi.fn(),
  foldersList: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/templates',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
const emptyAccounts: never[] = []
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: emptyAccounts, loading: false }),
}))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    fetchApi: vi.fn(async () => ({ success: true, data: [] })),
    api: {
      ...actual.api,
      folders: { ...actual.api.folders, list: mocks.foldersList },
      templates: { ...actual.api.templates, list: mocks.templatesList },
    },
  }
})

import TemplatesListV8 from '@/v8/templates/list'

const HERE = dirname(fileURLToPath(import.meta.url))
// 列幅変数とwhite-space: nowrapはhappy-domで計算できないためCSSを直接検査する。
const CSS = readFileSync(join(HERE, '../../v8/templates/list.module.css'), 'utf8')

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('テンプレート一覧の更新列', () => {
  it('更新列はcolgroupで列幅を持ち、日付を1行で収める', async () => {
    mocks.foldersList.mockResolvedValue({ success: true, data: [] })
    mocks.templatesList.mockResolvedValue({
      success: true,
      data: [{
        id: 't-1', name: '見本テンプレ', title: '見本テンプレ', messageType: 'text', messageContent: 'こんにちは', type: 'text', content: { text: 'こんにちは' },
        folderId: null, updatedAt: '2026-10-02T00:00:00Z', createdAt: '2026-10-01T00:00:00Z',
      }],
    })
    const { container } = render(React.createElement(TemplatesListV8))
    expect(await screen.findByText('見本テンプレ')).toBeTruthy()
    expect(container.querySelectorAll('colgroup col').length).toBeGreaterThanOrEqual(4)
    const currentCss = readFileSync(join(HERE, '../../v8/templates/list.module.css'), 'utf8')
    expect(currentCss).toMatch(/\.colUpdated\s*\{[^}]*width: var\(--tpl-tl-col-updated\)/s)
    expect(CSS).toMatch(/\.cellPlain \{[^}]*white-space: nowrap/)
  })
})
