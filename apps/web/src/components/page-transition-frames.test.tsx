// @vitest-environment happy-dom
/* ページを移る間の途中の表示を順に記録し、行き先と違う題・型・空白が1度も出ないことを見る。 */
import { readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import React, { startTransition, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ entry: vi.fn(), replace: vi.fn(), pathname: '/broadcasts' }))
vi.mock('next/navigation', async () => {
  const router = { replace: mocks.replace, push: vi.fn() }
  return { ...(await import('@/test-utils/navigation-mock')).navigationMock(), usePathname: () => mocks.pathname, useRouter: () => router }
})
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({
  loading: false, selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1' }], error: null, refreshing: false, refreshAccounts: vi.fn(),
}) }))
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), api: { lineAccounts: { accountEntry: mocks.entry } } }))

import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { ROUTE_PENDING_LAYOUTS, ROUTE_PENDING_SHAPES, routePendingForPath } from '@/lib/route-pending'
import ListState from './shared/list-state'
import { Tr } from './shared/table'
import { PageChromeProvider, usePageChrome, usePageCrumbs, useSettingsNavInline } from './shell/page-chrome'
import StoreSelectionGate from './store-selection-gate'
import { PageFrame, PageHeading } from './templates/page-frame'
import PagePending, { PagePendingLayout } from './templates/page-pending'

const dashboardEntry = { success: true, data: { destination: 'dashboard', canResume: false } }
beforeEach(() => { vi.useFakeTimers(); mocks.entry.mockReset(); clearApiReadCache() })
afterEach(() => { cleanup(); vi.useRealTimers() })

function Shell({ path, waiting, children }: { path: string; waiting: boolean; children: React.ReactNode }) {
  mocks.pathname = path
  return <PagePendingLayout path={path} {...routePendingForPath(path)}>
    {waiting ? <PagePending stage="auth" /> : <StoreSelectionGate>{children}</StoreSelectionGate>}
  </PagePendingLayout>
}
const look = (root: HTMLElement) => ({
  kind: root.querySelector('[data-page-template]')?.getAttribute('data-page-template'),
  titles: [...root.querySelectorAll('h1')].map(node => node.textContent),
  bones: Boolean(root.querySelector('[data-skeleton]')) && !root.querySelector('[data-skeleton-reserve]'),
})

describe('待ちの間の表示', () => {
  it('本人確認→登録の状態→画面の読み込みの間、行き先の型と題のまま、骨組みを消さない', async () => {
    let answer!: (value: unknown) => void
    mocks.entry.mockReturnValue(new Promise(resolve => { answer = resolve }))
    const page = <PageFrame kind="list"><PageHeading title="一斉配信" /><ListState kind="loading" /></PageFrame>
    const frames: ReturnType<typeof look>[] = []
    const view = render(<Shell path="/broadcasts" waiting>{page}</Shell>)
    const record = () => frames.push(look(view.container))
    record()
    await act(async () => { await vi.advanceTimersByTimeAsync(400) }); record()
    view.rerender(<Shell path="/broadcasts" waiting={false}>{page}</Shell>); record()
    await act(async () => { await vi.advanceTimersByTimeAsync(50) }); record()
    await act(async () => { answer(dashboardEntry); await vi.advanceTimersByTimeAsync(0) }); record()
    expect(view.container.querySelector('[data-page-pending]')).toBeNull()
    for (const frame of frames) expect(frame).toMatchObject({ kind: 'list', titles: ['一斉配信'] })
    expect(frames.map(frame => frame.bones)).toEqual([false, true, true, true, true])
  })

  it.each([
    ['/chats', 'inbox'], ['/settings/connections', 'settings'], ['/tags/new', 'create'], ['/friends', 'list'],
    ['/restaurant-test/menu', 'restaurant'], ['/accounts/new', 'wizard'], ['/friends/detail', 'detail'], ['/', 'dashboard'],
  ])('%s は %s の型で待つ', (path, kind) => {
    const view = render(<Shell path={path} waiting>{null}</Shell>)
    expect(look(view.container).kind).toBe(kind)
  })

  it('設定の待ちは、画面と同じ板の中にメニューを置く', () => {
    const view = render(<PagePendingLayout path="/settings" {...routePendingForPath('/settings')} settingsNavigation={<a href="/staff">メンバー</a>}><PagePending /></PagePendingLayout>)
    expect(view.container.querySelector('[data-page-template="settings"] [data-template-region="navigation"] a')).not.toBeNull()
  })

  it('店と統括の道はすべて、待ちの型を決めてある', () => {
    const root = join(process.cwd(), 'src/app')
    const outside = /^\/(?:ops|agency|m|visual-qa|login|register|password|ai-connect|ai-input)(?:\/|$)/
    const paths = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('page.tsx') && /(?:^|\/)page\.tsx$/.test(file))
      .map(file => `/${relative('.', file).replace(/\/?page\.tsx$/, '')}`).filter(path => !outside.test(path))
    expect(paths.length).toBeGreaterThan(150)
    expect(paths.filter(path => !Object.hasOwn(ROUTE_PENDING_LAYOUTS, path) && !Object.hasOwn(ROUTE_PENDING_SHAPES, path))).toEqual([])
  })
})

