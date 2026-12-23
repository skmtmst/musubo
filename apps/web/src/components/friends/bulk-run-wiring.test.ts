// @vitest-environment happy-dom
import React from 'react'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import { canRetry, canUndo } from './bulk-run-view'

const mocks = vi.hoisted(() => ({
  bulkPreview: vi.fn(),
  bulkCreate: vi.fn(),
  bulkGet: vi.fn(),
  bulkRetry: vi.fn(),
  bulkUndo: vi.fn(),
  tagsList: vi.fn(),
  marksList: vi.fn(),
  scenariosList: vi.fn(),
  staffList: vi.fn(),
  fieldsList: vi.fn(),
  remindersList: vi.fn(),
}))

vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    api: {
      ...actual.api,
      friends: {
        ...actual.api.friends,
        bulkPreview: mocks.bulkPreview,
        bulkCreate: mocks.bulkCreate,
        bulkGet: mocks.bulkGet,
        bulkRetry: mocks.bulkRetry,
        bulkUndo: mocks.bulkUndo,
      },
      tags: { ...actual.api.tags, list: mocks.tagsList },
      supportMarks: { ...actual.api.supportMarks, list: mocks.marksList },
      scenarios: { ...actual.api.scenarios, list: mocks.scenariosList },
      staff: { ...actual.api.staff, list: mocks.staffList },
      friendFields: { ...actual.api.friendFields, list: mocks.fieldsList },
      reminders: { ...actual.api.reminders, list: mocks.remindersList },
    },
  }
})

import BulkRunDialog from '@/test-utils/friends-bulk-run-dialog'

const DIALOG_SRC = readFileSync(join(__dirname, 'bulk-run-dialog.tsx'), 'utf8')
const PAGE_SRC = readFileSync(join(__dirname, '..', '..', 'app', 'friends', 'page.tsx'), 'utf8')
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const BASE_PROPS = () => ({
  open: true,
  friendIds: ['f-1', 'f-2'],
  selectedFriends: [
    { id: 'f-1', displayName: '山田太郎', firstTrackedLinkName: null, assignedOperatorName: null, tags: [] },
    { id: 'f-2', displayName: '佐藤花子', firstTrackedLinkName: null, assignedOperatorName: null, tags: [] },
  ] as never,
  // 一括付与の候補は今の店・使用中・手で付けられるタグだけ（API の形に合わせる）。
  tags: [{ id: 't-1', name: 'VIP', lineAccountId: 'acc-1', manualAssignmentAllowed: true, status: 'active' as const }],
  accountId: 'acc-1',
  onClose: vi.fn(),
  onDone: vi.fn(),
})

const PREVIEW_OK = {
  success: true as const,
  data: {
    selectedCount: 2,
    targetCount: 1,
    excludedCount: 1,
    accountBreakdown: [{ lineAccountId: 'acc-1', count: 1 }],
    exclusions: [{ reason: 'ブロック中', count: 1 }],
    reversible: true,
    sample: [{ friendId: 'secret-friend-id-1', displayName: null }],
  },
}

const RUN_DETAIL = (status: 'queued' | 'running' | 'success') => ({
  success: true as const,
  data: {
    id: 'run-202',
    status,
    operation: { kind: 'add_tag' as const, tagId: 't-1' },
    targetCount: 1,
    successCount: status === 'success' ? 1 : 0,
    temporaryFailureCount: 0,
    permanentFailureCount: 0,
    skippedCount: 0,
    reversible: true,
    undoneAt: null,
    items: [{ friendId: 'secret-friend-id-1', displayName: null, status: status === 'success' ? 'success' : 'pending', reason: null }],
  },
})

function chooseVipTagAndProceed(): HTMLButtonElement {
  fireEvent.click(screen.getByRole('button', { name: 'どのタグ' }))
  fireEvent.click(screen.getByRole('radio', { name: /VIP/ }))
  fireEvent.click(screen.getByRole('button', { name: '選択する' }))
  const nextBtn = screen.getByRole('button', { name: /実行内容を確認/ }) as HTMLButtonElement
  expect(nextBtn.disabled).toBe(false)
  fireEvent.click(nextBtn)
  return nextBtn
}

