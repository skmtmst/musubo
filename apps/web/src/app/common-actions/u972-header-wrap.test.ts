// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/use-manual-href', () => ({ useManualHref: () => null }))
vi.mock('@/v8/automations/shell', async (orig) => ({
  ...(await orig<typeof import('@/v8/automations/shell')>()),
  useAutomationManage: () => true,
  useAutomationRunManage: () => ({ canExport: true }),
  useAutomationTabCounts: () => ({ rules: 0, commonActions: 1, runs: 0 }),
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      commonActions: {
        ...actual.api.commonActions,
        list: vi.fn().mockResolvedValue({ success: true, data: [], summary: { total: 0 }, pagination: { total: 0 } }),
        csvUrl: vi.fn().mockReturnValue('/export.csv'),
      },
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [], unfiledCount: 0 }) },
    },
  }
})

import CommonActions from '@/v8/automations/common-actions'

// happy-dom ではCSSの省略表示（min-width: 0 / text-overflow: ellipsis）を計測できないためCSSのみ静的確認を残す。
const CSS = readFileSync(resolve(__dirname, '../../v8/automations/common-actions.module.css'), 'utf8')

beforeEach(() => {
  window.history.replaceState({}, '', '/common-actions')
  window.dispatchEvent(new PopStateEvent('popstate'))
})

afterEach(cleanup)

describe('共通アクション一覧の共通枠と省略表示', () => {
  it('共通のListPageとAutomationTabsを使い、旧手書きヘッダ・タブ属性を出さずCSS省略設定を持つ', async () => {
    const { container } = render(React.createElement(CommonActions))
    await screen.findByText('まだ、共通アクションはありません')

    expect(container.querySelector('[data-page-template="list"]')).not.toBeNull()
    expect(screen.getByRole('tablist', { name: 'オートメーションの種類' })).toBeTruthy()
    expect(container.querySelector('[data-page-header-wrap]')).toBeNull()
    expect(container.querySelector('[data-tabs-row]')).toBeNull()
    expect(CSS).toContain('min-width: 0')
    expect(CSS).toContain('text-overflow: ellipsis')
  })
})
