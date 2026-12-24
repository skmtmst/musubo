// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import RemindersList from './list'

const net = vi.hoisted(() => ({ read: vi.fn(), update: vi.fn(), remove: vi.fn(), folders: vi.fn(), stats: vi.fn(), hold: false, account: 'account-a', toast: vi.fn() }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, fetchApi: net.read, api: { ...actual.api,
    reminders: { ...actual.api.reminders, update: net.update, delete: net.remove },
    folders: { ...actual.api.folders, list: net.folders }, listStats: { get: net.stats },
  } }
})
vi.mock('@/lib/undoable', async original => {
  const actual = await original<typeof import('@/lib/undoable')>()
  const { scheduledConfirmation } = await import('@/test-utils/confirmed-undo-test-handle')
  return { ...actual, runUndoable: (options: Parameters<typeof actual.runUndoable>[0] & { confirmation?: boolean }) => {
    if (!options.confirmation) return actual.runUndoable(options)
    const scheduled = scheduledConfirmation(options)
    if (!net.hold) void Promise.resolve().then(() => scheduled.execute()).catch(() => {})
    return scheduled.handle
  } }
})
vi.mock('@/components/shared/toast', async original => ({ ...(await original<typeof import('@/components/shared/toast')>()), notifyToast: net.toast }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: net.account, loading: false }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }), useSearchParams: () => new URLSearchParams(''), usePathname: () => '/reminders' }))
const rows = ['r1', 'r2'].map((id, index) => ({ id, lineAccountId: 'account-a', name: `お知らせ${index + 1}`, isActive: true, lifecycleStatus: 'published', folderId: null, stepCount: 1, displayOrder: index, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z', plannedDeliveries: 1 }))
beforeEach(() => {
  vi.clearAllMocks(); net.hold = false; net.account = 'account-a'; verifiedStaffRole('owner')
  window.history.replaceState(null, '', '/reminders')
  net.read.mockResolvedValue({ success: true, data: { items: rows, total: 2, limit: 20, sort: [] } })
  net.folders.mockResolvedValue({ success: true, data: [{ id: 'folder-a', name: '確認用' }], unfiledCount: 2 })
  net.stats.mockResolvedValue({ success: true, data: { reminders: { total: 2, active: 2, waiting: 2, sentThisMonth: 0, failed: 0 } } })
  net.update.mockResolvedValue({ success: true, data: {} })
})
afterEach(() => { cleanup(); verifiedStaffRole(null) })


const rowCheck = (name: string) => within(screen.getByText(name).closest('tr')!).getByRole('checkbox')
const toastTexts = () => net.toast.mock.calls.map(call => String(call[0]))

it('まとめて止める窓で1件目の返事を待つ間に店を切り替えたら、止まったことを知らせる', async () => {
  let release!: (value: unknown) => void
  net.update.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  const view = render(<RemindersList />)
  await screen.findByText('お知らせ1')
  fireEvent.click(rowCheck('お知らせ1'))
  fireEvent.click(rowCheck('お知らせ2'))
  fireEvent.click(screen.getByRole('button', { name: '止める', exact: true }))
  const dialog = await screen.findByRole('dialog', { name: '2 件のリマインダを停止しますか？' })
  await act(async () => { fireEvent.click(within(dialog).getAllByRole('button').find(button => button.textContent?.includes('停止'))!) })
  await waitFor(() => expect(net.update).toHaveBeenCalledTimes(1))
  net.account = 'account-b'; view.rerender(<RemindersList />)
  await act(async () => { release({ success: true, data: {} }) })
  await waitFor(() => expect(toastTexts().some(text => text.includes('残り1件はしていません'))).toBe(true))
  expect(net.update).toHaveBeenCalledTimes(1)
})

it('まとめて再開の途中で書けなくなったら、止まった知らせを1回だけ出し、失敗の知らせは重ねない', async () => {
  net.read.mockResolvedValue({ success: true, data: { items: rows.map(row => ({ ...row, isActive: false, lifecycleStatus: 'stopped' })), total: 2, limit: 20, sort: [] } })
  let release!: (value: unknown) => void
  net.update.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  render(<RemindersList />)
  await screen.findByText('お知らせ1')
  fireEvent.click(rowCheck('お知らせ1'))
  fireEvent.click(rowCheck('お知らせ2'))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '再開', exact: true })) })
  await waitFor(() => expect(net.update).toHaveBeenCalledTimes(1))
  act(() => verifiedStaffRole('viewer'))
  await act(async () => { release({ success: true, data: {} }) })
  await waitFor(() => expect(toastTexts().some(text => text.includes('残り1件はしていません'))).toBe(true))
  await act(async () => { await Promise.resolve() })
  expect(toastTexts().filter(text => text.includes('残り1件はしていません'))).toHaveLength(1)
  expect(toastTexts()).not.toContain('再開できませんでした。')
  expect(net.update).toHaveBeenCalledTimes(1)
})
