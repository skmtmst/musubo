// @vitest-environment happy-dom
import React from 'react'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { join } from 'node:path'
import ts from 'typescript'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readDesignImpactBaseline } from '../../../scripts/design-impact-baseline.mjs'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const mocks = vi.hoisted(() => ({
  offersList: vi.fn(),
  accountsList: vi.fn(),
  tagsList: vi.fn(),
  scenariosList: vi.fn(),
  approvalsList: vi.fn(),
  foldersList: vi.fn(),
  friendsList: vi.fn(),
  affiliateCreate: vi.fn(),
}))

const stableRouter = { push: vi.fn(), replace: vi.fn() }
const stableParams = new URLSearchParams()
const stableRole = verifiedStaffRole('owner')
const stableAccount = { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => stableParams,
  usePathname: () => '/affiliates/new',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => stableRole,
  canManageRole: () => true,
}))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: { ...actual.api.lineAccounts, list: mocks.accountsList },
      tags: { ...actual.api.tags, list: mocks.tagsList },
      scenarios: { ...actual.api.scenarios, list: mocks.scenariosList },
      folders: { ...actual.api.folders, list: mocks.foldersList },
      friends: { ...actual.api.friends, list: mocks.friendsList },
      affiliateOffers: { ...actual.api.affiliateOffers, list: mocks.offersList },
      affiliates: {
        ...actual.api.affiliates,
        create: mocks.affiliateCreate,
        conversionApprovals: { ...actual.api.affiliates.conversionApprovals, list: mocks.approvalsList },
      },
    },
  }
})

import CreateAffiliateV8 from '@/v8/affiliates/create'
import OffersTab from '@/v8/affiliates/offers'

const SRC = join(__dirname, '..', '..')
const targets = readDesignImpactBaseline().buttonMigrationTargets
const sources = Object.fromEntries(
  targets.map((path) => [path, readFileSync(join(SRC, path), 'utf8')]),
)

function buttonOpenings(path: string, source: string): string[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const openings: string[] = []
  const walk = (node: ts.Node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      node.tagName.getText(file) === 'Button'
    ) {
      openings.push(node.getText(file))
    }
    ts.forEachChild(node, walk)
  }
  walk(file)
  return openings
}

beforeEach(() => {
  mocks.offersList.mockResolvedValue({ success: true, data: [] })
  mocks.accountsList.mockResolvedValue({ success: true, data: [{ id: 'acc-1', name: '本店' }] })
  mocks.tagsList.mockResolvedValue({ success: true, data: [] })
  mocks.scenariosList.mockResolvedValue({ success: true, data: [] })
  mocks.approvalsList.mockResolvedValue({ success: true, data: { items: [], total: 0 } })
  mocks.foldersList.mockResolvedValue({ success: true, data: [] })
  mocks.friendsList.mockResolvedValue({ success: true, data: { items: [], total: 0 } })
  mocks.affiliateCreate.mockResolvedValue({ success: true, data: { id: 'aff-1', code: 'CODE1' } })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('標準ボタンの共通化契約', () => {
  it('登録ルートは共通Buttonを使い、variantと同値の装飾クラスを重ねない', () => {
    const duplicatesByVariant: Record<string, RegExp> = {
      primary: /\b(?:bg-accent-deep|text-on-accent|hover:brightness-92)\b/,
      secondary: /\b(?:border-hairline|bg-canvas|hover:bg-canvas-sunken)\b/,
      danger: /\b(?:bg-danger|text-on-accent)\b/,
      ghost: /\bhover:bg-canvas-sunken\b/,
    }

    let primaryCount = 0
    for (const [path, source] of Object.entries(sources)) {
      const openings = buttonOpenings(path, source)
      expect(openings.length, `${path} に共通Buttonの利用箇所が無い`).toBeGreaterThan(0)
      for (const opening of openings) {
        if (opening.includes('variant="primary"')) primaryCount += 1
        const cls = /className="([^"]*)"/.exec(opening)?.[1]
        if (!cls) continue
        const variant = /variant="([^"]+)"/.exec(opening)?.[1] ?? 'secondary'
        expect(cls, `${path} が共通Buttonの丸みを重ねている`).not.toMatch(/\brounded-control\b/)
        const duplicates = duplicatesByVariant[variant]
        if (duplicates) {
          expect(cls, `${path} が共通Buttonへ variant と同値の指定を重ねている`).not.toMatch(duplicates)
        }
      }
    }
    expect(primaryCount).toBeGreaterThan(0)
  })

  it('アフィリエイター作成はキャンセルで一覧へ戻り、入力後に作成APIを呼ぶ', async () => {
    const { container } = render(React.createElement(CreateAffiliateV8))
    expect(container.querySelector('a[href="/affiliates"]')?.textContent).toContain('キャンセル')
    const nameInput = screen.getByRole('textbox', { name: /名前/ })
    fireEvent.change(nameInput, { target: { value: 'テスト紹介者' } })
    const submitBtn = screen.getAllByRole('button').find((b) => /登録して|作成して|保存/.test(b.textContent ?? ''))
    expect(submitBtn).toBeTruthy()
    fireEvent.click(submitBtn!)
    await waitFor(() => expect(mocks.affiliateCreate).toHaveBeenCalled())
  })

  it('案件タブは作成操作から案件フォームの窓を開ける', async () => {
    render(React.createElement(OffersTab))
    const addBtn = (await screen.findAllByRole('button', { name: /案件を作る/ }))[0]
    fireEvent.click(addBtn)
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })
})