describe('登録の状態の確かめ直し', () => {
  const open = async () => {
    const view = render(<Shell path="/broadcasts" waiting={false}><p>店の画面</p></Shell>)
    const first = Boolean(screen.queryByText('店の画面'))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    view.unmount()
    return first
  }
  it('確かめた直後に戻った時は待たせず、30秒を過ぎたら確かめ直す', async () => {
    mocks.entry.mockResolvedValue(dashboardEntry)
    expect(await open()).toBe(false)
    expect(await open()).toBe(true)
    expect(mocks.entry).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(30_000)
    expect(await open()).toBe(false)
    expect(mocks.entry).toHaveBeenCalledTimes(2)
  })
  it('ログインの替わり・保存の後は使わず、開けない答えも覚えない', async () => {
    mocks.entry.mockResolvedValue(dashboardEntry)
    await open(); clearApiReadCache()
    expect(await open()).toBe(false)
    clearApiReadCache()
    mocks.entry.mockResolvedValue({ success: true, data: { destination: 'unavailable', canResume: false } })
    expect(await open()).toBe(false)
    expect(await open()).toBe(false)
  })
})

describe('枠への知らせ', () => {
  it('パンくずと設定メニューの置き場は、描いた後ではなく描く前に替わる', async () => {
    vi.useRealTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
    let go!: (name: string) => void
    function Frame({ name }: { name: string }) {
      const { crumbs, settingsNavInline } = usePageChrome()
      return <div data-frame="">{`${name}＝${crumbs?.map(crumb => crumb.label).join('/') ?? 'なし'}:${settingsNavInline ? '中' : '外'}`}</div>
    }
    function Screen({ name }: { name: string }) { usePageCrumbs([{ label: name }]); useSettingsNavInline(); return null }
    function App() {
      const [name, setName] = useState('一斉配信')
      go = setName
      return <PageChromeProvider><Frame name={name} /><Screen key={name} name={name} /></PageChromeProvider>
    }
    const host = document.body.appendChild(document.createElement('div')), root = createRoot(host), painted: string[] = []
    // 画面の移動と同じ描き方（transition）にし、1回の描画が終わるたびに見えている文字を記録する。
    const observer = new MutationObserver(() => { painted.push(host.querySelector('[data-frame]')?.textContent ?? '') })
    observer.observe(host, { childList: true, characterData: true, subtree: true })
    try {
      startTransition(() => root.render(<App />))
      await vi.waitFor(() => expect(painted.at(-1)).toBe('一斉配信＝一斉配信:中'))
      startTransition(() => go('リマインダ'))
      await vi.waitFor(() => expect(painted.at(-1)).toBe('リマインダ＝リマインダ:中'))
      expect([...new Set(painted)]).toEqual(['一斉配信＝一斉配信:中', 'リマインダ＝リマインダ:中'])
    } finally { observer.disconnect(); root.unmount(); host.remove(); vi.unstubAllGlobals() }
  })
})

it('行を押した時は、ページ全体を読み直さずに画面だけを移す', () => {
  const push = vi.fn()
  render(<AppRouterContext.Provider value={{ push } as never}><table><tbody><Tr href="/friends/detail?id=f-1"><td>山田</td></Tr></tbody></table></AppRouterContext.Provider>)
  fireEvent.click(screen.getByText('山田'))
  expect(push).toHaveBeenCalledWith('/friends/detail?id=f-1')
})
