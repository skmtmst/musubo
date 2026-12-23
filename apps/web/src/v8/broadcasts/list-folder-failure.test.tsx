// @vitest-environment happy-dom
/*
 * 一斉配信のフォルダ。削除・並べ替えに失敗したら、理由と次にすることを出す。
 * 読めない理由のときは追跡番号を添える。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})
const net = vi.hoisted(() => ({ list: vi.fn(), folders: vi.fn(), remove: vi.fn(), swap: vi.fn(), update: vi.fn() }))
const acct = vi.hoisted(() => ({ id: 'account-a' }))
vi.mock('@/lib/line-accounts-cache', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/line-accounts-cache')>()),
  loadLineAccounts: vi.fn(async () => ({ success: true, data: [{ id: 'account-a', name: '本店' }] })),
}))
vi.mock('@/components/broadcasts/broadcast-form', () => ({ default: () => <div data-loaded-broadcast-form /> }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcasts: {
        ...actual.api.broadcasts,
        list: net.list,
        getInsight: async () => ({ success: false }),
        savedViews: { ...actual.api.broadcasts.savedViews, list: async () => ({ success: true, data: [] }) },
      },
      folders: { ...actual.api.folders, list: net.folders, delete: net.remove, swapOrder: net.swap, update: net.update },
      tags: { ...actual.api.tags, list: async () => ({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: async () => ({ success: true, data: [] }) },
      dashboard: { ...actual.api.dashboard, overview: async () => ({ success: true, data: { delivery: { quotaLimit: 5000, quotaUsed: 0 } } }) },
    },
  }
})
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a> }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/contexts/account-context', () => ({
  useOptionalAccount: () => ({ selectedAccountId: acct.id }),
  useAccount: () => ({ selectedAccountId: acct.id, accounts: [{ id: 'account-a', name: '本店' }, { id: 'account-b', name: '駅前店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
const role = vi.hoisted(() => ({ current: null as string | null }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({ ...await importOriginal(), useStaffRole: () => role.current }))

import { ApiError } from '@/lib/api'
import { flushListUrlState } from '@/components/shared/list-url-state'
import BroadcastListV8 from './list'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const store = new Map<string, string>()

beforeEach(() => {
  flushListUrlState()
  window.history.replaceState(null, '', '/broadcasts')
  Object.defineProperty(window, 'localStorage', { configurable: true, value: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, String(value)) }, removeItem: (key: string) => { store.delete(key) }, clear: () => store.clear() } })
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, media: '', addEventListener: () => {}, removeEventListener: () => {} }) })
  document.documentElement.dataset.theme = 'v8'
  role.current = verifiedStaffRole('owner')
  acct.id = 'account-a'
  net.list.mockResolvedValue({ success: true, data: [], kpis: { scheduled: 0, thisMonth: 0, delivered: 0, openRate: 0, drafts: 0 }, statusCounts: { all: 0 }, pagination: { total: 0, limit: 20, cursor: 0, nextCursor: null } })
  net.folders.mockResolvedValue({ success: true, data: [{ id: 'a', name: '分類A', kind: 'broadcast' }, { id: 'b', name: '分類B', kind: 'broadcast' }], unfiledCount: 0 })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  store.clear()
  vi.clearAllMocks()
  delete document.documentElement.dataset.theme
})

async function flush() { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve() }) }
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(e => e.getAttribute('aria-label') === label || e.textContent?.trim() === label)!
async function choose(label: string) {
  act(() => root.render(<BroadcastListV8 />)); await flush()
  act(() => fireEvent.click(host.querySelector('[aria-label="フォルダ「分類A」の操作"]')!))
  act(() => fireEvent.click(menuItem(label))); await flush()
}

it('削除が読めない理由で失敗したら、追跡番号と次にすることを確かめる窓に出す', async () => {
  net.remove.mockRejectedValueOnce(new ApiError(500, 'Internal Server Error', undefined, undefined, 'inc-41'))
  await choose('削除する')
  const dialog = document.querySelector('[role="alertdialog"]')!
  const confirm = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(e => e.textContent?.trim() === '削除する')!
  act(() => fireEvent.click(confirm)); await flush()
  expect(dialog.textContent).toContain('フォルダを削除できませんでした（状態 500）。時間をおいて、もう一度削除してください。続くときは、追跡番号 inc-41 を管理者に伝えてください。')
})

it('並べ替えでほかの人が先に変えていたら、読み直して並べ替える案内を出す', async () => {
  net.swap.mockRejectedValueOnce(new ApiError(409, 'フォルダが更新されました', 'VERSION_CONFLICT'))
  await choose('並べ替える（下へ）')
  expect(document.body.textContent).toContain('ほかの人が先にフォルダを変更しました。読み直してから並べ替えてください。')
})

function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((ok, ng) => { resolve = ok; reject = ng }); return { promise, resolve, reject } }

it('並べ替えは今の店を付けて送り、応答を待つ間に店を替えたら前の店の失敗を出さない', async () => {
  const pending = deferred<never>()
  net.swap.mockReturnValueOnce(pending.promise)
  await choose('並べ替える（下へ）')
  expect(net.swap).toHaveBeenCalledWith('a', 'b', 'account-a')
  acct.id = 'account-b'
  act(() => root.render(<BroadcastListV8 />)); await flush()
  await act(async () => { pending.reject(new ApiError(500, 'Internal Server Error', undefined, undefined, 'inc-old')) }); await flush()
  expect(document.body.textContent).not.toContain('inc-old')
})

it('名前を直す窓で、フォルダがすでに消されていたら左の列を読み直して窓を閉じる', async () => {
  net.update.mockRejectedValueOnce(new ApiError(404, 'Not found', 'NOT_FOUND'))
  await choose('名前を変更する')
  const before = net.folders.mock.calls.length
  const dialog = document.querySelector('[role="dialog"]')!
  act(() => fireEvent.change(dialog.querySelector('input')!, { target: { value: '分類A（新）' } }))
  const save = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(e => e.textContent?.trim() === '保存する')!
  act(() => fireEvent.click(save)); await flush()
  expect(net.update).toHaveBeenCalledTimes(1)
  expect(net.folders.mock.calls.length).toBeGreaterThan(before)
  expect(document.querySelector('[role="dialog"] input')).toBeNull()
})
