// @vitest-environment happy-dom
/*
 * 回答フォームのフォルダ。削除・並べ替えに失敗したら、理由と次にすることを出す。
 * 並べ替えは元の並びへ戻す。読めない理由のときは追跡番号を添える。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { screen, waitFor, within, fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})
const net = vi.hoisted(() => ({ fetchApi: vi.fn(), listFolders: vi.fn(), remove: vi.fn(), swap: vi.fn(), update: vi.fn(), listStats: vi.fn(), toast: vi.fn() }))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  const api = (actual as unknown as { api: Record<string, object> }).api
  return {
    ...actual,
    fetchApi: net.fetchApi,
    api: { ...api, folders: { ...api.folders, list: net.listFolders, delete: net.remove, swapOrder: net.swap, update: net.update }, listStats: { get: net.listStats } },
  }
})
vi.mock('@/components/shared/toast', async (original) => ({ ...await original<typeof import('@/components/shared/toast')>(), notifyToast: net.toast }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children) }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', liffId: 'liff-a' }, loading: false }), useOptionalAccount: () => ({ selectedAccountId: 'account-a' }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({ ...await importOriginal(), useStaffRole: () => verifiedStaffRole('owner') }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))

import { ApiError } from '@/lib/api'
import FormsListV8 from './list'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const folder = (id: string, name: string, displayOrder: number) => ({ id, kind: 'form', name, itemCount: 0, displayOrder, color: null, accountId: 'account-a' })

async function flush() { for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve() }) }
const folderOrder = () => [...document.querySelectorAll<HTMLElement>('[aria-label^="フォルダ「"][aria-label$="」の操作"]')]
  .map((button) => button.getAttribute('aria-label')!.replace(/^フォルダ「|」の操作$/g, ''))
  .filter((name, index, all) => all.indexOf(name) === index && name !== 'すべて' && name !== '未分類')
async function choose(name: string, item: string) {
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: `フォルダ「${name}」の操作` })[0]!) })
  const menu = (await screen.findAllByRole('menu', { name: `フォルダ「${name}」の操作` }))[0]!
  await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: item })) })
  await flush()
}

beforeEach(() => {
  window.history.replaceState(null, '', '/form-submissions')
  document.documentElement.dataset.theme = 'v8'
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  net.fetchApi.mockImplementation(async (path: string) => path.startsWith('/api/forms?')
    ? { success: true, data: { items: [], total: 0, all_total: 0, page: 1, limit: 20 } }
    : { success: true, data: {} })
  net.listFolders.mockResolvedValue({ success: true, data: [folder('fol-a', '来店', 0), folder('fol-b', '予約', 1)], unfiledCount: 0 })
  net.listStats.mockResolvedValue({ success: true, data: { forms: { published: 0, draft: 0, monthlySubmits: 0, prevMonthSubmits: 0, monthlyCompletionRate: 0, pendingPostActions: 0 } } })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.clearAllMocks()
  document.documentElement.removeAttribute('data-theme')
})

it('削除が読めない理由で失敗したら、追跡番号と次にすることを確かめる窓に出す', async () => {
  net.remove.mockRejectedValueOnce(new ApiError(500, 'Internal Server Error', undefined, undefined, 'inc-61'))
  await act(async () => { root.render(<FormsListV8 />) })
  await flush()
  await choose('来店', '削除する')
  const dialog = await screen.findByRole('alertdialog')
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '削除する' })) })
  await flush()
  expect(dialog.textContent).toContain('フォルダを削除できませんでした（状態 500）。時間をおいて、もう一度削除してください。続くときは、追跡番号 inc-61 を管理者に伝えてください。')
})

it('並べ替えでほかの人が先に変えていたら、元の並びへ戻し、読み直して並べ替える案内を出す', async () => {
  net.swap.mockRejectedValueOnce(new ApiError(409, 'フォルダが更新されました', 'VERSION_CONFLICT'))
  await act(async () => { root.render(<FormsListV8 />) })
  await flush()
  expect(folderOrder()).toEqual(['来店', '予約'])
  await choose('来店', '並べ替える（下へ）')
  await waitFor(() => expect(net.toast).toHaveBeenCalledWith('ほかの人が先にフォルダを変更しました。読み直してから並べ替えてください。', { tone: 'error' }))
  expect(folderOrder()).toEqual(['来店', '予約'])
})

it('名前を直す窓で、フォルダがすでに消されていたら左の列を読み直して窓を閉じる', async () => {
  net.update.mockRejectedValueOnce(new ApiError(404, 'Not found', 'NOT_FOUND'))
  await act(async () => { root.render(<FormsListV8 />) })
  await flush()
  await choose('来店', '名前を変更する')
  const dialog = await screen.findByRole('dialog')
  await act(async () => { fireEvent.change(within(dialog).getByRole('textbox', { name: 'フォルダ名' }), { target: { value: '来店（新）' } }) })
  const before = net.listFolders.mock.calls.length
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '保存する' })) })
  await flush()
  expect(net.update).toHaveBeenCalledTimes(1)
  expect(net.listFolders.mock.calls.length).toBeGreaterThan(before)
  expect(screen.queryByRole('textbox', { name: 'フォルダ名' })).toBeNull()
})
