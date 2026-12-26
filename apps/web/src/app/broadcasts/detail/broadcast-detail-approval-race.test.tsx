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
  getImpl: null as null | ((id: string) => Promise<unknown>),
  approvalGetImpl: null as null | ((id: string) => Promise<unknown>),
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
          if (net.getImpl) return net.getImpl(id)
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
          get: (id: string) => {
            if (net.approvalGetImpl) return net.approvalGetImpl(id)
            return Promise.resolve({ success: true, data: {
              ...pending,
              approval: { ...pending.approval, status: net.approvalStatus },
              viewer: net.approver
                ? { isApprover: true, canApprove: true, isRequester: false }
                : { isApprover: false, canApprove: false, isRequester: net.approvalStatus === 'pending' },
            } })
          },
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
  net.getImpl = null
  net.approvalGetImpl = null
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

it('依頼取消のあとに配信本体も並行して再取得し、見出しの状態札と進みの帯を更新する', async () => {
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

it('承認の読み直し中に別の配信へ切り替わったら、遅れて届いた応答で今の画面を書き換えない', async () => {
  net.broadcastStatus = 'scheduled'
  await view.render(<BroadcastDetailPage />)
  await settle()
  expect(view.host.querySelector('[data-template-region="heading"]')?.textContent).toContain('配信 bc-1')
  expect(view.host.querySelector('[data-template-region="heading"]')?.textContent).toContain('承認待ち')

  let resolveBc1Detail!: (value: unknown) => void
  let resolveBc1Approval!: (value: unknown) => void
  let holdBc1Reload = false
  net.cancel.mockImplementationOnce(async () => {
    holdBc1Reload = true
    return { success: true, data: {} }
  })
  net.getImpl = (id: string) => {
    if (id === 'bc-1' && holdBc1Reload) {
      return new Promise((resolve) => { resolveBc1Detail = resolve })
    }
    return Promise.resolve({
      success: true,
      data: {
        id,
        title: `配信 ${id}`,
        messageType: 'text',
        messageContent: '本文',
        targetType: 'all',
        targetTagId: null,
        status: 'scheduled',
        scheduledAt: '2099-09-25T10:00:00+09:00',
        sentAt: null,
        totalCount: 1200,
        successCount: 0,
        approvalStatus: 'pending',
        displayStatus: 'pending_approval',
        displayStatusLabel: '承認待ち',
        version: 1,
        createdAt: '2026-09-09T00:00:00.000Z',
        lineAccountId: 'acc-1',
        accountIds: null,
        dedupPriority: null,
        failedAccountIds: null,
        trackLinks: false,
      } as unknown as ApiBroadcast,
    })
  }
  net.approvalGetImpl = (id: string) => {
    if (id === 'bc-1' && holdBc1Reload) {
      return new Promise((resolve) => { resolveBc1Approval = resolve })
    }
    return Promise.resolve({
      success: true,
      data: {
        ...pending,
        approval: { ...pending.approval, status: 'pending' },
        viewer: { isApprover: false, canApprove: false, isRequester: true },
      },
    })
  }

  await click(buttonByText(view.host, '依頼を取り消す'))
  await settle()
  expect(holdBc1Reload).toBe(true)

  // 読み直しの応答が返る前に bc-2 へ切り替える
  net.id = 'bc-2'
  await view.render(<BroadcastDetailPage />)
  await settle()
  expect(view.host.querySelector('[data-template-region="heading"]')?.textContent).toContain('配信 bc-2')
  expect(view.host.querySelector('[data-template-region="heading"]')?.textContent).toContain('承認待ち')

  // 遅れて bc-1 の取消後応答（予約中・版99）が返る
  resolveBc1Approval({
    success: true,
    data: {
      ...pending,
      approval: { ...pending.approval, status: 'cancelled' },
      viewer: { isApprover: false, canApprove: false, isRequester: false },
    },
  })
  resolveBc1Detail({
    success: true,
    data: {
      id: 'bc-1',
      title: '配信 bc-1（取消後）',
      messageType: 'text',
      messageContent: '本文',
      targetType: 'all',
      targetTagId: null,
      status: 'scheduled',
      scheduledAt: '2099-09-25T10:00:00+09:00',
      sentAt: null,
      totalCount: 1200,
      successCount: 0,
      approvalStatus: 'cancelled',
      displayStatus: 'scheduled',
      displayStatusLabel: '予約済み',
      version: 99,
      createdAt: '2026-09-09T00:00:00.000Z',
      lineAccountId: 'acc-1',
      accountIds: null,
      dedupPriority: null,
      failedAccountIds: null,
      trackLinks: false,
    } as unknown as ApiBroadcast,
  })
  await settle()

  const heading = view.host.querySelector('[data-template-region="heading"]')?.textContent ?? ''
  const badgeText = view.host.querySelector('[data-template-region="heading"] [data-tone]')?.textContent?.trim()
  expect(heading).toContain('配信 bc-2')
  expect(heading).not.toContain('配信 bc-1')
  expect(badgeText).toBe('承認待ち')
  expect(view.host.querySelector('ol[aria-label="配信の状態"] [aria-current="step"]')?.textContent?.trim()).toBe('承認待ち')
  expect(buttonByText(view.host, '依頼を取り消す')).not.toBeNull()

  // bc-1 の版99で shownVersionRef が汚れていないことも確かめる（focus 再確認で偽の競合帯が出ない）
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  await settle()
  expect(view.host.textContent).not.toContain('ほかの人が配信')
})

it('承認状態の読み直しに失敗したら知らせと「もう一度読み込む」を出し、再読み込み成功で最新状態へ更新する', async () => {
  net.broadcastStatus = 'scheduled'
  await view.render(<BroadcastDetailPage />)
  await settle()
  expect(view.host.querySelector('[data-template-region="heading"] [data-tone]')?.textContent?.trim()).toBe('承認待ち')

  let failReload = false
  net.cancel.mockImplementationOnce(async () => {
    net.approvalStatus = 'cancelled'
    net.version += 1
    failReload = true
    return { success: true, data: {} }
  })
  net.approvalGetImpl = () => {
    if (failReload) return Promise.reject(new ApiError(500, 'API error: 500'))
    return Promise.resolve({
      success: true,
      data: {
        ...pending,
        approval: { ...pending.approval, status: net.approvalStatus },
        viewer: { isApprover: false, canApprove: false, isRequester: net.approvalStatus === 'pending' },
      },
    })
  }

  await click(buttonByText(view.host, '依頼を取り消す'))
  await settle()

  const alertNotice = view.host.querySelector('[data-design-part="notice"][data-tone="danger"]')
  expect(alertNotice?.textContent).toContain('最新の状態を確かめられません')
  const retryButton = buttonByText(view.host, 'もう一度読み込む')
  expect(retryButton).not.toBeNull()

  failReload = false
  await click(retryButton)
  await settle()

  expect(view.host.querySelector('[data-design-part="notice"][data-tone="danger"]')).toBeNull()
  expect(view.host.querySelector('[data-template-region="heading"] [data-tone]')?.textContent?.trim()).toBe('予約中')
  expect(view.host.querySelector('ol[aria-label="配信の状態"] [aria-current="step"]')?.textContent?.trim()).toBe('予約中')
})
