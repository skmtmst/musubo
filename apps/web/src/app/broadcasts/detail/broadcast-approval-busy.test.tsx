// @vitest-environment happy-dom
import React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StaffMember } from '@line-crm/shared'
import type { ApiBroadcast } from '@/lib/api'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { buttonByText, click, mount, settle, stubFetchNotFound, type Mounted } from '@/test-utils/race'

const net = vi.hoisted(() => ({
  approver: true,
  approve: vi.fn(),
  remind: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('id=bc-busy'),
  useRouter: () => ({ push: () => undefined, replace: () => undefined, back: () => undefined }),
  usePathname: () => '/broadcasts/detail',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))

const pendingState = {
  approval: {
    status: 'pending',
    requestedByStaffId: 's1',
    requestedAt: '2026-09-25T10:00:00+09:00',
    approverStaffId: 's2',
    note: null,
    decidedByStaffId: null,
    decidedAt: null,
    rejectReason: null,
    confirmedCount: null,
  },
  gate: { required: true, recipientCount: 1200, threshold: 1000, singleOperator: false, operatorCount: 2 },
  viewer: { isApprover: true, canApprove: true, isRequester: false },
}

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcasts: {
        ...actual.api.broadcasts,
        get: (id: string) =>
          Promise.resolve({
            success: true,
            data: {
              id,
              title: '承認待ち配信',
              messageType: 'text',
              messageContent: '本文',
              targetType: 'all',
              targetTagId: null,
              status: 'draft',
              scheduledAt: null,
              sentAt: null,
              totalCount: 0,
              successCount: 0,
              createdAt: '2026-09-09T00:00:00.000Z',
              lineAccountId: 'acc-1',
              accountIds: null,
              dedupPriority: null,
              failedAccountIds: null,
              trackLinks: false,
            } as unknown as ApiBroadcast,
          }),
        getInsight: () => Promise.resolve({ success: true, data: null }),
        approval: {
          ...actual.api.broadcasts.approval,
          approve: net.approve,
          remind: net.remind,
          get: () =>
            Promise.resolve({
              success: true,
              data: net.approver
                ? pendingState
                : { ...pendingState, viewer: { isApprover: false, canApprove: false, isRequester: true } },
            }),
          candidates: () => Promise.resolve({ success: true, data: [] }),
        },
      },
    },
  }
})

const { default: BroadcastDetailPage } = await import('./page')

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

let view: Mounted
beforeEach(() => {
  forgetStaffIdentity()
  rememberStaffIdentity({ role: 'owner' } as StaffMember)
  net.approver = true
  net.approve.mockReset()
  net.remind.mockReset()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  stubFetchNotFound()
  view = mount()
})
afterEach(async () => {
  await view.unmount()
  vi.unstubAllGlobals()
})

it('一斉配信詳細の「承認して今すぐ送る」は通信中にスピナー（aria-busy）を出し、失敗時に元の表示へ戻る', async () => {
  const pending = deferred<{ success: false; error: string }>()
  net.approve.mockReturnValueOnce(pending.promise)

  await view.render(<BroadcastDetailPage />)
  await settle()

  const approveBtn = buttonByText(view.host, '承認して今すぐ送る')!
  await click(approveBtn)
  await click(approveBtn)

  expect(net.approve).toHaveBeenCalledTimes(1)
  expect(approveBtn.getAttribute('aria-busy')).toBe('true')
  expect(approveBtn.textContent).toContain('処理中…')
  expect(approveBtn.querySelector('svg')).toBeTruthy()

  pending.resolve({ success: false, error: '承認に失敗しました' })
  await settle()

  expect(approveBtn.getAttribute('aria-busy')).toBeNull()
  expect(approveBtn.textContent).toContain('承認して今すぐ送る')
  expect(approveBtn.disabled).toBe(false)
})

it('一斉配信詳細の「もう一度知らせる」も通信中にスピナー（aria-busy）を出し、完了で戻る', async () => {
  net.approver = false
  const pending = deferred<{ success: true; data: Record<string, never> }>()
  net.remind.mockReturnValueOnce(pending.promise)

  await view.render(<BroadcastDetailPage />)
  await settle()

  const remindBtn = buttonByText(view.host, 'もう一度知らせる')!
  await click(remindBtn)
  await click(remindBtn)

  expect(net.remind).toHaveBeenCalledTimes(1)
  expect(remindBtn.getAttribute('aria-busy')).toBe('true')
  expect(remindBtn.textContent).toContain('処理中…')

  pending.resolve({ success: true, data: {} })
  await settle()

  expect(remindBtn.getAttribute('aria-busy')).toBeNull()
  expect(remindBtn.textContent).toContain('もう一度知らせる')
})