beforeEach(() => {
  mocks.tagsList.mockResolvedValue({ success: true, data: [{ id: 't-1', name: 'VIP' }] })
  mocks.marksList.mockResolvedValue({ success: true, data: [] })
  mocks.scenariosList.mockResolvedValue({ success: true, data: [] })
  mocks.staffList.mockResolvedValue({ success: true, data: [] })
  mocks.fieldsList.mockResolvedValue({ success: true, data: [] })
  mocks.remindersList.mockResolvedValue({ success: true, data: [] })
  mocks.bulkPreview.mockResolvedValue(PREVIEW_OK)
  mocks.bulkCreate.mockResolvedValue({ success: true, data: { id: 'run-202', status: 'queued' } })
  mocks.bulkGet.mockResolvedValue(RUN_DETAIL('success'))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('友だち一括操作ダイアログの配線と安全契約', () => {
  it('IAf7jノードを持ち、開いた時点では書き込み・プレビューAPIを呼ばない', () => {
    render(React.createElement(BulkRunDialog, BASE_PROPS()))
    expect(document.querySelector('[data-design-node="IAf7j"]')).not.toBeNull()
    expect(mocks.bulkPreview).not.toHaveBeenCalled()
    expect(mocks.bulkCreate).not.toHaveBeenCalled()
    expect(mocks.bulkRetry).not.toHaveBeenCalled()
    expect(mocks.bulkUndo).not.toHaveBeenCalled()
    expect(PAGE_SRC).not.toContain('canRunBulk(selectedAccount')
    expect(DIALOG_SRC).not.toContain('Date.now()')
    expect(DIALOG_SRC).not.toContain('api.friends.bulkGet(detail.id)')
  })

  it('権限不足(403)では必ず確認操作からforbidden状態を表示し、対象見本や個人情報を描かない', async () => {
    mocks.bulkPreview.mockRejectedValueOnce(new ApiError(403, 'forbidden'))
    render(React.createElement(BulkRunDialog, BASE_PROPS()))
    chooseVipTagAndProceed()

    await waitFor(() => expect(mocks.bulkPreview).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(document.querySelector('[data-list-state="forbidden"]')).not.toBeNull())
    expect(document.body.textContent).toContain('まとめて操作する権限がありません')
    expect(document.body.textContent).not.toContain('secret-friend-id-1')
    expect(document.body.textContent).not.toContain('ブロック中')
  })

  it('応答不明時の再試行では同じUUID送信キーを再利用し、二重実行を防ぐ', async () => {
    mocks.bulkCreate
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockResolvedValueOnce({ success: true, data: { id: 'run-202', status: 'queued' } })

    render(React.createElement(BulkRunDialog, BASE_PROPS()))
    chooseVipTagAndProceed()

    const execBtn = await screen.findByRole('button', { name: /1人に実行する/ })
    fireEvent.click(execBtn)
    await waitFor(() => expect(mocks.bulkCreate).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())

    const firstKey = mocks.bulkCreate.mock.calls[0]?.[2]?.idempotencyKey
    expect(firstKey).toMatch(UUID_PATTERN)

    fireEvent.click(screen.getByRole('button', { name: /1人に実行する/ }))
    await waitFor(() => expect(mocks.bulkCreate).toHaveBeenCalledTimes(2))
    const secondKey = mocks.bulkCreate.mock.calls[1]?.[2]?.idempotencyKey
    expect(secondKey).toBe(firstKey)
  })

  it('受付中(202・running)を完了扱いせず、確定(success)するまでbulkGetで読み直す', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mocks.bulkGet
      .mockResolvedValueOnce(RUN_DETAIL('running'))
      .mockResolvedValueOnce(RUN_DETAIL('success'))

    render(React.createElement(BulkRunDialog, BASE_PROPS()))
    chooseVipTagAndProceed()

    const execBtn = await screen.findByRole('button', { name: /1人に実行する/ })
    fireEvent.click(execBtn)

    await waitFor(() => expect(mocks.bulkGet).toHaveBeenCalledTimes(1))
    expect(mocks.bulkGet).toHaveBeenCalledWith('run-202')
    // running の段階では確定していないため「取り消す」操作を出さない
    expect(screen.queryByRole('button', { name: '取り消す' })).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(800)
    })

    await waitFor(() => expect(mocks.bulkGet).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByRole('button', { name: '取り消す' })).toBeTruthy())
    expect(document.body.textContent).not.toContain('secret-friend-id-1')
  })

  it('書き込み中に対象やアカウントが切り替わったら、古い書き込み結果を新しい画面へ反映しない', async () => {
    let resolveCreate!: (value: { success: true; data: { id: string; status: string } }) => void
    mocks.bulkCreate.mockImplementationOnce(() => new Promise((resolve) => { resolveCreate = resolve }))

    const initialProps = BASE_PROPS()
    const view = render(React.createElement(BulkRunDialog, initialProps))
    chooseVipTagAndProceed()

    const execBtn = await screen.findByRole('button', { name: /1人に実行する/ })
    fireEvent.click(execBtn)
    await waitFor(() => expect(mocks.bulkCreate).toHaveBeenCalledTimes(1))

    // 書き込み応答を待っている間に別のアカウントへ切り替える
    view.rerender(React.createElement(BulkRunDialog, {
      ...initialProps,
      accountId: 'acc-2',
      friendIds: ['f-9', 'f-10'],
    }))

    await act(async () => {
      resolveCreate({ success: true, data: { id: 'run-stale', status: 'queued' } })
      await Promise.resolve()
    })

    // 古い結果のポーリングを始めず、新しい画面は手順1（操作を選ぶ）のまま
    expect(mocks.bulkGet).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /実行内容を確認/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '取り消す' })).toBeNull()
  })

  it('名前未登録を表示し、内部IDを出さず、再試行・取消条件を正しく判定する', () => {
    expect(canRetry({ status: 'partial', temporaryFailureCount: 1 } as never)).toBe(true)
    expect(canRetry({ status: 'success', temporaryFailureCount: 0 } as never)).toBe(false)
    expect(canUndo({ status: 'success', reversible: true, undoneAt: null, successCount: 1 } as never)).toBe(true)
    expect(canUndo({ status: 'success', reversible: false, undoneAt: null, successCount: 1 } as never)).toBe(false)
    expect(DIALOG_SRC).not.toMatch(/>\{item\.friendId\}/)
    expect(DIALOG_SRC).not.toMatch(/\{item\.friendId\}</)
    expect(DIALOG_SRC).not.toMatch(/>\{detail\.id\}/)
  })
})
