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

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

it('承認状態の読み直しに失敗したら案内と「読み直す」を出し、読み直せるまで送信・取消を灰色＋理由で止める', async () => {
  net.approver = true
  net.broadcastStatus = 'scheduled'
  net.send.mockResolvedValueOnce({ success: false, error: '一時エラー' })
  let failApprovalReload = true
  let approvalCalls = 0
  net.approvalGetImpl = () => {
    approvalCalls += 1
    if (approvalCalls >= 2 && failApprovalReload) {
      return Promise.reject(new ApiError(500, 'API error: 500'))
    }
    const status = approvalCalls >= 3 ? 'cancelled' : 'pending'
    return Promise.resolve({
      success: true,
      data: {
        ...pending,
        approval: { ...pending.approval, status },
        viewer: { isApprover: true, canApprove: status === 'pending', isRequester: false },
      },
    })
  }
  net.approve.mockResolvedValueOnce({ success: true, data: { needsSend: true } })

  await view.render(<BroadcastDetailPage />)
  await settle()

  await click(buttonByText(view.host, '承認して予約を確定する'))
  await settle()

  expect(view.host.textContent).toContain('承認の状態を読み直せませんでした')
  const retryBtn = buttonByText(view.host, '読み直す')
  expect(retryBtn).toBeTruthy()

  const approveBtn = buttonByText(view.host, '承認して予約を確定する')!
  expect(approveBtn.getAttribute('aria-disabled')).toBe('true')
  expect(approveBtn.hasAttribute('data-permission-locked')).toBe(true)
  const rejectBtn = buttonByText(view.host, '差し戻す')!
  expect(rejectBtn.getAttribute('aria-disabled')).toBe('true')
  expect(rejectBtn.hasAttribute('data-permission-locked')).toBe(true)

  // 灰色ロック中は押しても再承認しない・吹き出しに理由が出る
  const approveCallsBefore = net.approve.mock.calls.length
  await act(async () => { fireEvent.focus(approveBtn) })
  expect(document.body.textContent).toContain('承認の状態を読み直してから操作してください')
  await click(approveBtn)
  await settle()
  expect(net.approve).toHaveBeenCalledTimes(approveCallsBefore)

  // 「…」メニューの「予約を取り消す」も灰色＋理由で止める
  const menuTrigger = view.host.querySelector<HTMLButtonElement>('[aria-label="配信「配信 bc-1」の操作"]')!
  await click(menuTrigger)
  await settle()
  const cancelMenuItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes('予約を取り消す'))!
  expect(cancelMenuItem.getAttribute('aria-disabled')).toBe('true')
  expect(cancelMenuItem.hasAttribute('data-permission-locked')).toBe(true)
  await click(cancelMenuItem as HTMLButtonElement)
  await settle()
  expect(document.querySelector('[role="dialog"]')).toBeNull()

  // ［読み直す］が成功すると案内が消え、最新の状態へ更新される
  failApprovalReload = false
  net.approvalStatus = 'cancelled'
  await click(retryBtn)
  await settle()

  expect(view.host.textContent).not.toContain('承認の状態を読み直せませんでした')
  expect(view.host.querySelector('[data-template-region="heading"]')?.textContent).toContain('予約中')
})

it('承認待ちの配信で初回の承認状態取得に失敗したときも案内と「読み直す」を出し、予約取消を灰色＋理由で止める', async () => {
  net.broadcastStatus = 'scheduled'
  let failInitial = true
  net.approvalGetImpl = () => {
    if (failInitial) return Promise.resolve({ success: false, error: 'unavailable' })
    return Promise.resolve({
      success: true,
      data: {
        ...pending,
        approval: { ...pending.approval, status: 'pending' },
        viewer: { isApprover: false, canApprove: false, isRequester: true },
      },
    })
  }

  await view.render(<BroadcastDetailPage />)
  await settle()

  expect(view.host.textContent).toContain('承認の状態を読み直せませんでした')
  const menuTrigger = view.host.querySelector<HTMLButtonElement>('[aria-label="配信「配信 bc-1」の操作"]')!
  await click(menuTrigger)
  await settle()
  const cancelMenuItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes('予約を取り消す'))!
  expect(cancelMenuItem.getAttribute('aria-disabled')).toBe('true')
  expect(cancelMenuItem.hasAttribute('data-permission-locked')).toBe(true)

  failInitial = false
  await click(buttonByText(view.host, '読み直す'))
  await settle()
  expect(view.host.textContent).not.toContain('承認の状態を読み直せませんでした')
  expect(buttonByText(view.host, '依頼を取り消す')?.getAttribute('aria-disabled')).toBeNull()
})

