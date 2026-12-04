// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const stableRouter = { push: vi.fn(), replace: vi.fn() }
const stableParams = new URLSearchParams()

vi.mock('next/navigation', () => ({
  useRouter: () => stableRouter,
  useSearchParams: () => stableParams,
  usePathname: () => '/tags/marks/new',
}))
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: React.ReactNode }) =>
    React.createElement('a', { href }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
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
    api: {
      ...actual.api,
      supportMarks: {
        ...actual.api.supportMarks,
        list: vi.fn(async () => ({ success: true, data: [] })),
        automationRules: vi.fn(async () => ({ success: true, data: [] })),
      },
    },
  }
})

import MarkEditor from '@/v8/tags/mark-editor'

// 狭い幅のmin-width・flex-direction・text-overflowはhappy-domで計算できないためCSSを直接検査する。
const CSS = readFileSync(join(__dirname, '..', '..', '..', 'v8', 'tags', 'create.module.css'), 'utf8')
const EDITOR_SRC = readFileSync(join(__dirname, '..', '..', '..', 'v8', 'tags', 'mark-editor.tsx'), 'utf8')

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

describe('対応マーク作成の狭幅はみ出し防止', () => {
  it('入力・説明・自動ルールのきっかけ欄を共通Selectで縦配置し、狭幅CSSを保つ', async () => {
    expect(EDITOR_SRC).not.toContain('<select')
    expect(EDITOR_SRC).not.toContain('items-center justify-between gap-3 border-t border-hairline')

    const { container } = render(React.createElement(MarkEditor))
    expect(await screen.findByText(/最初から付けるマークは1つだけ選べます/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /きまりを作る/ }))
    expect(await screen.findByRole('button', { name: 'きっかけ' })).toBeTruthy()
    expect(container.querySelector('select')).toBeNull()
    expect(document.body.textContent).toContain('→ 「要確認」に変える')

    expect(CSS).toMatch(/\.input\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*0;/)
    expect(CSS).toMatch(/\.colorField\s*\{[^}]*min-width:\s*0;/)
    expect(CSS).toMatch(/\.ruleForm\s*\{[^}]*flex-direction:\s*column;/)
    expect(CSS).toMatch(/\.ruleWhen\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/)
  })
})
