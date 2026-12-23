// @vitest-environment happy-dom
/* タグのフォルダの詳細の画面。保存・削除に失敗したら、理由と次にすることを出し、入力した名前を残す。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({ remove: vi.fn(), update: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), useSearchParams: () => new URLSearchParams('id=g-1') }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1' }) }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('./list', () => ({ default: () => <div>友だち属性の一覧</div> }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, tagGroups: { ...actual.api.tagGroups, delete: fx.remove, update: fx.update, list: vi.fn(async () => ({ success: true, data: [{ id: 'g-1', name: '確認用', color: '#123456', accountId: 'acc-1' }] })) } } }
})
import { ApiError, NETWORK_FAILURE_MESSAGE } from '@/lib/api'
import FolderPage from './folder-page'

afterEach(() => { cleanup(); vi.clearAllMocks() })

it('保存が読めない理由で失敗したら、追跡番号と次にすることを出し、入力は残す', async () => {
  fx.update.mockRejectedValueOnce(new ApiError(500, 'Internal Server Error', undefined, undefined, 'inc-71'))
  render(<FolderPage />)
  const input = await screen.findByDisplayValue('確認用') as HTMLInputElement
  fireEvent.change(input, { target: { value: '確認用（新）' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'フォルダを保存する' })) })
  await waitFor(() => expect(document.body.textContent).toContain('フォルダを保存できませんでした（状態 500）。時間をおいて、もう一度保存してください。入力した内容はそのまま残っています。続くときは、追跡番号 inc-71 を管理者に伝えてください。'))
  expect(input.value).toBe('確認用（新）')
})

it('同じ名前があるときは、名前の欄に理由を出す', async () => {
  fx.update.mockRejectedValueOnce(new ApiError(409, '同じ名前があります', 'FOLDER_NAME_CONFLICT'))
  render(<FolderPage />)
  const input = await screen.findByDisplayValue('確認用')
  fireEvent.change(input, { target: { value: '購入' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'フォルダを保存する' })) })
  await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'))
  expect(document.body.textContent).toContain('同じ名前のフォルダがあります。別の名前にしてください。')
})

it('削除で通信が届かなかったら、接続を確かめてもう一度削除するよう出す', async () => {
  fx.remove.mockRejectedValueOnce(new Error(NETWORK_FAILURE_MESSAGE))
  render(<FolderPage />)
  await screen.findByDisplayValue('確認用')
  fireEvent.click(screen.getByRole('button', { name: '削除する' }))
  const dialog = await screen.findByRole('alertdialog')
  await act(async () => { fireEvent.click(within(dialog).getAllByRole('button').find((button) => /削除/.test(button.textContent ?? ''))!) })
  await waitFor(() => expect(document.body.textContent).toContain('通信がつながりませんでした。接続を確かめて、もう一度削除してください。'))
})
