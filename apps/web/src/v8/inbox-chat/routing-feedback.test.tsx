// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

const fx = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  applyUnassigned: vi.fn(),
  assignmentJob: vi.fn(),
  staffList: vi.fn(),
  notify: vi.fn(),
  close: vi.fn(),
  saved: vi.fn(),
}))

vi.mock('@/components/shared/toast', () => ({ notifySaved: fx.notify }))
vi.mock('@/lib/api/helpers/gap1', () => ({
  inboxRoutingApi: {
    get: (...args: unknown[]) => fx.get(...args),
    save: (...args: unknown[]) => fx.save(...args),
    applyUnassigned: (...args: unknown[]) => fx.applyUnassigned(...args),
    assignmentJob: (...args: unknown[]) => fx.assignmentJob(...args),
  },
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: { list: (...args: unknown[]) => fx.staffList(...args) },
      notifications: { teams: { list: async () => ({ success: true, data: [] }) } },
    },
  }
})

import Drawer from './routing-drawer'

const view = (accountId = 'A') => <Drawer open accountId={accountId} onClose={fx.close} onSaved={fx.saved} />

beforeEach(() => {
  vi.clearAllMocks()
  fx.get.mockReset().mockResolvedValue({
    data: { strategy: 'none', targets: [], enabled: false, firstResponseMinutes: 30, businessHoursOnly: false, escalateTeamId: null, version: 1, unassignedCount: 4 },
  })
  fx.save.mockReset().mockResolvedValue({ data: { version: 2 } })
  fx.applyUnassigned.mockReset().mockResolvedValue({
    data: { id: 'job-1', status: 'succeeded', assigned: 3, skipped: 1, total: 4 },
  })
  fx.assignmentJob.mockReset()
  fx.staffList.mockReset().mockResolvedValue({
    success: true,
    data: [{ id: 's1', name: '現役担当者', isActive: true, role: 'staff', readOnly: false }],
  })
})
afterEach(cleanup)

async function edit() {
  const result = render(view())
  fireEvent.click(await screen.findByRole('switch', { name: '返事の期限を使う' }))
  return result
}

it('保存の対象を知らせ、確定した設定を渡して閉じる', async () => {
  await edit()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する', exact: true })) })
  expect(fx.notify).toHaveBeenCalledExactlyOnceWith('「割り当てと返事の期限」を保存しました')
  expect(fx.save).toHaveBeenCalledWith('A', expect.objectContaining({ expectedVersion: 1, enabled: true }))
  expect(fx.saved).toHaveBeenCalledWith({ version: 2 })
  expect(fx.close).toHaveBeenCalledOnce()
})

it('自動割り当ての方法と担当者を保存する', async () => {
  render(view())
  fireEvent.click(await screen.findByText('均等'))
  fireEvent.click(await screen.findByRole('checkbox', { name: '現役担当者' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する', exact: true })) })
  expect(fx.save).toHaveBeenCalledWith(
    'A',
    expect.objectContaining({
      strategy: 'even',
      targets: [expect.objectContaining({ staffId: 's1', priority: 1, cap: 10 })],
    }),
  )
})

it('無効化や閲覧専用になった旧対象者も表示し、外して割り当て停止や期限変更を保存できる', async () => {
  fx.get.mockResolvedValueOnce({
    data: {
      strategy: 'even',
      targets: [
        { staffId: 's1', priority: 1, cap: 10 },
        { staffId: 's-inactive', priority: 2, cap: 5 },
      ],
      enabled: true,
      firstResponseMinutes: 30,
      businessHoursOnly: false,
      escalateTeamId: null,
      version: 3,
      unassignedCount: 2,
    },
  })
  fx.staffList.mockResolvedValueOnce({
    success: true,
    data: [
      { id: 's1', name: '現役担当者', isActive: true, role: 'staff', readOnly: false },
      { id: 's-inactive', name: '退職した担当者', isActive: false, role: 'staff', readOnly: false },
    ],
  })

  render(view())
  const staleCheckbox = await screen.findByRole('checkbox', { name: '退職した担当者（現在割り当て不可）' })
  expect(staleCheckbox.getAttribute('aria-checked') ?? (staleCheckbox as HTMLInputElement).checked).toBeTruthy()

  // 「しない」へ切り替えても API 側で targets が検査されるため、旧対象者を外せる状態で出し続ける
  fireEvent.click(screen.getByText('しない'))
  const staleInNone = screen.getByRole('checkbox', { name: '退職した担当者（現在割り当て不可）' })
  fireEvent.click(staleInNone)

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する', exact: true })) })
  expect(fx.save).toHaveBeenCalledWith(
    'A',
    expect.objectContaining({
      strategy: 'none',
      targets: [{ staffId: 's1', priority: 1, cap: 10 }],
      expectedVersion: 3,
    }),
  )
})

it('保存済みの自動割り当てがあるとき、今の未割り当てへ冪等キー付きで一括適用できる', async () => {
  fx.get.mockResolvedValueOnce({
    data: {
      strategy: 'even',
      targets: [{ staffId: 's1', priority: 1, cap: 10 }],
      enabled: false,
      firstResponseMinutes: 30,
      businessHoursOnly: false,
      escalateTeamId: null,
      version: 2,
      unassignedCount: 4,
    },
  })
  render(view())
  expect(await screen.findByText('今の未割り当て 4 件')).toBeTruthy()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '今の未割り当てにも当てる' }))
  })
  expect(fx.applyUnassigned).toHaveBeenCalledWith('A', expect.any(String))
  expect(await screen.findByText('3 件を割り当て、1 件は見送りました。')).toBeTruthy()
})

