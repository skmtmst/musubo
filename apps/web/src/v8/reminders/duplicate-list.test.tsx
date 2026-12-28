// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { ApiError } from '@/lib/api/transport/errors'
import RemindersList from './list'

const net = vi.hoisted(() => ({ read: vi.fn(), duplicate: vi.fn(), toast: vi.fn() }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, fetchApi: net.read, api: { ...actual.api,
    reminders: { ...actual.api.reminders, duplicate: net.duplicate },
    folders: { ...actual.api.folders, list: async () => ({ success: true, data: [], unfiledCount: 3 }) },
    listStats: { get: async () => ({ success: true, data: { reminders: { total: 3, active: 1, waiting: 0, sentThisMonth: 0, failed: 0 } } }) },
  } }
})
vi.mock('@/components/shared/toast', async original => ({ ...(await original<typeof import('@/components/shared/toast')>()), notifyToast: net.toast }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', loading: false }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }), useSearchParams: () => new URLSearchParams(''), usePathname: () => '/reminders' }))

const row = (id: string, name: string, lifecycleStatus: string, isActive: boolean) => ({ id, lineAccountId: 'account-a', name, isActive, lifecycleStatus, folderId: null, stepCount: 1, displayOrder: 0, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z', plannedDeliveries: 0 })
const rows = [row('live', '公開中の案内', 'published', true), row('stopped', '停止中の案内', 'stopped', false), row('draft', '下書きの案内', 'draft', false)]

beforeEach(() => {
  vi.clearAllMocks(); verifiedStaffRole('owner')
  window.history.replaceState(null, '', '/reminders')
  net.read.mockResolvedValue({ success: true, data: { items: rows, total: 3, limit: 20, sort: [] } })
})
afterEach(() => { cleanup(); verifiedStaffRole(null) })

async function pressDuplicate(name: string) {
  const line = (await screen.findByText(name)).closest('tr')!
  fireEvent.click(within(line).getAllByRole('button').find(button => button.getAttribute('aria-haspopup') === 'menu')!)
  fireEvent.click(await screen.findByRole('menuitem', { name: '複製する' }))
}

it.each([
  ['公開中の案内', 'live', 'published', '公開した内容を写して、下書きを作りました'],
  ['停止中の案内', 'stopped', 'published', '公開した内容を写して、下書きを作りました'],
  ['下書きの案内', 'draft', 'draft', '複製しました'],
])('%s を複製すると、作れたことを伝えて一覧を読み直す', async (name, id, copiedFrom, text) => {
  net.duplicate.mockResolvedValue({ success: true, data: { reminderId: 'copy', folderCleared: false, copiedFrom } })
  render(<RemindersList />)
  await pressDuplicate(name)
  await waitFor(() => expect(net.toast).toHaveBeenCalledWith(text, { tone: 'success' }))
  expect(net.duplicate.mock.calls.map(call => call.slice(0, 2))).toEqual([[id, `${name} のコピー`]])
  await waitFor(() => expect(net.read.mock.calls.length).toBeGreaterThan(1))
})

it('複製できる内容が無い時は、理由をそのまま伝える', async () => {
  const reason = 'このリマインダには複製できる内容がまだありません。編集画面で一度保存してから、もう一度複製してください。'
  net.duplicate.mockRejectedValue(Object.assign(new ApiError(404, reason), { name: 'ApiError' }))
  render(<RemindersList />)
  await pressDuplicate('停止中の案内')
  await waitFor(() => expect(net.toast.mock.calls).toEqual([[reason, { tone: 'error' }]]))
})
