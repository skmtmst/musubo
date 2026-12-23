// @vitest-environment happy-dom
/*
 * タグのフォルダの窓。フォルダ名は必須の札で示す。保存・削除に失敗したら、理由と次にすることを窓の中に出し、
 * 入力した名前を残す。読めない理由のときは追跡番号を添える。
 */
import React, { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Tag, TagGroup } from '@line-crm/shared'

vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

const net = vi.hoisted(() => ({ list: vi.fn(), groups: vi.fn(), stats: vi.fn(), update: vi.fn(), create: vi.fn(), remove: vi.fn() }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: net.list },
      tagGroups: { ...actual.api.tagGroups, list: net.groups, update: net.update, create: net.create, delete: net.remove },
      listStats: { ...actual.api.listStats, get: net.stats },
      featureSettings: { ...actual.api.featureSettings, visibility: vi.fn(async () => ({ success: true as const, data: { features: { friend_fields: true, support_marks: true, saved_searches: true } } })) },
    },
  }
})
vi.mock('@/lib/staff-role', async (original) => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))

import { ApiError } from '@/lib/api'
import { flushListUrlState } from '@/components/shared/list-url-state'
import TagsList from './list'

const group = (id: string, name: string): TagGroup => ({ id, name, color: null, accountId: null, sortOrder: 0 } as unknown as TagGroup)
const A = group('g-a', '来店')
const TAGS: Tag[] = []

async function openMenuItem(name: string, item: RegExp) {
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: `フォルダ「${name}」の操作` })[0]!) })
  const menu = (await screen.findAllByRole('menu', { name: `フォルダ「${name}」の操作` }))[0]!
  await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: item })) })
}

async function renameTo(next: string) {
  await act(async () => { render(<TagsList />) })
  await screen.findAllByRole('button', { name: 'フォルダ「来店」の操作' })
  await openMenuItem('来店', /名前/)
  const dialog = await screen.findByRole('dialog')
  const input = within(dialog).getByRole('textbox', { name: 'フォルダ名' })
  fireEvent.change(input, { target: { value: next } })
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '保存する' })) })
  return { dialog, input: input as HTMLInputElement }
}

