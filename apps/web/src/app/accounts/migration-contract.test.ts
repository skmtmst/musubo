// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UidMigrationDetail } from '@/lib/api'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const fx = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string }>,
  runs: [] as Array<Record<string, unknown>>,
  items: [] as Array<Record<string, unknown>>,
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams('tab=migration'),
  usePathname: () => '/accounts',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => ({
  ...(await import('@/test-utils/page-chrome-mock')).pageChromeMock(),
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))

import { parseUidCsv, runStatusView, splitUidCsvLine } from './migration'
import AccountMigration from './migration'
import { FRIENDS_MERGED_TABS } from '@/v8/friends/friends-tabs'

// happy-dom ではCSSモジュールのグリッド列定義・gap値を計測できないためCSSのみ静的確認を残す。
const CSS = readFileSync(resolve(__dirname, '../friends/friends-v8.module.css'), 'utf8')

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.calls = []
  fx.runs = [{
    id: 'run-1', fromAccountId: 'acc-1', toAccountId: 'acc-2', purpose: '移行A',
    sourceKind: 'csv', sourceFilename: 'map.csv', status: 'review', dryRunRevision: 1,
    counts: { total: 25, auto: 0, review: 25, unmatched: 1, conflict: 0, applied: 0, failed: 0 },
    createdBy: 'owner-1', approvedBy: null, createdAt: '2026-12-01T00:00:00Z',
    reviewedAt: '2026-12-01T01:00:00Z', executedAt: null, completedAt: null,
    rolledBackAt: null, failureReason: null, rollbackable: false,
  }]
  fx.items = Array.from({ length: 25 }, (_, i) => ({
    id: `item-${i + 1}`,
    oldUid: `U-old-${i + 1}`,
    newUid: i === 0 ? null : `U-new-${i + 1}`,
    candidateName: `移行友だち${i + 1}`,
    evidenceType: 'operator_csv',
    classification: i === 0 ? 'unmatched' : 'review',
    conflictReason: null,
    decision: 'pending',
    result: 'pending',
    errorMessage: null,
  }))
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : String(input)
    const url = new URL(raw.startsWith('http') ? raw : `http://worker.test${raw}`)
    const method = (init?.method ?? 'GET').toUpperCase()
    fx.calls.push({ path: url.pathname, method })
    if (url.pathname === '/api/staff/me') return json({ success: true, data: { id: 'owner-1', role: 'owner' } })
    if (url.pathname === '/api/line-accounts') return json({ success: true, data: [{ id: 'acc-1', name: '旧アカウント' }, { id: 'acc-2', name: '新アカウント' }] })
    if (url.pathname === '/api/friends/migrations') return json({ success: true, data: fx.runs })
    if (url.pathname === '/api/friends/migrations/run-1') {
      const offset = Number(url.searchParams.get('offset') ?? '0')
      const limit = Number(url.searchParams.get('limit') ?? '20')
      return json({
        success: true,
        data: {
          ...fx.runs[0],
          items: fx.items.slice(offset, offset + limit),
          itemTotal: fx.items.length,
          itemLimit: limit,
          itemOffset: offset,
          unresolved: 25,
          decisionCounts: { pending: 25, link: 0, create: 0, exclude: 0 },
        },
      })
    }
    return json({ success: true, data: [] })
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('UID移行のCSV読込・状態表示・画面操作', () => {
  it('引用符・列ずれ・必須列欠落を正しく処理する', () => {
    expect(splitUidCsvLine('U1,"山田,太郎",x')).toEqual(['U1', '山田,太郎', 'x'])
    expect(splitUidCsvLine('U1,"山田 ""T"" 太郎",x')).toEqual(['U1', '山田 "T" 太郎', 'x'])
    expect(splitUidCsvLine('U1,"山田,太郎')).toBeNull()
    expect(parseUidCsv('old_uid,new_uid\n"old,1","new,1"\nold-2,new-2')).toEqual([
      { oldUid: 'old,1', newUid: 'new,1', evidenceType: 'operator_csv' },
      { oldUid: 'old-2', newUid: 'new-2', evidenceType: 'operator_csv' },
    ])
    expect(parseUidCsv('old_uid,new_uid\nold-1,new-1,余分\nold-2')).toEqual([])
    expect(parseUidCsv('foo,bar\nold-1,new-1')).toEqual([])
  })

  it('説明文とバッジは run.status で決め、完了履歴へ未変更と言わない', () => {
    const run = (status: UidMigrationDetail['status'], applied = 0, failed = 0) => ({
      status, counts: { total: applied + failed, auto: 0, review: 0, unmatched: 0, conflict: 0, applied, failed },
    }) as UidMigrationDetail
    expect(runStatusView(run('completed'), 0)).toMatchObject({
      description: '本移行と照合が完了しています。必要な場合はこの履歴から切り戻せます。',
      badgeLabel: '本移行済み',
    })
    expect(runStatusView(run('rolled_back'), 0).description).toBe('切り戻し済みです。反映した内容は移行前の状態へ戻しています。')
    expect(runStatusView(run('failed', 1, 1), 0).badgeLabel).toBe('一部失敗')
    expect(runStatusView(run('failed', 0, 1), 0).description).toBe('本移行は失敗しました。実データは変更されていません。')
    expect(runStatusView(run('review'), 2)).toMatchObject({ description: '実データはまだ変更していません。', badgeLabel: '要確認 2件' })
  })

  it('友だち主タブの正本は4項目を同じ順で定義し、UID移行は /accounts?tab=migration へ行く', () => {
    expect(FRIENDS_MERGED_TABS.map((tab) => tab.key)).toEqual(['list', 'duplicates', 'merged', 'uid-migration'])
    expect(FRIENDS_MERGED_TABS.find((tab) => tab.key === 'uid-migration')?.href).toBe('/accounts?tab=migration')
  })

  it('実描画で21件目以降のページ送り・行詳細の非保存・履歴アンカー不在・タブ正本を守る', async () => {
    const { container } = render(React.createElement(AccountMigration))
    await screen.findByText('移行友だち1')

    expect(container.querySelector('a[href="#migration-history"]')).toBeNull()
    expect(container.querySelector('[aria-label="友だち画面"]')).toBeNull()
    expect(container.textContent).not.toContain('移行内容を確認')
    expect(container.textContent).not.toContain('対応表を確定して次へ')

    // 2ページ目へ送ると21件目以降も表示できる
    const nextBtn = screen.getByRole('button', { name: '2ページ目へ' })
    fireEvent.click(nextBtn)
    await screen.findByText('移行友だち21')

    // 行の操作ボタンを押してもPATCH保存は走らない
    const row21 = screen.getByText('移行友だち21').closest('tr') as HTMLElement
    const rowBtn = row21.querySelector('button') as HTMLButtonElement
    expect(rowBtn).not.toBeNull()
    fireEvent.click(rowBtn)
    await waitFor(() => {
      expect(fx.calls.some((c) => c.method === 'PATCH' || c.method === 'POST')).toBe(false)
    })
  })

  it('2欄のグリッドとカード間隔のCSS規則を保つ', () => {
    expect(CSS).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))')
    expect(CSS).toMatch(/\.board\s*\{[^}]*gap: 16px/s)
    expect(CSS).toMatch(/\.section\s*\{[^}]*gap: 12px/s)
  })
})
