// @vitest-environment happy-dom
/*
 * 1204-1205 A37・A35：機能設定（飲食店スタイル）の行。
 *  - デリバリー受注：まだ使わないので出さない。保存する並びには残す（サーバーは項目の過不足を断る）。
 *  - 友だち追加URL：「配信」の「友だち追加URLの決まり」のすぐ下に「消せない」の印つきで並ぶ。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, within } from '@testing-library/react'
import { restaurantDefaultFeatures } from '@line-crm/shared'
import { clearFeatureSettingsCache } from '@/lib/feature-settings-cache'

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: React.ReactNode }) => <a href={href}>{children}</a>,
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/settings' }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', loading: false }) }))

const { default: FeatureSettingsScreen } = await import('./screen')

const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const sent: Array<Record<string, unknown>> = []
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  sent.length = 0
  clearFeatureSettingsCache()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input)
    if (path.includes('/api/staff/me')) return response({ success: true, data: { id: 'staff-1', role: 'owner', permissionKeys: [] } })
    if (path.includes('/api/dashboard/style')) return response({ success: true, data: { style: 'restaurant', styleSelected: true } })
    if (path.includes('/api/settings/features')) {
      if (init?.method === 'PUT' || init?.method === 'POST') sent.push(JSON.parse(String(init.body)))
      // いまの店と同じ保存：デリバリー受注は隠していない（＝オンの保存）。友だち追加URLはサーバーがいつもオンで返す。
      return response({ success: true, data: { features: { ...restaurantDefaultFeatures(), inflow_tracking: true }, sidebarItemOrder: {}, favoriteItemIds: [], restaurantHiddenItemIds: [], specializedFeatureKeys: [], version: 3 } })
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
})

async function flush() {
  for (let i = 0; i < 20; i++) {
    await act(async () => { await Promise.resolve(); await new Promise<void>((resolve) => setTimeout(resolve, 0)) })
  }
}

async function openGroup(name: string) {
  // スタイル（飲食店）の読み込みが終わると、飲食店の区分（店舗運営など）に並び替わる。
  await vi.waitFor(async () => { await flush(); expect(within(host).getByRole('region', { name: '店舗運営' })).toBeTruthy() }, { timeout: 5000 })
  const card = within(host).getByRole('region', { name })
  const open = within(card).queryByRole('button', { name: `${name}を開く` })
  if (open) await act(async () => { fireEvent.click(open) })
  return within(host).getByRole('region', { name })
}

describe('機能設定（飲食店）：出さない行と消せない行', () => {
  it('デリバリー受注は出さない。数はGoogleビジネス・LINE来店フォローの2件のまま', async () => {
    await act(async () => { root.render(<FeatureSettingsScreen />) })
    await flush()
    const card = await openGroup('店舗運営')
    expect(host.textContent).not.toContain('デリバリー')
    expect(card.textContent).toContain('2 件中 2 件オン')
    // 「すべてオフ」→「すべてオン」も今までどおり動く。
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: /すべてオフ/ })) })
    await act(async () => { fireEvent.click(within(screen.getByRole('dialog', { name: 'この区分をすべてオフにしますか？' })).getByRole('button', { name: '下書きをオフにする' })) })
    expect(card.textContent).toContain('2 件中 0 件オン')
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: /すべてオン/ })) })
    expect(card.textContent).toContain('2 件中 2 件オン')
  })

  it('友だち追加URLは「配信」の友だち追加URLの決まりのすぐ下に、消せない印つきで並ぶ', async () => {
    await act(async () => { root.render(<FeatureSettingsScreen />) })
    await flush()
    const card = await openGroup('配信')
    const names = [...card.querySelectorAll('li')].map((item) => item.querySelector('span')?.textContent)
    expect(names.indexOf('友だち追加URL')).toBe(names.indexOf('友だち追加URLの決まり') + 1)
    const row = [...card.querySelectorAll('li')].find((item) => item.querySelector('span')?.textContent === '友だち追加URL')!
    expect(row.textContent).toContain('削除できない')
    expect(within(row).queryByRole('switch')).toBeNull()
    // 「すべてオフ」にしても、この行は消せないまま残る。
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: /すべてオフ/ })) })
    await act(async () => { fireEvent.click(within(screen.getByRole('dialog', { name: 'この区分をすべてオフにしますか？' })).getByRole('button', { name: '下書きをオフにする' })) })
    expect(row.textContent).toContain('削除できない')
    // 成果と分析には出さない（2か所に出さない）。
    const results = await openGroup('成果と分析')
    expect(results.textContent).not.toContain('友だち追加URL')
    expect(host.textContent).not.toContain('流入と計測')
  })
})
