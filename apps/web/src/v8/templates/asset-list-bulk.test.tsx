// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Template } from './list-model'

const fx = vi.hoisted(() => ({ list: vi.fn(), folders: vi.fn(), remove: vi.fn(), put: vi.fn(), bulkDelete: vi.fn(), updateTemplate: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1' }) }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner' }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api,
    templates: { ...actual.api.templates, bulkDelete: fx.bulkDelete, update: fx.updateTemplate },
    broadcastMessageAssets: { ...actual.api.broadcastMessageAssets, list: fx.list, delete: fx.remove, update: fx.put, folders: { ...actual.api.broadcastMessageAssets.folders, list: fx.folders } },
  } }
})
import AssetTemplatesList from './asset-list'

const asset = (id: string, name: string) => ({ id, kind: 'card_message', name, payload: {}, status: 'published', lineAccountId: 'acc-1', createdAt: '2026-12-01', updatedAt: '2026-12-01T00:00:00Z' })
const native = (id: string, name: string, usageCount: number) => ({ id, name, messageType: 'carousel', messageContent: '{}', category: '', accountId: 'acc-1', folderId: null, usageCount, confirmationRevision: 7, createdAt: '2026-12-01', updatedAt: '2026-12-02T00:00:00Z' }) as unknown as Template
let server: ReturnType<typeof asset>[] = []
const reloadNative = vi.fn(async () => {})
beforeEach(() => {
  vi.clearAllMocks()
  server = [asset('a1', '素材1'), asset('a2', '素材2')]
  fx.list.mockImplementation(async () => ({ success: true, data: [...server] }))
  fx.folders.mockResolvedValue({ success: true, data: [] })
  fx.remove.mockImplementation(async (id: string) => { server = server.filter(item => item.id !== id); return { success: true, data: null } })
  fx.bulkDelete.mockResolvedValue({ success: true, data: null }); fx.updateTemplate.mockResolvedValue({ success: true, data: null })
})
afterEach(cleanup)
const mount = async (options: { canMutate?: boolean; natives?: Template[] } = {}) => {
  render(<AssetTemplatesList kind="card_message" accountId="acc-1" canMutate={options.canMutate ?? true} onChanged={vi.fn()} query="" setQuery={vi.fn()}
    nativeCarousels={{ items: options.natives ?? [], loading: false, error: null, folders: [{ id: 'f1', name: '春' }], folderError: '', reload: reloadNative, reloadFolders: async () => {}, onDelete: vi.fn(), overlays: null }} />)
  await screen.findByText('素材1')
}
const pick = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name: `${name}を選ぶ` }))
const dialog = () => within(screen.queryByRole('alertdialog') ?? screen.getByRole('dialog', { name: /フォルダへ移す|削除/ }))

it('見出しの四角で全部選び、まとめて削除すると1件ずつ消して読み直す。素材だけの時は移す操作を出さない', async () => {
  await mount()
  fireEvent.click(screen.getByRole('checkbox', { name: /すべて選ぶ/ }))
  expect(screen.getByRole('checkbox', { name: '素材2を選ぶ' }).getAttribute('aria-checked') ?? String((screen.getByRole('checkbox', { name: '素材2を選ぶ' }) as HTMLInputElement).checked)).toBe('true')
  expect(screen.queryByRole('button', { name: 'フォルダへ移す' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'まとめて削除する' }))
  expect(fx.remove).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(dialog().getByRole('button', { name: '2件を削除する' })) })
  await waitFor(() => expect(fx.remove.mock.calls.map(call => call[0]).sort()).toEqual(['a1', 'a2']))
  expect(await dialog().findByText('2件を削除しました。')).toBeTruthy()
  await waitFor(() => expect(screen.queryByText('素材1')).toBeNull())
})

it('失敗した物だけを選んだまま残し、読み直してからでもやり直せる', async () => {
  fx.remove.mockRejectedValueOnce(new Error('通信できませんでした'))
  await mount()
  pick('素材1')
  fireEvent.click(screen.getByRole('button', { name: 'まとめて削除する' }))
  await act(async () => { fireEvent.click(dialog().getByRole('button', { name: '1件を削除する' })) })
  const retry = await dialog().findByRole('button', { name: '失敗した1件をやり直す' })
  await waitFor(() => expect(retry.hasAttribute('disabled')).toBe(false))
  await act(async () => { fireEvent.click(retry) })
  expect(fx.remove).toHaveBeenCalledTimes(2)
  await waitFor(() => expect(screen.queryByText('素材1')).toBeNull())
})

it('カルーセルは版を付けて消し、使っている物は対象から外す。移すのは置き場だけを変えられる物だけ', async () => {
  await mount({ natives: [native('t1', '未使用の型', 0), native('t2', '使用中の型', 3)] })
  pick('未使用の型'); pick('使用中の型'); pick('素材1')
  fireEvent.click(screen.getByRole('button', { name: 'フォルダへ移す' }))
  expect(dialog().getByText('選んだ 3件のうち、2件をフォルダへ移す。')).toBeTruthy()
  fireEvent.click(dialog().getByRole('button', { name: '移す先のフォルダ' }))
  fireEvent.click((await screen.findByRole('option', { name: '春' })).querySelector('button')!)
  await act(async () => { fireEvent.click(dialog().getByRole('button', { name: '2件をフォルダへ移す' })) })
  await waitFor(() => expect(fx.updateTemplate.mock.calls).toEqual([['t1', { folderId: 'f1' }], ['t2', { folderId: 'f1' }]]))
  expect(fx.put).not.toHaveBeenCalled()
  await dialog().findByText('2件をフォルダへ移しました。')
  fireEvent.click(dialog().getAllByRole('button', { name: '閉じる' }).at(-1)!)
  await waitFor(() => expect(screen.queryByRole('dialog', { name: /フォルダへ移す/ })).toBeNull())

  await screen.findByText('素材1')
  await waitFor(() => expect(screen.getByRole('checkbox', { name: '未使用の型を選ぶ' }).hasAttribute('disabled')).toBe(false))
  pick('未使用の型'); pick('使用中の型')
  fireEvent.click(screen.getByRole('button', { name: 'まとめて削除する' }))
  await act(async () => { fireEvent.click(dialog().getByRole('button', { name: '1件を削除する' })) })
  await waitFor(() => expect(fx.bulkDelete.mock.calls).toEqual([[[{ id: 't1', expectedRevision: 7 }]]]))
})

it('閲覧のみの人は選べず、帯も出ない', async () => {
  await mount({ canMutate: false })
  fireEvent.click(screen.getByRole('checkbox', { name: '素材1を選ぶ' }))
  expect(screen.queryByRole('button', { name: 'まとめて削除する' })).toBeNull()
})
