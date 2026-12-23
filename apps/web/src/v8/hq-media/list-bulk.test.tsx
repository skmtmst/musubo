// @vitest-environment happy-dom
/*
 * 統括の登録メディア一覧のまとめて削除を、描いて押して確かめる。
 * 窓で確かめた物と、押す直前に今も選ばれている物が違えば送らない。
 * 1件ずつ消す間に選択から外れた物は消さない。条件・ページが変わったら選択を外す。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ list: vi.fn(), summary: vi.fn(), remove: vi.fn(), deliver: vi.fn(), toast: vi.fn() }))
vi.mock('@/lib/hq-media-api', async (original) => {
  const actual = await original<typeof import('@/lib/hq-media-api')>()
  return { ...actual, hqMediaApi: { ...actual.hqMediaApi, list: net.list, summary: net.summary, remove: net.remove, deliver: net.deliver } }
})
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, lineAccounts: { ...actual.api.lineAccounts, list: async () => ({ success: true, data: [] }) } } }
})
vi.mock('@/components/shared/toast', async (original) => ({ ...(await original<typeof import('@/components/shared/toast')>()), notifyToast: net.toast }))
vi.mock('@/lib/staff-role', async (original) => ({ ...(await original<typeof import('@/lib/staff-role')>()), useStaffRole: () => 'owner' }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/v8/hq-templates/public/distribution-accounts/index', async (original) => ({ ...(await original<typeof import('@/v8/hq-templates/public/distribution-accounts/index')>()), useDistributionFolders: () => ({ membership: new Map(), folders: [] }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams(''), usePathname: () => '/hq/media' }))

import HqMediaListV8 from './list'

const item = (id: string, filename: string) => ({ id, mediaId: `m-${id}`, kind: 'image', filename, mimeType: 'image/png', sizeBytes: 1000, width: 10, height: 10, url: `https://api.example.com/images/${id}.png`, folderId: null, source: 'upload', archivedAt: null, createdAt: '2026-12-16T00:00:00Z', deliveredAccountIds: [] })
const rows = [item('hqm-a', 'A.png'), item('hqm-b', 'B.png')]

beforeEach(() => {
  net.list.mockResolvedValue({ success: true, data: { items: rows, total: 2 } })
  net.summary.mockResolvedValue({ success: true, data: { total: 2, kindTotals: { image: 2, video: 0, audio: 0, file: 0 }, undeliveredTotal: 2, archivedTotal: 0, sizeBytes: 2000, ungroupedCount: 2, folders: [] } })
  net.remove.mockResolvedValue({ success: true, data: null })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

const check = (name: string) => screen.getAllByRole('checkbox').find(box => (box.getAttribute('aria-label') ?? '').includes(name))!
async function selectBoth() {
  await screen.findAllByText('A.png')
  await act(async () => { fireEvent.click(check('A.png')) })
  await act(async () => { fireEvent.click(check('B.png')) })
}
const deleteButton = () => screen.getByRole('button', { name: /選択したメディアを削除/ })
const confirmDialog = () => screen.getByRole('alertdialog', { name: '「2 件のメディア」を削除しますか？' }) as HTMLElement

it('窓を開いた後に選択から外した物は消さず、確かめ直してもらう', async () => {
  render(<HqMediaListV8 />)
  await selectBoth()
  fireEvent.click(deleteButton())
  const dialog = confirmDialog()
  await act(async () => { fireEvent.click(check('B.png')) })
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '削除する' })) })
  expect(net.remove).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('一覧が変わりました。今の内容を確かめてから、もう一度押してください。')
})

it('1件目の返事を待つ間に選択から外した物は消さず、「一覧にありません」と伝える', async () => {
  let release!: (value: unknown) => void
  net.remove.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  render(<HqMediaListV8 />)
  await selectBoth()
  fireEvent.click(deleteButton())
  await act(async () => { fireEvent.click(within(confirmDialog()).getByRole('button', { name: '削除する' })) })
  await waitFor(() => expect(net.remove).toHaveBeenCalledTimes(1))
  await act(async () => { fireEvent.click(check('B.png')) })
  await act(async () => { release({ success: true, data: null }) })
  await waitFor(() => expect(net.toast).toHaveBeenCalledWith('削除しました。1 件は一覧にありませんでした。'))
  expect(net.remove).toHaveBeenCalledTimes(1)
  expect(net.remove).toHaveBeenCalledWith('hqm-a')
})
