// @vitest-environment happy-dom
/* 友だち情報欄のフォルダ。削除・並べ替えに失敗したら、理由と次にすることを出す。 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ list: vi.fn(), stats: vi.fn(), folders: vi.fn(), remove: vi.fn(), swap: vi.fn() }))
vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/lib/staff-role', async (original) => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      friendFields: { ...actual.api.friendFields, list: net.list, stats: net.stats },
      folders: { ...actual.api.folders, list: net.folders, delete: net.remove, swapOrder: net.swap },
    },
  }
})

import { ApiError } from '@/lib/api'
import { useFieldsTab } from './use-fields-tab'

const folder = (id: string, name: string, displayOrder: number) => ({ id, kind: 'friend_field', name, parentId: null, displayOrder, color: null, createdAt: '', updatedAt: '' })

beforeEach(() => {
  net.list.mockResolvedValue({ success: true, data: [] })
  net.stats.mockResolvedValue({ success: false, error: 'unused' })
  net.folders.mockResolvedValue({ success: true, data: [folder('fo-a', '基本', 0), folder('fo-b', '好み', 1)] })
})
afterEach(() => { vi.clearAllMocks() })

async function mount() {
  const view = renderHook(() => useFieldsTab({ accountId: 'acc-1', canEdit: true }))
  await waitFor(() => expect(view.result.current.folders).toHaveLength(2))
  return view
}

it('削除が読めない理由で失敗したら、追跡番号と次にすることを出す', async () => {
  net.remove.mockRejectedValueOnce(new ApiError(500, 'Internal Server Error', undefined, undefined, 'inc-81'))
  const { result } = await mount()
  act(() => { result.current.setDeletingFolder(result.current.folders[0]!) })
  await act(async () => { await result.current.removeFolder() })
  expect(result.current.folderError).toBe('フォルダを削除できませんでした（状態 500）。時間をおいて、もう一度削除してください。続くときは、追跡番号 inc-81 を管理者に伝えてください。')
})

it('並べ替えでほかの人が先に変えていたら、読み直して並べ替える案内を出し、並びを読み直す', async () => {
  net.swap.mockRejectedValueOnce(new ApiError(409, 'フォルダが更新されました', 'VERSION_CONFLICT'))
  const { result } = await mount()
  const before = net.folders.mock.calls.length
  const row = result.current.folderRows.find((entry) => entry.kind === 'folder' && entry.label === '基本') as { onMoveDown?: () => void }
  await act(async () => { row.onMoveDown?.() })
  await waitFor(() => expect(result.current.folderError).toBe('ほかの人が先にフォルダを変更しました。読み直してから並べ替えてください。'))
  await waitFor(() => expect(net.folders.mock.calls.length).toBeGreaterThan(before))
})
