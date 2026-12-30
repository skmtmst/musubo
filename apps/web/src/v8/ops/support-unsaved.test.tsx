import { within } from '@testing-library/react'
import { favoriteFiltersMenu } from '@/test-utils/favorite-filters'
// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { requestUnsavedAction } from '@/lib/unsaved-action'
import { resetListUrlState } from '@/components/shared/list-url-state'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: () => {} }),
  usePathname: () => '/ops/support',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a> }))

const net = vi.hoisted(() => ({ tickets: vi.fn(), ticket: vi.fn(), saveDraft: vi.fn() }))
const mkTicket = (i: number) => ({
  id: `t${i}`, ticketNo: i, ticketLabel: `#${i}`, tenantId: 'ten', tenantName: `契約先${i}`, tenantPlanKey: null, tenantPlanStatus: 'active',
  tenantStatus: 'active', staffId: null, staffName: '担当', staffRole: null, staffEmailRegistered: true, kind: 'usage', kindLabel: '使い方',
  subject: `件名${i}`, subjectAuto: false, body: '本文', attachments: [], stage: 'new', stageLabel: '新規', priority: 'medium',
  priorityLabel: '中', channel: 'admin', channelLabel: '管理画面', assigneeStaffId: null, replyCount: 0, firstRepliedAt: null,
  lastMessageAt: '2026-10-01T00:00:00Z', resolvedAt: null, closedAt: null, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
})

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      ops: {
        ...actual.api.ops,
        support: {
          ...actual.api.ops.support,
          summary: async () => ({ success: true, data: { byStage: { all: 2, new: 2, in_progress: 0, waiting: 0, resolved: 0, closed: 0 }, kpis: null } }),
          tickets: (...args: unknown[]) => net.tickets(...args),
          ticket: (...args: unknown[]) => net.ticket(...args),
          saveDraft: (...args: unknown[]) => net.saveDraft(...args),
        },
      },
    },
  }
})
vi.mock('./use-ops-read-only', () => ({ useOpsReadOnly: () => false, useOpsReadOnlyState: () => 'writer' as const }))

import OpsSupportV8 from './support'

beforeEach(() => {
  resetListUrlState()
  window.history.replaceState(null, '', '/ops/support')
  net.tickets.mockResolvedValue({ success: true, data: [mkTicket(1), mkTicket(2)], total: 2 })
  net.ticket.mockImplementation(async (id: string) => ({
    success: true,
    data: { ticket: mkTicket(Number(id.slice(1))), messages: [], draft: null, tenant: {} },
  }))
  net.saveDraft.mockResolvedValue({ success: true, data: { body: '書きかけの返事', updatedAt: '2026-10-01T00:01:00Z' } })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

async function changeListFilter(filter: 'stage' | 'priority' | 'sort' | 'query') {
  if (filter === 'query') {
    fireEvent.change(screen.getByLabelText('チケットを探す'), { target: { value: '別件' } })
    return
  }
  const labels = { stage: '状態で絞る', priority: '優先度で絞る', sort: '並び替え' }
  const options = { stage: /^対応中/, priority: /^低$/, sort: /^古い順$/ }
  if (filter === 'sort') {
    fireEvent.click(screen.getByRole('button', { name: '並び' }))
    const option = await screen.findByRole('option', { name: options[filter] })
    fireEvent.click(option.querySelector('button')!)
  } else {
    fireEvent.click(within(favoriteFiltersMenu()).getByRole('menuitem', { name: options[filter] }))
  }
}

test.each(['stage', 'priority', 'sort', 'query'] as const)('%sを変える前に書きかけを確認し、取り消すと返信と一覧条件を残す', async (filter) => {
  const second = { ...mkTicket(2), stage: 'in_progress', stageLabel: '対応中', priority: 'low', priorityLabel: '低' }
  net.tickets.mockImplementation(async (options) => ({
    success: true,
    data: options.stage === 'in_progress' || options.priority === 'low' || options.sort === 'oldest' || options.q === '別件'
      ? [second] : [mkTicket(1), second],
    total: 2,
  }))
  net.ticket.mockImplementation(async (id: string) => ({ success: true, data: { ticket: id === 't2' ? second : mkTicket(1), messages: [], draft: null, tenant: {} } }))
  render(<OpsSupportV8 />)
  fireEvent.change(await screen.findByLabelText('返信'), { target: { value: 'まだ送っていない返事' } })
  const initialRequests = net.tickets.mock.calls.length

  await changeListFilter(filter)
  await screen.findByRole('dialog', { name: '保存していない変更があります' })
  expect(net.tickets).toHaveBeenCalledTimes(initialRequests)
  expect(net.ticket).not.toHaveBeenCalledWith('t2')
  fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))
  expect((screen.getByLabelText('返信') as HTMLTextAreaElement).value).toBe('まだ送っていない返事')
  expect((screen.getByLabelText('チケットを探す') as HTMLInputElement).value).toBe('')
  expect(net.tickets).toHaveBeenCalledTimes(initialRequests)

  // 同じ操作をやり直し、破棄を選んだときだけ次の条件で取得する。
  await changeListFilter(filter)
  await screen.findByRole('dialog', { name: '保存していない変更があります' })
  fireEvent.click(screen.getByRole('button', { name: '保存せずに移る' }))
  await waitFor(() => expect(net.ticket).toHaveBeenCalledWith('t2'))
  await waitFor(() => expect((screen.getByLabelText('返信') as HTMLTextAreaElement).value).toBe(''))
  expect(net.tickets).toHaveBeenLastCalledWith(expect.objectContaining({
    [filter === 'query' ? 'q' : filter]: { stage: 'in_progress', priority: 'low', sort: 'oldest', query: '別件' }[filter],
  }))
})

