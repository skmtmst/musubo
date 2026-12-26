// @vitest-environment happy-dom
import { rememberStaffIdentity, forgetStaffIdentity } from '@/lib/staff-identity-state'
import type { StaffMember } from '@line-crm/shared'
/*
 * 監査 WEB311：配信 A の承認の操作が終わる前に配信 B へ移ったら、
 * A の応答で B の承認の帯（文・押せる状態）を書き換えない。
 */
import React, { act } from 'react'
import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, type ApiBroadcast } from '@/lib/api'
import { buttonByText, click, mount, settle, stubFetchNotFound, type Mounted } from '@/test-utils/race'

const net = vi.hoisted(() => ({
  approver: false, approve: vi.fn(), cancel: vi.fn(), send: vi.fn(), stepUp: vi.fn(),
  id: 'bc-1',
  approvalStatus: 'pending' as 'pending' | 'cancelled',
  broadcastStatus: 'draft' as 'draft' | 'scheduled',
  version: 1,
  getCalls: 0,
  remind: null as null | { resolve: (v: unknown) => void },
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(`id=${net.id}`),
  useRouter: () => ({ push: () => undefined, replace: () => undefined, back: () => undefined }),
  usePathname: () => '/broadcasts/detail',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))

const pending = {
  approval: {
    status: 'pending', requestedByStaffId: 's1', requestedAt: '2026-09-25T10:00:00+09:00', approverStaffId: 's2',
    note: null, decidedByStaffId: null, decidedAt: null, rejectReason: null, confirmedCount: null,
  },
  gate: { required: true, recipientCount: 1200, threshold: 1000, singleOperator: false, operatorCount: 2 },
  viewer: { isApprover: false, canApprove: false, isRequester: true },
}

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      auth: { ...actual.api.auth, stepUp: net.stepUp },
      broadcasts: {
        ...actual.api.broadcasts,
        send: net.send,
        get: (id: string) => {
          net.getCalls += 1
          const scheduled = net.broadcastStatus === 'scheduled'
          const isPending = net.approvalStatus === 'pending'
          return Promise.resolve({ success: true, data: {
            id, title: `配信 ${id}`, messageType: 'text', messageContent: '本文', targetType: 'all', targetTagId: null,
            status: net.broadcastStatus, scheduledAt: scheduled ? '2099-09-25T10:00:00+09:00' : null, sentAt: null, totalCount: 1200, successCount: 0,
            approvalStatus: net.approvalStatus,
            displayStatus: isPending ? 'pending_approval' : net.broadcastStatus,
            displayStatusLabel: isPending ? '承認待ち' : (scheduled ? '予約済み' : '下書き'),
            version: net.version,
            createdAt: '2026-09-09T00:00:00.000Z', lineAccountId: 'acc-1', accountIds: null, dedupPriority: null,
            failedAccountIds: null, trackLinks: false,
          } as unknown as ApiBroadcast })
        },
        getInsight: () => Promise.resolve({ success: true, data: null }),
        approval: {
          ...actual.api.broadcasts.approval,
          approve: net.approve,
          cancel: net.cancel,
          get: () => Promise.resolve({ success: true, data: {
            ...pending,
            approval: { ...pending.approval, status: net.approvalStatus },
            viewer: net.approver
              ? { isApprover: true, canApprove: true, isRequester: false }
              : { isApprover: false, canApprove: false, isRequester: net.approvalStatus === 'pending' },
          } }),
          candidates: () => Promise.resolve({ success: true, data: [{ id: 's2', name: '承認者', role: 'admin' }] }),
          remind: () => new Promise((resolve) => { net.remind = { resolve } }),
        },
      },
    },
  }
})

const { default: BroadcastDetailPage } = await import('./page')

