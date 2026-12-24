import { flushListUrlState } from '@/components/shared/list-url-state'
// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
/*
 * テンプレートの一覧のフォルダ。並べ替えは1回ずつ・店を替えたら前の店の結果を捨てる。
 * 名前を直す窓で消されていたら、左の列を読み直す。
 */
import React, { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const assetList = vi.hoisted(() => vi.fn())
const assetDelete = vi.hoisted(() => vi.fn())
const listTemplates = vi.hoisted(() => vi.fn())
const folderList = vi.hoisted(() => ({ value: { success: true, data: [] as unknown[], unfiledCount: 2 }, list: null as null | ((...args: unknown[]) => unknown) }))
const usages = vi.hoisted(() => vi.fn())
const folderRemove = vi.hoisted(() => vi.fn(async () => ({ success: true })))
const folderSwap = vi.hoisted(() => vi.fn())
const folderUpdate = vi.hoisted(() => vi.fn())
const heldFolder = vi.hoisted(() => ({ confirm: null as null | (() => unknown) }))
vi.mock('@/components/shared/confirm-dialog', async original => {
  const actual = await original<typeof import('@/components/shared/confirm-dialog')>()
  return { ...actual, default: (props: React.ComponentProps<typeof actual.default>) => {
    if (props.open && typeof props.description === 'string' && props.description.includes('中のテンプレートは未分類') && props.onConfirm) heldFolder.confirm = props.onConfirm
    return <actual.default {...props} />
  } }
})
const removeTemplate = vi.hoisted(() => vi.fn())
const removeTemplates = vi.hoisted(() => vi.fn())
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))
const account = vi.hoisted(() => ({ id: 'account-1' }))
const push = vi.hoisted(() => vi.fn())
const fetchApi = vi.hoisted(() => vi.fn())

vi.mock('next/link', () => ({
  default: ({ children, href, className, title }: { children: React.ReactNode; href: string; className?: string; title?: string }) => (
    <a href={typeof href === 'string' ? href : '#'} className={className} title={title}>{children}</a>
  ),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/templates',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ accounts: [{ id: 'account-1', name: '本店' }, { id: 'account-2', name: '別アカウント' }], selectedAccountId: account.id, loading: false }),
  useOptionalAccount: () => ({ selectedAccountId: account.id }),
}))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => role.value,
  canManageRole: (r: string | null | undefined) => r === 'owner' || r === 'admin',
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))
const viewport = vi.hoisted(() => ({ narrow: false }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => viewport.narrow }))
vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {
    status = 0
  },
  NETWORK_FAILURE_MESSAGE: '通信できませんでした',
  fetchApi: (path: string) => path.startsWith('/api/dashboard/style/template-samples?')
    ? Promise.resolve({ success: true, data: { style: 'standard', items: [] } })
    : path.startsWith('/api/dashboard/style?') ? Promise.resolve({ success: true, data: { style: 'standard' } }) : fetchApi(path),
  api: {
    templates: { list: listTemplates, usages, delete: removeTemplate, bulkDelete: removeTemplates },
    friendFields: { list: () => Promise.resolve({ success: true, data: [{ fieldKey: 'pet_name', name: 'ペットの名前' }] }) },
    commonVars: { list: () => Promise.resolve({ success: true, data: [{ varKey: 'business_hours', name: '営業時間' }] }) },
    broadcastMessageAssets: { counts: () => Promise.resolve({ success: true, data: { card_message: 4 } }), list: assetList, delete: assetDelete, folders: { list: () => Promise.resolve({ success: true, data: [] }) } },
    folders: { list: (...args: unknown[]) => Promise.resolve(folderList.list ? folderList.list(...args) : folderList.value), delete: folderRemove, swapOrder: folderSwap, update: folderUpdate },
  },
}))

import TemplatesListV8 from './list'
import { clearToastsForTest } from '@/components/shared/toast'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const base = {
  confirmationRevision: 3,
  category: '',
  messageType: 'text',
  folderId: null,
  question: null,
  questionStatus: 'published',
  tapCount: 0,
  monthlySendCount: 10,
  totalSendCount: 20,
  createdAt: '2026-08-01T00:00:00.000Z',
  updatedAt: '2026-08-22T00:00:00.000Z',
}
const used = { ...base, id: 't-used', name: '予約前日のご案内', messageContent: '明日のご予約です', usageCount: 11, publishedAt: '2026-08-01T00:00:00.000Z', hasDraft: true }
const unused = { ...base, id: 't-unused', accountId: 'account-2', name: '秋の新商品（画像）', messageType: 'image', messageContent: '{"originalContentUrl":"https://example.com/a.jpg"}', monthlySendCount: 0, totalSendCount: 0, usageCount: 0, publishedAt: null, hasDraft: true }