it('競合は入力を残す帯に表示し、成功のトーストを出さない', async () => {
  const { ApiError } = await import('@/lib/api')
  fx.save.mockRejectedValueOnce(new ApiError(409, '競合'))
  await edit()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する', exact: true })) })
  expect(screen.getByRole('switch', { name: '返事の期限を使う' }).getAttribute('aria-checked')).toBe('true')
  expect(screen.getByText(/ほかの人が/)).toBeTruthy()
  expect(fx.notify).not.toHaveBeenCalled()
  expect(fx.close).not.toHaveBeenCalled()
})

it('保存中にアカウントを替えたら旧設定の結果を新画面へ出さない', async () => {
  let resolve!: (value: { data: { version: number } }) => void
  fx.save.mockReturnValueOnce(new Promise((yes) => { resolve = yes }))
  const result = await edit()
  fireEvent.click(screen.getByRole('button', { name: '保存する', exact: true }))
  result.rerender(view('B'))
  await act(async () => resolve({ data: { version: 2 } }))
  expect(fx.notify).not.toHaveBeenCalled()
  expect(fx.saved).not.toHaveBeenCalled()
  expect(fx.close).not.toHaveBeenCalled()
})

it('トーク権限（操作・閲覧）を失った旧対象者も「しない」を含む全方式で解除表示し、外して割り当て停止を保存できる', async () => {
  fx.get.mockResolvedValueOnce({
    data: {
      strategy: 'even',
      targets: [
        { staffId: 's-no-chat', priority: 1, cap: 10 },
        { staffId: 's-view-only-chat', priority: 2, cap: 10 },
      ],
      enabled: true,
      firstResponseMinutes: 30,
      businessHoursOnly: true,
      escalateTeamId: null,
      version: 4,
      unassignedCount: 1,
    },
  })
  fx.staffList.mockResolvedValueOnce({
    success: true,
    data: [
      { id: 's1', name: '現役担当者', isActive: true, role: 'staff', readOnly: false, permissionKeys: ['/chats'], permissionViewKeys: [] },
      { id: 's-no-chat', name: '権限を外した担当', isActive: true, role: 'staff', readOnly: false, permissionKeys: [], permissionViewKeys: [] },
      { id: 's-view-only-chat', name: '閲覧のみトーク担当', isActive: true, role: 'staff', readOnly: false, permissionKeys: [], permissionViewKeys: ['/chats'] },
    ],
  })

  render(view())
  expect(await screen.findByRole('checkbox', { name: '権限を外した担当（現在割り当て不可）' })).toBeTruthy()
  expect(screen.getByRole('checkbox', { name: '閲覧のみトーク担当（現在割り当て不可）' })).toBeTruthy()

  // 「しない」へ切り替えた時も解除チェックが出続け、外して保存できる
  fireEvent.click(screen.getByText('しない'))
  fireEvent.click(screen.getByRole('checkbox', { name: '権限を外した担当（現在割り当て不可）' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '閲覧のみトーク担当（現在割り当て不可）' }))

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する', exact: true })) })
  expect(fx.save).toHaveBeenCalledWith(
    'A',
    expect.objectContaining({
      strategy: 'none',
      targets: [],
      expectedVersion: 4,
    }),
  )
})

it('既に「しない」で保存済みの設定にトーク権限を失った旧対象者が残っていても、解除して期限変更を保存できる', async () => {
  fx.get.mockResolvedValueOnce({
    data: {
      strategy: 'none',
      targets: [{ staffId: 's-no-chat', priority: 1, cap: 10 }],
      enabled: true,
      firstResponseMinutes: 30,
      businessHoursOnly: true,
      escalateTeamId: null,
      version: 1,
      unassignedCount: 0,
    },
  })
  fx.staffList.mockResolvedValueOnce({
    success: true,
    data: [
      { id: 's-no-chat', name: '権限を外した担当', isActive: true, role: 'staff', readOnly: false, permissionKeys: [], permissionViewKeys: [] },
    ],
  })

  render(view())
  const stale = await screen.findByRole('checkbox', { name: '権限を外した担当（現在割り当て不可）' })
  fireEvent.click(stale)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する', exact: true })) })
  expect(fx.save).toHaveBeenCalledWith(
    'A',
    expect.objectContaining({
      strategy: 'none',
      targets: [],
      expectedVersion: 1,
    }),
  )
})