it('読み直しの途中で別の配信へ移ったら、遅れて届いた承認・配信本体・失敗結果で今の画面を書き換えない', async () => {
  net.broadcastStatus = 'scheduled'
  const slowApprovalA = deferred<{ success: boolean; data: typeof pending }>()
  const slowDetailA = deferred<{ success: boolean; data: ApiBroadcast }>()
  let interceptReloadA = false

  net.approvalGetImpl = (id: string) => {
    if (id === 'bc-1' && interceptReloadA) return slowApprovalA.promise
    return Promise.resolve({
      success: true,
      data: {
        ...pending,
        approval: { ...pending.approval, status: 'pending' },
        viewer: { isApprover: false, canApprove: false, isRequester: true },
      },
    })
  }
  net.getImpl = (id: string) => {
    if (id === 'bc-1' && interceptReloadA) return slowDetailA.promise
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
        version: id === 'bc-2' ? 5 : 1,
        createdAt: '2026-09-09T00:00:00.000Z',
        lineAccountId: 'acc-1',
        accountIds: null,
        dedupPriority: null,
        failedAccountIds: null,
        trackLinks: false,
      } as unknown as ApiBroadcast,
    })
  }

  await view.render(<BroadcastDetailPage />)
  await settle()

  interceptReloadA = true
  await click(buttonByText(view.host, '依頼を取り消す'))
  // cancel は完了し、bc-1 の reloadApproval が待機中
  await Promise.resolve()
  await Promise.resolve()

  // 読み直し完了前に bc-2 へ移動
  net.id = 'bc-2'
  await view.render(<BroadcastDetailPage />)
  await settle()
  expect(view.host.textContent).toContain('配信 bc-2')
  expect(view.host.querySelector('[data-template-region="heading"]')?.textContent).toContain('承認待ち')

  // bc-1 の遅い読み直しが「取消済み・版99」で返っても bc-2 の札・題名・版を汚さない
  slowApprovalA.resolve({
    success: true,
    data: {
      ...pending,
      approval: { ...pending.approval, status: 'cancelled' },
      viewer: { isApprover: false, canApprove: false, isRequester: false },
    },
  })
  slowDetailA.resolve({
    success: true,
    data: {
      id: 'bc-1',
      title: '配信 bc-1（遅い応答）',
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
      displayStatusLabel: '予約中',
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

  expect(view.host.textContent).toContain('配信 bc-2')
  expect(view.host.textContent).not.toContain('配信 bc-1（遅い応答）')
  expect(view.host.querySelector('[data-template-region="heading"]')?.textContent).toContain('承認待ち')
  expect(view.host.querySelector('ol[aria-label="配信の状態"] [aria-current="step"]')?.textContent?.trim()).toBe('承認待ち')

  // shownVersionRef も bc-2 の版 5 のままで、focus 再確認で誤った競合帯が出ない
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  await settle()
  expect(view.host.querySelector('[data-design-node="Q28Gb"]')).toBeNull()
})

it('読み直しの応答が別IDの配信本体を返したときは画面と表示版を差し替えない', async () => {
  net.broadcastStatus = 'scheduled'
  let returnWrongId = false
  net.getImpl = (id: string) =>
    Promise.resolve({
      success: true,
      data: {
        id: returnWrongId ? 'bc-other' : id,
        title: returnWrongId ? '別IDの配信' : `配信 ${id}`,
        messageType: 'text',
        messageContent: '本文',
        targetType: 'all',
        targetTagId: null,
        status: 'scheduled',
        scheduledAt: '2099-09-25T10:00:00+09:00',
        sentAt: null,
        totalCount: 1200,
        successCount: 0,
        approvalStatus: net.approvalStatus,
        displayStatus: net.approvalStatus === 'pending' ? 'pending_approval' : 'scheduled',
        displayStatusLabel: net.approvalStatus === 'pending' ? '承認待ち' : '予約中',
        version: returnWrongId ? 77 : 1,
        createdAt: '2026-09-09T00:00:00.000Z',
        lineAccountId: 'acc-1',
        accountIds: null,
        dedupPriority: null,
        failedAccountIds: null,
        trackLinks: false,
      } as unknown as ApiBroadcast,
    })

  await view.render(<BroadcastDetailPage />)
  await settle()

  returnWrongId = true
  await click(buttonByText(view.host, '依頼を取り消す'))
  await settle()

  expect(view.host.textContent).toContain('配信 bc-1')
  expect(view.host.textContent).not.toContain('別IDの配信')
  expect(view.host.textContent).toContain('承認の状態を読み直せませんでした')

  returnWrongId = false
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  await settle()
  expect(view.host.querySelector('[data-design-node="Q28Gb"]')).toBeNull()
})

it('配信を素早く切り替えたとき、前の配信の初回承認状態や失敗結果が後の配信に入らない', async () => {
  const slowInitialApprovalA = deferred<{ success: boolean; data: typeof pending }>()
  net.getImpl = (id: string) =>
    Promise.resolve({
      success: true,
      data: {
        id,
        title: `配信 ${id}`,
        messageType: 'text',
        messageContent: '本文',
        targetType: 'all',
        targetTagId: null,
        status: 'draft',
        scheduledAt: null,
        sentAt: null,
        totalCount: 1200,
        successCount: 0,
        approvalStatus: id === 'bc-1' ? 'pending' : 'none',
        displayStatus: id === 'bc-1' ? 'pending_approval' : 'draft',
        displayStatusLabel: id === 'bc-1' ? '承認待ち' : '下書き',
        version: 1,
        createdAt: '2026-09-09T00:00:00.000Z',
        lineAccountId: 'acc-1',
        accountIds: null,
        dedupPriority: null,
        failedAccountIds: null,
        trackLinks: false,
      } as unknown as ApiBroadcast,
    })
  net.approvalGetImpl = (id: string) => {
    if (id === 'bc-1') return slowInitialApprovalA.promise
    return Promise.resolve({
      success: true,
      data: {
        ...pending,
        approval: { ...pending.approval, status: 'none', note: null },
        gate: { required: false, recipientCount: 100, threshold: 1000, singleOperator: false, operatorCount: 2 },
        viewer: { isApprover: false, canApprove: false, isRequester: false },
      },
    })
  }

  // bc-1 を開く（配信本体は取得済みだが、初回の approval.get('bc-1') が待機中）
  net.id = 'bc-1'
  await view.render(<BroadcastDetailPage />)
  await Promise.resolve()
  await Promise.resolve()

  // 応答を待たずに bc-2 へ素早く切り替える
  net.id = 'bc-2'
  await view.render(<BroadcastDetailPage />)
  await settle()
  expect(view.host.textContent).toContain('配信 bc-2')
  expect(view.host.textContent).not.toContain('あなたの承認を待っています')

  // 遅れて bc-1 の初回承認状態が返っても bc-2 に混入しない
  slowInitialApprovalA.resolve({
    success: true,
    data: {
      ...pending,
      approval: { ...pending.approval, status: 'pending', note: '配信Aの初回承認メモ' },
      viewer: { isApprover: true, canApprove: true, isRequester: false },
    },
  })
  await settle()

  expect(view.host.textContent).toContain('配信 bc-2')
  expect(view.host.textContent).not.toContain('配信Aの初回承認メモ')
  expect(view.host.textContent).not.toContain('あなたの承認を待っています')
  expect(buttonByText(view.host, '承認して今すぐ送る')).toBeUndefined()

  // 失敗応答が遅れて届いた場合も bc-2 に読み直し失敗帯を出さない
  const slowInitialFailA = deferred<{ success: boolean; data: typeof pending }>()
  net.approvalGetImpl = (id: string) => {
    if (id === 'bc-1') return slowInitialFailA.promise
    return Promise.resolve({
      success: true,
      data: {
        ...pending,
        approval: { ...pending.approval, status: 'none', note: null },
        gate: { required: false, recipientCount: 100, threshold: 1000, singleOperator: false, operatorCount: 2 },
        viewer: { isApprover: false, canApprove: false, isRequester: false },
      },
    })
  }
  net.id = 'bc-1'
  await view.render(<BroadcastDetailPage />)
  await Promise.resolve()
  await Promise.resolve()
  net.id = 'bc-2'
  await view.render(<BroadcastDetailPage />)
  await settle()

  slowInitialFailA.reject(new ApiError(500, 'API error: 500'))
  await settle()
  expect(view.host.textContent).toContain('配信 bc-2')
  expect(view.host.textContent).not.toContain('承認の状態を読み直せませんでした')
})