async function renderList() {
  await act(async () => {
    render(<TemplatesListV8 />)
  })
  await act(async () => {
    await Promise.resolve()
  })
}

beforeEach(() => {
  assetList.mockResolvedValue({ success: true, data: [] })
  assetDelete.mockResolvedValue({ success: true })
  account.id = 'account-1'
  flushListUrlState()
  window.history.replaceState(null, '', '/templates')
  window.dispatchEvent(new PopStateEvent('popstate'))
  document.documentElement.dataset.theme = 'v8'
  role.value = verifiedStaffRole('owner')
  listTemplates.mockResolvedValue({ success: true, data: [used, unused] })
  usages.mockResolvedValue({
    success: true,
    data: {
      broadcasts: [{ broadcastId: 'b1', title: '9月の予約リマインド', status: 'scheduled', scheduledAt: null, templateVersionNumber: 2, referenceMode: 'fixed' }],
      autoReplies: [{ id: 'a1', keyword: '予約変更のお問い合わせ', lineAccountId: null, templateVersion: null }],
      scenarioSteps: [{ scenarioId: 's1', scenarioName: '予約フォロー', stepId: 'st1', stepOrder: 1, templateVersion: null }],
    },
  })
  removeTemplate.mockResolvedValue({ success: true })
  removeTemplates.mockResolvedValue({ success: true })
})

afterEach(() => {
  cleanup()
  folderList.value = { success: true, data: [], unfiledCount: 2 }
  folderList.list = null
  clearToastsForTest()
  vi.useRealTimers()
  vi.clearAllMocks()
})

function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((ok, ng) => { resolve = ok; reject = ng }); return { promise, resolve, reject } }
const twoFolders = { success: true, data: [{ id: 'f1', name: '予約', color: null, displayOrder: 0, itemCount: 1, accountId: 'account-1' }, { id: 'f2', name: '季節', color: null, displayOrder: 1, itemCount: 1, accountId: 'account-1' }], unfiledCount: 0 }
async function chooseFolderAction(folder: string, action: string) {
  fireEvent.click(await screen.findByRole('button', { name: `フォルダ「${folder}」の操作` }))
  fireEvent.click(await screen.findByRole('menuitem', { name: action }))
}

it('並べ替えを応答の前にもう一度押しても、入れ替えは1回だけ送る', async () => {
  const pending = deferred<{ success: true }>()
  folderSwap.mockReturnValue(pending.promise)
  folderList.value = twoFolders
  await renderList()
  await chooseFolderAction('予約', '並べ替える（下へ）')
  await act(async () => { await Promise.resolve() })
  const again = screen.queryByRole('button', { name: 'フォルダ「予約」の操作' })
  if (again) { fireEvent.click(again); const down = screen.queryByRole('menuitem', { name: '並べ替える（下へ）' }); if (down) fireEvent.click(down) }
  expect(folderSwap).toHaveBeenCalledTimes(1)
  expect(folderSwap).toHaveBeenCalledWith('f1', 'f2', 'account-1')
  await act(async () => { pending.resolve({ success: true }) })
})

it('並べ替えの応答を待つ間に店を替えたら、前の店の失敗を新しい店に出さない', async () => {
  const pending = deferred<never>()
  folderSwap.mockReturnValue(pending.promise)
  folderList.value = twoFolders
  const view = await act(async () => render(<TemplatesListV8 />))
  await chooseFolderAction('予約', '並べ替える（下へ）')
  account.id = 'account-2'
  folderList.value = { ...twoFolders, data: twoFolders.data.map((folder) => ({ ...folder, accountId: 'account-2' })) }
  await act(async () => { view.rerender(<TemplatesListV8 />) })
  await act(async () => { pending.reject(Object.assign(new Error('Internal Server Error'), { status: 500, trackingId: 'inc-old' })) })
  await act(async () => { await Promise.resolve() })
  expect(document.body.textContent).not.toContain('inc-old')
})

it('名前を直す窓で、フォルダがすでに消されていたら左の列を読み直して窓を閉じる', async () => {
  folderUpdate.mockRejectedValueOnce(Object.assign(new Error('Not found'), { status: 404, code: 'NOT_FOUND' }))
  const list = vi.fn(() => twoFolders)
  folderList.list = list
  await renderList()
  await chooseFolderAction('予約', '名前を変更する')
  const dialog = await screen.findByRole('dialog')
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'フォルダ名' }), { target: { value: '予約（新）' } })
  const before = list.mock.calls.length
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '保存する' })) })
  expect(folderUpdate).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(before))
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'フォルダ名' })).toBeNull())
})
