import { favoriteFiltersMenu } from '@/test-utils/favorite-filters'
// @vitest-environment happy-dom
/*
 * 板  運営お問い合わせの絵合わせ（V8）。
 * - 頭：チケット作成
 * - 左：チケットを探す、状態・優先度・並びの選ぶ欄、
 *   優先度：すべて、並び替え：優先度、状態と優先度は横並び
 * - 右：契約先を開く・その他、返信欄にテンプレート引用、足元に返信する
 * - 数のカード・上の段切り替えは V8 では出さない
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import OpsSupportPage from './page'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }))
vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(), usePathname: () => '/ops/support' }))

const ticket = {
  id: 't1', ticketNo: 1042, ticketLabel: '#1042', tenantId: 'tenant-a', tenantName: '然-NEN-本部',
  tenantPlanKey: 'standard', tenantPlanStatus: 'active', tenantStatus: 'active',
  staffId: 's1', staffName: '見本 18', staffRole: 'owner', staffEmailRegistered: true,
  kind: 'bug', kindLabel: '不具合', subject: 'LINE の Webhook が遅れる', subjectAuto: false,
  body: '9/30 の朝から、予約が入った知らせが 5〜10 分遅れて届きます。', attachments: [],
  stage: 'in_progress', stageLabel: '対応中', priority: 'high', priorityLabel: '高', channel: 'line', channelLabel: 'LINE',
  assigneeStaffId: null, replyCount: 0, firstRepliedAt: null, lastMessageAt: new Date().toISOString(), resolvedAt: null, closedAt: null,
  createdAt: '2026-09-30T11:00:00.000+09:00', updatedAt: '2026-09-30T11:00:00.000+09:00',
}

function respond(url: string) {
  const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } })
  if (url.endsWith('/api/ops/support/summary')) {
    return json({ success: true, data: { byStage: { all: 5, new: 2, in_progress: 3, waiting: 1, resolved: 12, closed: 40 }, kpis: null } })
  }
  if (url.includes('/api/ops/support/tickets?')) return json({ success: true, data: [ticket], total: 5 })
  if (url.endsWith('/api/ops/support/tickets/t1')) {
    return json({
      success: true,
      data: {
        ticket,
        tenant: { accountCount: 4, staffCount: 6, staffWithLine: 5, pastTickets: 12, pastOpen: 0 },
        messages: [],
        draft: null,
      },
    })
  }
  // 書ける運営メンバー（閲覧のみなら起票・返信の操作を出さない）。
  if (url.endsWith('/api/ops/me')) return json({ success: true, data: { id: 'ops-1', readOnly: false } })
  return json({ success: false, error: 'unexpected' }, 404)
}

let host: HTMLDivElement
let root: Root

function text(): string {
  return host.textContent ?? ''
}

async function settle(turns = 8) {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => { await Promise.resolve() })
  }
}

beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => respond(String(input))))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  delete document.documentElement.dataset.theme
  vi.unstubAllGlobals()
})

describe('P0jhqO お問い合わせの絵合わせ', () => {
  it('頭・左・右・足元が絵どおり', async () => {
    await act(async () => { root.render(<OpsSupportPage />) })
    await settle()
    const body = text()
    // 頭
    expect(body).toContain('チケット作成')
    // ：細い列に札を並べず、状態の選択で同じ取得口へ届く。
    expect(host.querySelector('[aria-label^="よく使う絞り込み"]')).not.toBeNull()
    const state = host.querySelector<HTMLButtonElement>('button[aria-label^="よく使う絞り込み"]')!
    expect(state.textContent).toContain('よく使う絞り込み')
    await act(async () => { state.click() })
    await settle()
    const waiting = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent?.includes('確認待ち'))!
    expect(waiting).toBeTruthy()
    await act(async () => { waiting.click() })
    await settle()
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('stage=waiting'))).toBe(true)
    expect(favoriteFiltersMenu().textContent).toContain('優先度')
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label^="よく使う絞り込み"]')!.click() })
    const sort = host.querySelector<HTMLButtonElement>('button[aria-label="並び"]')!
    expect(sort).toBeTruthy()
    await act(async () => { sort.click() })
    await settle()
    const newest = [...document.querySelectorAll<HTMLButtonElement>('[role="option"] button')].find(button => button.textContent?.includes('新しい順'))!
    expect(newest).toBeTruthy()
    await act(async () => { newest.click() })
    await settle()
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('sort=newest'))).toBe(true)
    // 行
    expect(body).toContain('#1042')
    expect(body).toContain('然-NEN-本部')
    expect(host.querySelector('[class*="badges"]')?.textContent).toContain('対応中高')
    // 右
    expect(body).toContain('契約先を開く')
    expect(host.querySelector('button[aria-label="その他の操作"]')).toBeTruthy()
    // 足元
    for (const action of ['テンプレート引用', '下書き保存', '返信する']) {
      expect(body).toContain(action)
    }
    expect(body).not.toContain('AIで下書き')
    expect(body).not.toContain('ナレッジ')
    expect(body).not.toContain('返信は管理画面のお問い合わせ履歴に載り')
    // V8 では出さない塊
    expect(body).not.toContain('未対応のチケット')
    expect(body).not.toContain('解決率')
  })
})
