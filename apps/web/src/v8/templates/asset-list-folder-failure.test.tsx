// @vitest-environment happy-dom
/* 素材のひな形の「フォルダを追加する」：フォルダ名は必須の札。作れなかったら理由と次にすることを出し、入力は残す。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ folders: vi.fn(), create: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }) }))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return { ...actual, api: { ...actual.api, broadcastMessageAssets: { ...actual.api.broadcastMessageAssets, folders: { list: fixture.folders, create: fixture.create } } } }
})
vi.mock('@/components/broadcasts/broadcast-asset-manager', () => ({ default: ({ renderLayout }: { renderLayout: (state: unknown) => React.ReactNode }) => renderLayout({
  items: [], loadState: 'ready', reload: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn(), editor: null, deleteDialog: null,
}) }))

import { ApiError } from '@/lib/api'
import AssetTemplatesList from './asset-list'

afterEach(() => { cleanup(); vi.clearAllMocks() })

async function openAdd() {
  fixture.folders.mockResolvedValue({ success: true, data: [] })
  render(<AssetTemplatesList kind="coupon" accountId="a" tabs={null} canMutate onChanged={vi.fn()} query="" setQuery={vi.fn()} />)
  await waitFor(() => expect(fixture.folders).toHaveBeenCalled())
  fireEvent.click(screen.getByRole('button', { name: 'フォルダを追加する' }))
  return screen.getByRole('dialog', { name: 'フォルダを追加する' })
}

it('フォルダ名の札は「必須」', async () => {
  const dialog = await openAdd()
  expect(screen.getByRole('textbox', { name: 'フォルダ名' }).getAttribute('aria-required')).toBe('true')
  expect(dialog.querySelector('[data-required-badge]')?.textContent).toBe('必須')
  expect(dialog.textContent).not.toContain('任意')
})

it('読めない理由で作れなかったら、追跡番号と次にすることを出し、入力は残す', async () => {
  fixture.create.mockRejectedValueOnce(new ApiError(500, 'Internal Server Error', undefined, undefined, 'inc-5'))
  const dialog = await openAdd()
  const input = screen.getByRole('textbox', { name: 'フォルダ名' }) as HTMLInputElement
  fireEvent.change(input, { target: { value: '春のクーポン' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '追加する' })) })
  await waitFor(() => expect(dialog.textContent).toContain('フォルダを保存できませんでした（状態 500）。時間をおいて、もう一度保存してください。入力した内容はそのまま残っています。続くときは、追跡番号 inc-5 を管理者に伝えてください。'))
  expect(input.value).toBe('春のクーポン')
})

it('通信が届かなかったら、接続を確かめるよう出す', async () => {
  fixture.create.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  const dialog = await openAdd()
  fireEvent.change(screen.getByRole('textbox', { name: 'フォルダ名' }), { target: { value: '夏のクーポン' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '追加する' })) })
  await waitFor(() => expect(dialog.textContent).toContain('通信がつながりませんでした。接続を確かめて、もう一度保存してください。'))
})