let view: Mounted
beforeEach(() => {
  forgetStaffIdentity(); rememberStaffIdentity({ role: 'owner' } as StaffMember);
  net.approver = false
  net.approvalStatus = 'pending'
  net.broadcastStatus = 'draft'
  net.version = 1
  net.getCalls = 0
  net.approve.mockReset().mockResolvedValue({ success: true, data: { needsSend: true } })
  net.cancel.mockReset().mockImplementation(async () => {
    net.approvalStatus = 'cancelled'
    net.version += 1
    return { success: true, data: {} }
  })
  net.send.mockReset().mockResolvedValue({ success: true, data: {} })
  net.stepUp.mockReset().mockResolvedValue({ success: true, data: { token: 'approval-grant' } })
  net.id = 'bc-1'
  net.remind = null
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  stubFetchNotFound()
  view = mount()
})
afterEach(async () => {
  await view.unmount()
  vi.unstubAllGlobals()
})

describe('承認の操作の世代（WEB311）', () => {
  it('A の「もう一度知らせる」の失敗が、B の帯に出ない・B のボタンを止めない', async () => {
    await view.render(<BroadcastDetailPage />)
    await settle()
    await click(buttonByText(view.host, 'もう一度知らせる'))
    expect(net.remind).not.toBeNull()
    net.id = 'bc-2'
    await view.render(<BroadcastDetailPage />)
    await settle()
    net.remind?.resolve({ success: false, error: 'Aの配信で失敗しました' })
    await settle()
    expect(view.host.textContent).toContain('配信 bc-2')
    expect(view.host.textContent).not.toContain('Aの配信で失敗しました')
    expect(buttonByText(view.host, 'もう一度知らせる')?.disabled).toBe(false)
  })
})

it('承認の本人確認と送信の本人確認を分け、送信のやり直しで再承認しない', async () => {
  net.approver = true
  net.approve.mockRejectedValueOnce(new ApiError(401, 'API error: 401', 'STEP_UP_REQUIRED'))
  net.send.mockRejectedValueOnce(new ApiError(401, 'API error: 401', 'STEP_UP_REQUIRED'))
  await view.render(<BroadcastDetailPage />); await settle()
  await click(buttonByText(view.host, '承認して今すぐ送る')); await settle()
  await act(async () => { fireEvent.change(screen.getByLabelText('1桁目'), { target: { value: '123456' } }) }); await settle()
  expect(net.approve).toHaveBeenCalledTimes(2)
  expect(net.send).toHaveBeenCalledTimes(1)
  expect(net.stepUp.mock.calls[0][0].purpose).toBe('broadcast.approval')
  await act(async () => { fireEvent.change(screen.getByLabelText('1桁目'), { target: { value: '654321' } }) }); await settle()
  expect(net.approve).toHaveBeenCalledTimes(2)
  expect(net.send.mock.calls).toEqual([['bc-1', undefined], ['bc-1', undefined, 'approval-grant']])
  expect(net.stepUp.mock.calls[1][0].purpose).toBe('broadcast.send')
})

it('承認の依頼を取り消した直後に配信本体も背景で読み直し、見出しの状態札と進みの帯を更新する', async () => {
  net.broadcastStatus = 'scheduled'
  await view.render(<BroadcastDetailPage />)
  await settle()
  expect(view.host.querySelector('[data-template-region="heading"]')?.textContent).toContain('承認待ち')
  expect(view.host.querySelector('ol[aria-label="配信の状態"] [aria-current="step"]')?.textContent?.trim()).toBe('承認待ち')
  const beforeCalls = net.getCalls

  await click(buttonByText(view.host, '依頼を取り消す'))
  await settle()

  expect(net.getCalls).toBeGreaterThan(beforeCalls)
  const heading = view.host.querySelector('[data-template-region="heading"]')?.textContent ?? ''
  expect(heading).toContain('予約中')
  expect(heading).not.toContain('承認待ち')
  expect(view.host.querySelector('ol[aria-label="配信の状態"] [aria-current="step"]')?.textContent?.trim()).toBe('予約中')
})
