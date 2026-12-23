// @vitest-environment happy-dom
/*
 * タグのフォルダの並び替え。隣との入れ替えは1回の要求で保存し（片方だけ保存されない）、
 * 失敗したら元の並びへ戻して読み直し、理由に合った案内を出す。連打は1回分だけ送る。
 * 保存できても、ほかの人が先に並べ替えていれば読み直した並びを見せて知らせる。
 */
import React, { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Tag, TagGroup } from '@line-crm/shared'

vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

const net = vi.hoisted(() => ({ list: vi.fn(), groups: vi.fn(), stats: vi.fn(), swap: vi.fn(), update: vi.fn(), toast: vi.fn() }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/components/shared/toast', async (original) => ({ ...await original<typeof import('@/components/shared/toast')>(), notifyToast: net.toast }))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: net.list },
      tagGroups: { ...actual.api.tagGroups, list: net.groups, swapOrder: net.swap, update: net.update },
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
const A = group('g-a', '来店'), B = group('g-b', '購入'), C = group('g-c', '興味')
const TAGS: Tag[] = []

const folderOrder = () => [...document.querySelectorAll<HTMLElement>('[aria-label^="フォルダ「"][aria-label$="」の操作"]')]
  .map((button) => button.getAttribute('aria-label')!.replace(/^フォルダ「|」の操作$/g, ''))
  .filter((name, index, all) => all.indexOf(name) === index && name !== 'すべて' && name !== '未分類')
async function pressDown(name: string) {
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: `フォルダ「${name}」の操作` })[0]!) })
  const menu = (await screen.findAllByRole('menu', { name: `フォルダ「${name}」の操作` }))[0]!
  await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: '並べ替える（下へ）' })) })
}

beforeEach(() => {
  window.history.replaceState(null, '', '/tags')
  flushListUrlState()
  net.stats.mockResolvedValue({ success: false, error: 'unused' })
  net.list.mockResolvedValue({ success: true, data: TAGS })
  net.groups.mockResolvedValue({ success: true, data: [A, B, C] })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('下へは隣と1回の要求で入れ替え、片方ずつの更新は送らず、保存後に読み直す', async () => {
  net.swap.mockResolvedValue({ success: true, data: { swapped: ['g-a', 'g-b'] } })
  await act(async () => { render(<TagsList />) })
  await waitFor(() => expect(folderOrder()).toEqual(['来店', '購入', '興味']))
  net.groups.mockResolvedValue({ success: true, data: [B, A, C] })
  await pressDown('来店')
  await waitFor(() => expect(net.swap).toHaveBeenCalledExactlyOnceWith('g-a', 'g-b', null))
  expect(net.update).not.toHaveBeenCalled()
  await waitFor(() => expect(net.groups).toHaveBeenCalledTimes(2))
  expect(folderOrder()).toEqual(['購入', '来店', '興味'])
})

it('保存の途中で続けて押しても、入れ替えは1回だけ送る', async () => {
  let finish: (value: unknown) => void = () => {}
  net.swap.mockReturnValue(new Promise((resolve) => { finish = resolve }))
  await act(async () => { render(<TagsList />) })
  await waitFor(() => expect(folderOrder()).toEqual(['来店', '購入', '興味']))
  await pressDown('来店')
  await pressDown('来店')
  expect(net.swap).toHaveBeenCalledTimes(1)
  await act(async () => { finish({ success: true, data: { swapped: ['g-a', 'g-b'] } }) })
})

it('ほかの人と食い違って保存できなければ元の並びへ戻して読み直し、読み直してから並べ替える案内を出す', async () => {
  net.swap.mockRejectedValue(new ApiError(409, 'フォルダが更新されました', 'VERSION_CONFLICT'))
  await act(async () => { render(<TagsList />) })
  await waitFor(() => expect(folderOrder()).toEqual(['来店', '購入', '興味']))
  net.groups.mockResolvedValue({ success: true, data: [C, A, B] })
  await pressDown('来店')
  await waitFor(() => expect(net.groups).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(folderOrder()).toEqual(['興味', '来店', '購入']))
  expect(net.toast).toHaveBeenCalledWith('ほかの人が先にフォルダを変更しました。読み直してから並べ替えてください。', expect.objectContaining({ tone: 'error' }))
})

it('保存の失敗で読み直しもできなければ、楽観的な並びのままにせず元の並びへ戻す', async () => {
  net.swap.mockRejectedValue(new ApiError(500, 'Internal Server Error'))
  await act(async () => { render(<TagsList />) })
  await waitFor(() => expect(folderOrder()).toEqual(['来店', '購入', '興味']))
  net.groups.mockRejectedValue(new TypeError('Failed to fetch'))
  await pressDown('来店')
  await waitFor(() => expect(net.toast).toHaveBeenCalled())
  expect(folderOrder()).toEqual(['来店', '購入', '興味'])
  expect(String(net.toast.mock.calls[0]![0])).toContain('並び順を保存できませんでした')
})

it('保存できても、ほかの人が先に並べ替えていたら読み直した並びを見せて知らせる', async () => {
  net.swap.mockResolvedValue({ success: true, data: { swapped: ['g-a', 'g-b'] } })
  await act(async () => { render(<TagsList />) })
  await waitFor(() => expect(folderOrder()).toEqual(['来店', '購入', '興味']))
  net.groups.mockResolvedValue({ success: true, data: [C, B, A] })
  await pressDown('来店')
  await waitFor(() => expect(folderOrder()).toEqual(['興味', '購入', '来店']))
  expect(net.toast).toHaveBeenCalledWith('ほかの人もフォルダを並べ替えていたため、最新の並びを表示しました。', expect.objectContaining({ tone: 'info' }))
})
