// @vitest-environment happy-dom
/*
 * 1204-1205 A37・A35：機能設定（飲食店スタイル）の行。
 *  - デリバリー受注：「準備中」の札つきで灰色・スイッチはオフのまま押せない・数に入れない・「すべてオン」でもオンにならない。
 *  - 友だち追加URL：「配信」の「友だち追加時」のすぐ下に「消せない」の印つきで並ぶ。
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

describe('機能設定（飲食店）：準備中の行と消せない行', () => {
  it('デリバリー受注は準備中のまま灰色で残り、オンにできず、数にも入らない', async () => {
    await act(async () => { root.render(<FeatureSettingsScreen />) })
    await flush()
    const card = await openGroup('店舗運営')
    const row = [...card.querySelectorAll('li')].find((item) => item.textContent?.includes('デリバリー受注'))!
    expect(row.hasAttribute('data-preparing')).toBe(true)
    expect(row.textContent).toContain('準備中')

    const toggle = within(row).getByRole('switch')
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(toggle.getAttribute('aria-disabled')).toBe('true')
    // 理由は焦点・マウスで出る吹き出しと、読み上げ用の説明の両方に入る。
    const describedBy = (toggle.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)
    expect(describedBy.map((id) => document.getElementById(id)?.textContent)).toContain('準備中のため、まだ使えません')
    await act(async () => { fireEvent.focus(toggle) })
    expect(document.body.textContent).toContain('準備中のため、まだ使えません')
    await act(async () => { fireEvent.blur(toggle) })

    // 押しても変わらず、保存の帯（下書き）も出ない。
    await act(async () => { fireEvent.click(toggle) })
    expect(within(row).getByRole('switch').getAttribute('aria-checked')).toBe('false')
    expect(within(host).queryByRole('button', { name: '機能設定を保存' })).toBeNull()
    // お気に入りの星も押せない。
    expect((row.querySelector('[data-part="favorite-star"]') as HTMLButtonElement).disabled).toBe(true)

    // 数は Googleビジネス・LINE来店フォローの2件だけ。
    expect(card.textContent).toContain('2 件中 2 件オン')
    // 「すべてオフ」→「すべてオン」でも、デリバリー受注はオフのまま。
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: /すべてオフ/ })) })
    await act(async () => { fireEvent.click(within(screen.getByRole('dialog', { name: 'この区分をすべてオフにしますか？' })).getByRole('button', { name: '下書きをオフにする' })) })
    expect(card.textContent).toContain('2 件中 0 件オン')
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: /すべてオン/ })) })
    expect(card.textContent).toContain('2 件中 2 件オン')
    expect(within(row).getByRole('switch').getAttribute('aria-checked')).toBe('false')
  })

  it('友だち追加URLは「配信」の友だち追加時のすぐ下に、消せない印つきで並ぶ', async () => {
    await act(async () => { root.render(<FeatureSettingsScreen />) })
    await flush()
    const card = await openGroup('配信')
    const names = [...card.querySelectorAll('li')].map((item) => item.querySelector('span')?.textContent)
    expect(names.indexOf('友だち追加URL')).toBe(names.indexOf('友だち追加時') + 1)
    const row = [...card.querySelectorAll('li')].find((item) => item.textContent?.includes('友だち追加URL'))!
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
