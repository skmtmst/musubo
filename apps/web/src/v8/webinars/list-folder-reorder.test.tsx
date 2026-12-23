// @vitest-environment happy-dom
/*
 * ウェビナーのフォルダの並び替え。隣との入れ替えは1回の要求で保存する（片方だけ保存されない）。
 * 失敗したら元の並びへ戻して読み直し、理由に合った案内を出す。保存中の連打は送らない。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})
const toast = vi.hoisted(() => vi.fn())
vi.mock('@/components/shared/toast', async (original) => ({ ...await original<typeof import('@/components/shared/toast')>(), notifyToast: toast }))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  usePathname: () => '/webinars',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', accounts: [{ id: 'account-a', name: '本店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({ ...await importOriginal(), useStaffRole: () => 'owner' }))

import WebinarListV8 from './list'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const folder = (id: string, name: string, displayOrder: number) => ({ id, kind: 'webinar', accountId: 'account-a', name, parentId: null, displayOrder, count: 0, color: null, createdAt: '', updatedAt: '' })
const A = folder('f-a', 'セミナー', 0), B = folder('f-b', '説明会', 1)
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

let root: Root
let host: HTMLDivElement
let listed: unknown[]
let writes: Array<{ method: string; path: string; body: unknown }>
let swapResponse: () => Promise<Response>

beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  listed = [A, B]
  writes = []
  swapResponse = async () => json({ success: true, data: { swapped: ['f-a', 'f-b'] } })
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    if (method !== 'GET') {
      writes.push({ method, path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : null })
      if (url.pathname.endsWith('/swap-order')) return swapResponse()
      return json({ success: true, data: null })
    }
    if (url.pathname.endsWith('/overview')) return json({ data: { state: 'partial', registrationMode: 'people', metrics: {} } })
    if (url.pathname.includes('/folders')) return json({ success: true, data: listed })
    if (url.pathname.endsWith('/api/webinars')) return json({ data: { items: [], total: 0, limit: 20, sort: [] } })
    return json({ data: null })
  })
})
afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  window.history.replaceState(null, '', '/webinars')
  vi.unstubAllGlobals()
  toast.mockReset()
  document.documentElement.removeAttribute('data-theme')
})

async function settle() { for (let i = 0; i < 4; i++) await act(async () => {}) }
const folderNames = () => [...host.querySelectorAll<HTMLButtonElement>('button[title]')].map((button) => button.getAttribute('title')).filter((title) => title === 'セミナー' || title === '説明会')
async function pressDown() {
  const folderButton = [...host.querySelectorAll('button')].find((button) => button.getAttribute('title') === 'セミナー') as HTMLButtonElement
  await act(async () => { folderButton.click() })
  await settle()
  const menuButton = [...document.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === 'フォルダ「セミナー」の操作') as HTMLButtonElement
  await act(async () => { menuButton.click() })
  await settle()
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => element.textContent?.trim() === '並べ替える（下へ）')!
  await act(async () => { item.click() })
  await settle()
}

it('下へは隣と1回の要求で入れ替え、片方ずつの更新は送らない', async () => {
  await act(async () => { root.render(<WebinarListV8 />) })
  await settle()
  listed = [B, A]
  await pressDown()
  expect(writes).toEqual([{ method: 'POST', path: '/api/folders/f-a/swap-order', body: { withId: 'f-b', accountId: 'account-a' } }])
  expect(folderNames()).toEqual(['説明会', 'セミナー'])
})

it('ほかの人と食い違えば元の並びへ戻して読み直し、読み直してから並べ替える案内を出す', async () => {
  swapResponse = async () => json({ success: false, code: 'VERSION_CONFLICT', error: 'フォルダが更新されました' }, 409)
  await act(async () => { root.render(<WebinarListV8 />) })
  await settle()
  await pressDown()
  expect(writes).toHaveLength(1)
  expect(folderNames()).toEqual(['セミナー', '説明会'])
  expect(toast).toHaveBeenCalledWith('ほかの人が先にフォルダを変更しました。読み直してから並べ替えてください。', expect.objectContaining({ tone: 'error' }))
})
