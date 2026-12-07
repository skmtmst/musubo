// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MENU_SECTIONS } from '@/lib/menu'
import FriendTrendTable from '../dashboard/friend-trend-table'

const mocks = vi.hoisted(() => ({
  fetchJson: vi.fn(),
}))

const stableRouter = { push: vi.fn(), replace: vi.fn() }
vi.mock('next/navigation', () => ({ useRouter: () => stableRouter, usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))
vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    fetchApi: mocks.fetchJson,
  }
})

import PendingInboxCard from '../support/pending-inbox-card'

const frame = readFileSync(join(__dirname, '..', 'shared', 'data-table.module.css'), 'utf8')

const TREND_SAMPLE = [
  { date: '2026-09-27', added: 5, blocked: 1, active: 100, estimated: false },
  { date: '2026-09-20', added: 3, blocked: 0, active: 95, estimated: true },
]
const ALL_ESTIMATED_SAMPLE = [
  { date: '2026-09-27', added: 5, blocked: 1, active: 100, estimated: true },
  { date: '2026-09-20', added: 3, blocked: 0, active: 95, estimated: true },
]

beforeEach(() => {
  mocks.fetchJson.mockResolvedValue({
    success: true,
    data: {
      summary: { total: 25, line: 20, email: 5, emailUnread: 5, oldestWaitMinutes: 15 },
      items: [
        { id: 'line:f-1', channel: 'line', customerName: '山田太郎', preview: 'こんにちは', lastIncomingAt: '2026-10-01T00:00:00Z' },
        { id: 'email:th-9', channel: 'email', customerName: '佐藤花子', preview: 'お問い合わせ', lastIncomingAt: '2026-10-01T00:00:00Z' },
      ],
    },
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('管理画面の共通レイアウト・推移表・受信一覧・メニュー契約', () => {
  it('対応が必要な受信は4列とページ送りを持ち、LINEとメールをそれぞれの受信箱URLへリンクする', async () => {
    render(React.createElement(PendingInboxCard))
    expect((await screen.findAllByText('山田太郎')).length).toBeGreaterThan(0)
    for (const label of ['お名前', '内容', '待ち時間', '状態']) {
      expect(document.body.textContent).toContain(label)
    }
    expect(document.body.textContent).not.toContain('一括で確認済みにする')
    expect(document.body.textContent).not.toContain('すべて選択')
    expect(document.querySelector('a[href*="/chats?friend=f-1"]')).not.toBeNull()
    expect(document.querySelector('a[href*="/chats?channel=email&thread=th-9"]')).not.toBeNull()
    const nextBtn = screen.getByRole('button', { name: '次のページ' })
    fireEvent.click(nextBtn)
    await waitFor(() => {
      expect(mocks.fetchJson).toHaveBeenCalledWith('/api/support/inbox?status=open&limit=5&offset=5')
    })
  })

  it('友だち推移表は見出し5列にnowrapと日付ヘルプ1つだけを持ち、行内にボタンを置かない', () => {
    const { container } = render(React.createElement(FriendTrendTable, { trend: TREND_SAMPLE }))
    const headers = Array.from(container.querySelectorAll('thead th'))
    expect(headers).toHaveLength(5)
    for (const th of headers) expect(th.className).toContain('whitespace-nowrap')
    for (const label of ['日付', '前日比', '登録', 'ブロック', '有効友だち']) {
      expect(container.querySelector('thead')?.textContent).toContain(label)
    }
    expect(container.querySelectorAll('thead button')).toHaveLength(1)
    expect(screen.getByRole('button', { name: '日付の推定値の説明' })).toBeTruthy()
    expect(container.querySelectorAll('tbody button')).toHaveLength(0)
    expect(container.querySelector('tbody')?.textContent).toContain('推定')
    // 横スクロールは happy-dom で実測できないため共通テーブルCSSを確認する。
    expect(frame).toContain('overflow-x: auto')

    cleanup()
    const allEst = render(React.createElement(FriendTrendTable, { trend: ALL_ESTIMATED_SAMPLE }))
    expect(allEst.container.querySelectorAll('tbody button')).toHaveLength(0)
    expect(allEst.container.querySelector('tbody')?.textContent).not.toContain('推定')
  })

  it('店舗運用メニューに必要な項目がすべて含まれる', () => {
    const labels = new Set(MENU_SECTIONS.flatMap((section) => [section.label, ...section.items.map((item) => item.label)]))
    for (const label of ['コンバージョン', '専用機能', 'NEN配信', '写真審査', 'EC連携']) {
      // 「写真審査」は「投稿」へ改名済みのため、どちらかが存在することを確認
      if (label === '写真審査') expect(labels.has('投稿') || labels.has('写真審査')).toBe(true)
      else expect(labels.has(label)).toBe(true)
    }
  })
})