test('一覧の返事を待つ間に返信を書き始めても、自動で別チケットへ切り替えない', async () => {
  let finishList!: (value: { success: true; data: ReturnType<typeof mkTicket>[]; total: number }) => void
  net.tickets.mockImplementation((options) => options.sort === 'oldest'
    ? new Promise((resolve) => { finishList = resolve })
    : Promise.resolve({ success: true, data: [mkTicket(1), mkTicket(2)], total: 2 }))
  render(<OpsSupportV8 />)
  await screen.findByLabelText('返信')
  await changeListFilter('sort')
  await waitFor(() => expect(finishList).toBeTypeOf('function'))
  fireEvent.change(screen.getByLabelText('返信'), { target: { value: '取得中に書き始めた返事' } })
  await act(async () => { finishList({ success: true, data: [mkTicket(2)], total: 1 }) })
  expect((screen.getByLabelText('返信') as HTMLTextAreaElement).value).toBe('取得中に書き始めた返事')
  expect(net.ticket).not.toHaveBeenCalledWith('t2')
  fireEvent.click(screen.getByRole('button', { name: /件名2/ }))
  await screen.findByRole('dialog', { name: '保存していない変更があります' })
})

test.each(['stage', 'priority', 'sort', 'query'] as const)('%sの条件が変わらない操作では返信の破棄確認を出さない', async (filter) => {
  render(<OpsSupportV8 />)
  fireEvent.change(await screen.findByLabelText('返信'), { target: { value: '消さない返事' } })
  const initialRequests = net.tickets.mock.calls.length
  if (filter === 'query') {
    fireEvent.change(screen.getByLabelText('チケットを探す'), { target: { value: '未確定' } })
    fireEvent.click(screen.getByRole('button', { name: '検索語を消す' }))
  } else {
    const labels = { stage: '状態で絞る', priority: '優先度で絞る', sort: '並び替え' }
    const options = { stage: /^すべて/, priority: /^優先度$/, sort: /^並び$/ }
    if (filter === 'sort') {
      fireEvent.click(screen.getByRole('button', { name: '並び' }))
      const option = await screen.findByRole('option', { name: '優先度順' })
      fireEvent.click(option.querySelector('button')!)
    } else {
      fireEvent.click(within(favoriteFiltersMenu()).getByRole('menuitem', { name: filter === 'stage' ? /^すべて/ : '優先度' }))
    }
  }
  expect(screen.queryByRole('dialog', { name: '保存していない変更があります' })).toBeNull()
  expect((screen.getByLabelText('返信') as HTMLTextAreaElement).value).toBe('消さない返事')
  expect(net.tickets).toHaveBeenCalledTimes(initialRequests)
})

test('返信の入力途中に別チケットへ移る・画面を離れるときは未保存の確認を出し、下書き保存後は確認を出さない', async () => {
  render(<OpsSupportV8 />)
  const box = await screen.findByLabelText('返信') as HTMLTextAreaElement
  fireEvent.change(box, { target: { value: '書きかけの返事' } })

  // 別チケットをクリックすると確認ダイアログが出る。
  fireEvent.click(screen.getByRole('button', { name: /件名2/ }))
  const dialog = await screen.findByRole('dialog', { name: '保存していない変更があります' })
  expect(dialog).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))
  expect(screen.queryByRole('dialog', { name: '保存していない変更があります' })).toBeNull()
  expect((screen.getByLabelText('返信') as HTMLTextAreaElement).value).toBe('書きかけの返事')

  // 画面外への移動要求でも確認ダイアログが出る。
  const leaveAction = vi.fn()
  await act(async () => { requestUnsavedAction(leaveAction) })
  await screen.findByRole('dialog', { name: '保存していない変更があります' })
  expect(leaveAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))

  // 下書き保存した後は未保存の確認を出さずに移動できる。
  const saveButton = screen.getByRole('button', { name: '下書き保存' }) as HTMLButtonElement
  fireEvent.click(saveButton)
  await waitFor(() => expect(net.saveDraft).toHaveBeenCalledWith('t1', '書きかけの返事'))
  await waitFor(() => expect(saveButton.disabled).toBe(false))
  await act(async () => { requestUnsavedAction(leaveAction) })
  expect(leaveAction).toHaveBeenCalledTimes(1)
})

test('差出人を確かめられないメールは印と知らせを出し、前のやり取りを開ける。返信した後は、自動の返事の説明を消す', async () => {
  const lead = { company: '', email: 'suzuki@example.jp', source: null, replyFrom: 'contact@musubo.jp', spamReason: null, unverified: true }
  const unverified = { ...mkTicket(2), lead: { ...lead, follows: { id: 't1', ticketLabel: '#MB-0001' } } }
  const answered = { ...mkTicket(1), replyCount: 1, lead: { ...lead, follows: null } }
  net.tickets.mockResolvedValue({ success: true, data: [unverified, answered], total: 2 })
  net.ticket.mockImplementation(async (id: string) => ({ success: true, data: { ticket: id === 't1' ? answered : unverified, messages: [], draft: null, tenant: {} } }))
  render(<OpsSupportV8 />)
  expect(await screen.findByText(/#MB-0001 の続きかもしれません。差出人が本物か確かめられないメールです。.*受け付けのメールは送っていません。/)).toBeTruthy()
  expect(screen.getAllByText('差出人は未確認')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: '前のやり取りを開く' }))
  await waitFor(() => expect(net.ticket).toHaveBeenLastCalledWith('t1'))
  await waitFor(() => expect(screen.queryByText(/受け付けのメールは送っていません/)).toBeNull())
  expect(screen.getByText(/差出人が本物か確かめられないメールです/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: '前のやり取りを開く' })).toBeNull()
})