beforeEach(() => {
  window.history.replaceState(null, '', '/tags')
  flushListUrlState()
  net.stats.mockResolvedValue({ success: false, error: 'unused' })
  net.list.mockResolvedValue({ success: true, data: TAGS })
  net.groups.mockResolvedValue({ success: true, data: [A] })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('フォルダ名の札は「必須」で、「任意」は出さない', async () => {
  await act(async () => { render(<TagsList />) })
  await screen.findAllByRole('button', { name: 'フォルダ「来店」の操作' })
  await openMenuItem('来店', /名前/)
  const dialog = await screen.findByRole('dialog')
  const input = within(dialog).getByRole('textbox', { name: 'フォルダ名' })
  expect(input.getAttribute('aria-required')).toBe('true')
  expect(dialog.querySelector('[data-required-badge]')?.textContent).toBe('必須')
  expect(dialog.textContent).not.toContain('任意')
})

it('名前の保存が読めない理由で失敗したら、追跡番号と次にすることを出し、入力した名前を残す', async () => {
  net.update.mockRejectedValueOnce(new ApiError(500, 'Internal Server Error', undefined, undefined, 'inc-9'))
  const { dialog, input } = await renameTo('来店（春）')
  await waitFor(() => expect(dialog.querySelector('[data-folder-dialog-error]')?.textContent).toContain('フォルダを保存できませんでした（状態 500）。時間をおいて、もう一度保存してください。入力した内容はそのまま残っています。続くときは、追跡番号 inc-9 を管理者に伝えてください。'))
  expect(dialog.textContent).not.toContain('フォルダを直せませんでした')
  expect(input.value).toBe('来店（春）')
})

it('通信が届かなかったら、接続を確かめてもう一度保存するよう出す', async () => {
  net.update.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  const { dialog, input } = await renameTo('来店（夏）')
  await waitFor(() => expect(dialog.querySelector('[data-folder-dialog-error]')?.textContent).toContain('通信がつながりませんでした。接続を確かめて、もう一度保存してください。'))
  expect(input.value).toBe('来店（夏）')
})

it('ほかの人が先に変えていたら、一覧を読み直して理由を出し、入力は残す', async () => {
  net.update.mockRejectedValueOnce(new ApiError(409, 'フォルダが更新されました', 'VERSION_CONFLICT'))
  const { dialog, input } = await renameTo('来店（秋）')
  await waitFor(() => expect(dialog.querySelector('[data-folder-dialog-error]')?.textContent).toContain('ほかの人が先にこのフォルダを変更しました。最新の内容を確かめてから、もう一度保存してください。'))
  await waitFor(() => expect(net.groups).toHaveBeenCalledTimes(2))
  expect(input.value).toBe('来店（秋）')
})

it('同じ名前があるときは、名前の欄に理由を出す', async () => {
  net.update.mockRejectedValueOnce(new ApiError(409, '同じ名前のフォルダがあります', 'FOLDER_NAME_CONFLICT'))
  const { dialog, input } = await renameTo('購入')
  await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'))
  expect(dialog.textContent).toContain('同じ名前のフォルダがあります。別の名前にしてください。')
})

it('削除が読めない理由で失敗したら、確かめる窓に追跡番号と次にすることを出す', async () => {
  net.remove.mockRejectedValueOnce(new ApiError(500, 'Internal Server Error', undefined, undefined, 'inc-7'))
  await act(async () => { render(<TagsList />) })
  await screen.findAllByRole('button', { name: 'フォルダ「来店」の操作' })
  await openMenuItem('来店', /削除|消す/)
  const dialog = await screen.findByRole('alertdialog', { name: /来店/ })
  await act(async () => { fireEvent.click(within(dialog).getAllByRole('button').find((button) => /削除/.test(button.textContent ?? ''))!) })
  await waitFor(() => expect(dialog.textContent).toContain('フォルダを削除できませんでした（状態 500）。時間をおいて、もう一度削除してください。続くときは、追跡番号 inc-7 を管理者に伝えてください。'))
  expect(screen.getByRole('alertdialog', { name: /来店/ })).toBeTruthy()
})

it('削除で通信が届かなかったら、接続を確かめてもう一度削除するよう出す', async () => {
  net.remove.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await act(async () => { render(<TagsList />) })
  await screen.findAllByRole('button', { name: 'フォルダ「来店」の操作' })
  await openMenuItem('来店', /削除|消す/)
  const dialog = await screen.findByRole('alertdialog', { name: /来店/ })
  await act(async () => { fireEvent.click(within(dialog).getAllByRole('button').find((button) => /削除/.test(button.textContent ?? ''))!) })
  await waitFor(() => expect(dialog.textContent).toContain('通信がつながりませんでした。接続を確かめて、もう一度削除してください。'))
})

it('削除でほかの人が先に変えていたら、一覧を読み直してから理由と次にすることを出す', async () => {
  net.remove.mockRejectedValueOnce(new ApiError(409, 'フォルダが更新されました', 'VERSION_CONFLICT'))
  await act(async () => { render(<TagsList />) })
  await screen.findAllByRole('button', { name: 'フォルダ「来店」の操作' })
  await openMenuItem('来店', /削除|消す/)
  const dialog = await screen.findByRole('alertdialog', { name: /来店/ })
  await act(async () => { fireEvent.click(within(dialog).getAllByRole('button').find((button) => /削除/.test(button.textContent ?? ''))!) })
  await waitFor(() => expect(net.groups).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(dialog.textContent).toContain('ほかの人が先にこのフォルダを変更しました。最新の内容を確かめてから、もう一度削除してください。'))
})

it('成功でない応答の生の文（英語・内部の文）は出さず、理由と次にすることの文にする', async () => {
  net.update.mockResolvedValueOnce({ success: false, error: 'D1_ERROR: internal boom' })
  const { input } = await renameTo('来店（新）')
  await waitFor(() => expect(document.body.textContent).toContain('フォルダを保存できませんでした。時間をおいて、もう一度保存してください。入力した内容はそのまま残っています。'))
  expect(document.body.textContent).not.toContain('internal boom')
  expect(input.value).toBe('来店（新）')
})
