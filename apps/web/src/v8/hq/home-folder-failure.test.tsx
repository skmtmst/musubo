// @vitest-environment happy-dom
/*
 * 統括のアカウントのフォルダの窓。保存・削除に失敗したら、理由と次にすることを窓に出し、入力した名前を残す。
 * 読めない理由のときは追跡番号を添える。
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  const account = {
    id: 'acc-1', revision: 1, channelId: '2000000001', name: '銀座店', displayName: '銀座店', basicId: '@ginza', isActive: true,
    country: null, role: null, displayOrder: 0, archivedAt: null, tags: [], folderId: null,
    stats: { friendCount: 3, activeScenarios: 0, messagesThisMonth: 0, staffCount: 1 }, connection: { status: 'ok', checkedAt: new Date().toISOString(), tokenExpired: false, issues: [] },
  }
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: { ...actual.api.lineAccounts, list: vi.fn(async () => ({ success: true, data: [account] })) },
      lineAccountFolders: {
        ...actual.api.lineAccountFolders,
        update: vi.fn(async () => ({ success: true, data: { id: 'f1' } })),
        create: vi.fn(async () => ({ success: true, data: { id: 'f2' } })),
        remove: vi.fn(async () => ({ success: true, data: null })),
        list: vi.fn(async () => ({ success: true, data: { folders: [{ id: 'f1', kind: 'line_account', name: '関西', parentId: null, color: null, displayOrder: 1, accountCount: 0, createdAt: '', updatedAt: '' }], total: 1, unclassifiedCount: 1 } })),
      },
      tenants: { ...actual.api.tenants, me: vi.fn(async () => ({ success: true, data: { name: '本部' } })) },
    },
  }
})
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children) }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/hq',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/components/hq/platform-notices', () => ({ default: () => null }))
vi.mock('@/lib/staff-role', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/staff-role')>(), useTenantWideAccess: () => true, useStaffRole: () => 'owner' }))
const fx = vi.hoisted(() => ({ refreshAccounts: vi.fn(async () => {}) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ accounts: [], setSelectedAccountId: () => {}, refreshAccounts: fx.refreshAccounts }) }))

import HqHomeV8 from './home'
import { ApiError, api } from '@/lib/api'
afterEach(cleanup)

async function openMenu(item: RegExp) {
  render(<HqHomeV8 />)
  await screen.findAllByText('銀座店')
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'フォルダ「関西」の操作' })[0]!) })
  const menu = (await screen.findAllByRole('menu', { name: 'フォルダ「関西」の操作' }))[0]!
  await act(async () => { fireEvent.click(within(menu).getAllByRole('menuitem').find((entry) => item.test(entry.textContent ?? ''))!) })
}

test('フォルダを足すのが読めない理由で失敗したら、追跡番号と次にすることを出し、入力は残す', async () => {
  vi.mocked(api.lineAccountFolders.create).mockRejectedValueOnce(new ApiError(500, 'Internal Server Error', undefined, undefined, 'inc-31'))
  render(<HqHomeV8 />)
  await screen.findAllByText('銀座店')
  fireEvent.click(screen.getByRole('button', { name: 'フォルダを追加' }))
  const dialog = screen.getByRole('dialog', { name: 'フォルダを追加' })
  const input = within(dialog).getByRole('textbox', { name: 'フォルダの名前' }) as HTMLInputElement
  expect(dialog.querySelector('[data-required-badge]')?.textContent).toBe('必須')
  fireEvent.change(input, { target: { value: '九州' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'フォルダを追加' }))
  await waitFor(() => expect(dialog.textContent).toContain('フォルダを保存できませんでした（状態 500）。時間をおいて、もう一度保存してください。入力した内容はそのまま残っています。続くときは、追跡番号 inc-31 を管理者に伝えてください。'))
  expect(input.value).toBe('九州')
})

test('名前の保存でほかの人が先に変えていたら、その理由と次にすることを出す', async () => {
  vi.mocked(api.lineAccountFolders.update).mockRejectedValueOnce(new ApiError(409, 'フォルダが更新されました', 'VERSION_CONFLICT'))
  await openMenu(/名前/)
  const dialog = await screen.findByRole('dialog')
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'フォルダの名前' }), { target: { value: '関西（新）' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(dialog.textContent).toContain('ほかの人が先にこのフォルダを変更しました。最新の内容を確かめてから、もう一度保存してください。'))
})

test('削除が読めない理由で失敗したら、追跡番号と次にすることを出す', async () => {
  vi.mocked(api.lineAccountFolders.remove).mockRejectedValueOnce(new ApiError(500, 'Internal Server Error', undefined, undefined, 'inc-32'))
  await openMenu(/削除|消す/)
  const dialog = await screen.findByRole('alertdialog')
  await act(async () => { fireEvent.click(within(dialog).getAllByRole('button').find((button) => /削除/.test(button.textContent ?? ''))!) })
  await waitFor(() => expect(dialog.textContent).toContain('フォルダを削除できませんでした（状態 500）。時間をおいて、もう一度削除してください。続くときは、追跡番号 inc-32 を管理者に伝えてください。'))
})

test('削除で通信が届かなかったら、接続を確かめてもう一度削除するよう出す', async () => {
  const { NETWORK_FAILURE_MESSAGE } = await import('@/lib/api')
  vi.mocked(api.lineAccountFolders.remove).mockRejectedValueOnce(new Error(NETWORK_FAILURE_MESSAGE))
  await openMenu(/削除|消す/)
  const dialog = await screen.findByRole('alertdialog')
  await act(async () => { fireEvent.click(within(dialog).getAllByRole('button').find((button) => /削除/.test(button.textContent ?? ''))!) })
  await waitFor(() => expect(dialog.textContent).toContain('通信がつながりませんでした。接続を確かめて、もう一度削除してください。'))
})
