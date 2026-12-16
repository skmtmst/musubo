// @vitest-environment happy-dom
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import KpiCard from './kpi-card'

const mocks = vi.hoisted(() => ({
  listStatsGet: vi.fn(),
  friendStatsGet: vi.fn(),
}))

const stableAccount = { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }

vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    api: {
      ...actual.api,
      listStats: { ...actual.api.listStats, get: mocks.listStatsGet },
      friendStats: { ...actual.api.friendStats, get: mocks.friendStatsGet },
    },
  }
})

import ListKpis from './list-kpis'
import FriendKpis from '../friends/friend-kpis'

const SRC = join(__dirname, '..', '..')
const readSource = (path: string) => readFileSync(join(SRC, path), 'utf8')

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('KpiCardへの一本化契約', () => {
  it('数のカードは現在のV8へ固定し、数の整形と行き先を保つ', () => {
    const html = renderToStaticMarkup(
      <KpiCard
        title="成果"
        value={1234}
        unit="件"
        detail="過去28日"
        action={{ label: '確認', href: '/conversions' }}
      />,
    )

    expect(html).toContain('data-design-version="v8"')
    expect(html.replace(/<[^>]*>/g, '')).toContain('1,234件')
    expect(html).toContain('href="/conversions"')
  })

  it('配信告知も現在のV8のカードで数と単位を表示する', () => {
    const html = renderToStaticMarkup(
      <KpiCard title="今週の配信" value={3} unit="通" detail="過去7日" />,
    )

    expect(html).toContain('data-design-version="v8"')
    expect(html.replace(/<[^>]*>/g, '')).toContain('3通')
  })

  it('ListKpisとFriendKpisは共通KpiCardを描画し、旧カードの影・角丸・旧名を残さない', async () => {
    mocks.listStatsGet.mockResolvedValue({ success: true, data: {} })
    mocks.friendStatsGet.mockResolvedValue({
      success: true,
      data: {
        total: 100, active: 80, activeLastMonth: 70, activeMonthDelta: 10,
        blockedByThem: 12, hiddenByUs: 8, unanswered: 3, resolved: 50,
        addedThisMonth: 15, addedLastMonth: 10,
      },
    })
    const listView = render(<ListKpis accountId="acc-1" build={() => [{ title: '総数', value: 10, unit: '件', detail: '説明' }]} />)
    await waitFor(() => expect(listView.container.querySelectorAll('[data-design-version="v8"]').length).toBeGreaterThan(0))
    cleanup()

    const friendView = render(<FriendKpis />)
    await waitFor(() => expect(friendView.container.querySelectorAll('[data-design-version="v8"]').length).toBeGreaterThan(0))

    const files = [
      'components/friends/friend-kpis.tsx',
      'components/shared/list-kpis.tsx',
      'v8/friends/merged/merged.tsx',
    ]
    for (const file of files) {
      const source = readSource(file)
      expect(source, `${file} に旧カードの影が残っている`).not.toContain('shadow-[')
      expect(source, `${file} に旧カードの任意角丸が残っている`).not.toContain('rounded-[')
      expect(source, `${file} に旧名が残っている`).not.toContain('SummaryCard')
    }
    expect(readSource('components/shared/kpi-card.tsx')).not.toMatch(/function SummaryCard/)
  })
})
