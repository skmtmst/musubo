import { broadcastDeleteCases } from '@/test-utils/broadcast-delete-cases'
import { querySupplementaryPageAction } from '@/test-utils/page-action'
// @vitest-environment happy-dom
/*
 * V8 一斉配信の詳細・予約したあと（src/v8/broadcast-detail）の動きの試験。BEHAVIOR.md の主な動きを守る。
 * V8 のテーマで表示し、下書きの続き・閲覧のみ（押せないボタンを置かない）・競合の帯・
 * 承認する人の操作・予約の取り消しの窓のボタンの並びを確かめる。
 */
import React, { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const access = vi.hoisted(() => ({ role: 'owner' as string | null }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => access.role }))
const push = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  usePathname: () => '/broadcasts/detail',
  useSearchParams: () => new URLSearchParams(''),
}))

import BroadcastDetail, { type BroadcastDetailProps } from './detail'
import { broadcastAbApi } from '@/v8/broadcast-ab/api'
import Reserved, { type ReservedProps } from './reserved'
import { ApiError, api, type ApiBroadcast, type BroadcastApprovalState } from '@/lib/api'
import type { StaffMember } from '@line-crm/shared'
import { rememberStaffIdentity, forgetStaffIdentity } from '@/lib/staff-identity-state'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function broadcast(overrides: Partial<ApiBroadcast> = {}): ApiBroadcast {
  return {
    id: 'broadcast-1',
    title: '未購入者フォロー',
    messageType: 'text',
    messageContent: 'まだご購入いただいていない方へ。',
    targetType: 'all',
    targetTagId: null,
    status: 'draft',
    scheduledAt: null,
    sentAt: null,
    totalCount: 18,
    successCount: 0,
    lineAccountId: 'account-a',
    accountIds: null,
    dedupPriority: null,
    failedAccountIds: null,
    trackLinks: false,
    draftStep: 'message',
    approvalStatus: 'none',
    displayStatus: 'draft',
    displayStatusLabel: '下書き',
    version: 1,
    createdAt: '2026-08-16T00:00:00.000Z',
    ...overrides,
  } as ApiBroadcast
}

function approvalProps(state: BroadcastApprovalState | null = null): BroadcastDetailProps['approval'] {
  return {
    state,
    busy: false,
    message: null,
    requesterName: '見本 121',
    approverName: '見本 110',
    candidates: [],
    messageSummary: null,
    canReRequest: false,
    reApproverId: '',
    reApprovalNote: '',
    onApproverChange: vi.fn(),
    onNoteChange: vi.fn(),
    onRequest: vi.fn(),
    onCancel: vi.fn(),
    onRemind: vi.fn(),
    onReject: vi.fn(),
    onApprove: vi.fn(),
  }
}

function detailProps(overrides: Partial<BroadcastDetailProps> = {}): BroadcastDetailProps {
  return {
    broadcast: broadcast(),
    insight: null,
    insightState: 'ready',
    audienceLabel: '条件なし',
    accountName: '然 - NEN -',
    tab: 'overview',
    onSelectTab: vi.fn(),
    recipients: <p>宛先の中身</p>,
    activity: <p>記録の中身</p>,
    onExportCsv: vi.fn(),
    onReload: vi.fn(),
    canEdit: true,
    contentRef: createRef<HTMLElement>(),
    approval: approvalProps(),
    ...overrides,
  }
}

function reservedProps(overrides: Partial<ReservedProps> = {}): ReservedProps {
  return {
    broadcast: broadcast({
      id: 'broadcast-0', title: '8月キャンペーンのお知らせ', status: 'scheduled', messageType: 'image',
      scheduledAt: '2026-08-24T01:00:00.000Z', displayStatus: 'scheduled', displayStatusLabel: '予約中', draftStep: null,
    }),
    estimate: { audienceCount: 1213, hiddenExcluded: 12, warnings: [] },
    audienceLabel: 'このアカウントの友だち全員',
    approverName: null,
    accountName: '然 - NEN -',
    canEdit: true,
    testSend: vi.fn(),
    duplicate: vi.fn(),
    actionBusy: null,
    actionError: '',
    clearActionError: vi.fn(),
    cancelOpen: false,
    openCancel: vi.fn(),
    closeCancel: vi.fn(),
    confirmCancel: vi.fn(),
    cancelling: false,
    cancelError: '',
    cancelled: false,
    ...overrides,
  }
}

const stored = new Map<string, string>()
Object.defineProperty(window, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => { stored.set(key, value) },
  removeItem: (key: string) => { stored.delete(key) },
  clear: () => { stored.clear() },
} })
let root: Root
let host: HTMLDivElement

beforeEach(() => {
  access.role = 'owner'
  window.localStorage.clear()
  forgetStaffIdentity()
  document.documentElement.dataset.theme = 'v8'
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  push.mockReset()
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('data-theme')
})

async function render(node: React.ReactNode) {
  await act(async () => { root.render(node) })
  await act(async () => {})
}

const buttons = () => [...document.querySelectorAll('button')] as HTMLButtonElement[]
const buttonText = (text: string) => (buttons().find((button) => button.textContent?.trim() === text) ?? querySupplementaryPageAction(text))
const linkText = (text: string) => ([...document.querySelectorAll('a')].find((a) => a.textContent?.trim() === text) ?? querySupplementaryPageAction(text)) as HTMLAnchorElement | undefined

describe('V8 一斉配信の詳細', () => {
  it.each(broadcastDeleteCases)('詳細メニュー: %s', async (_label, overrides, allowed) => {
    await render(<BroadcastDetail {...detailProps({ broadcast: broadcast(overrides) })} />)
    const trigger = document.querySelector<HTMLButtonElement>('[aria-label="配信「未購入者フォロー」の操作"]')!
    expect(trigger).toBeTruthy()
    await act(async () => trigger.click())
    const menu = document.querySelector('[role="menu"]')!
    expect(menu).toBeTruthy()
    expect([...menu.querySelectorAll('[role="menuitem"]')].some(item => item.textContent?.trim() === '削除する')).toBe(allowed)
  })

  it.each([
    ['draft', 'rejected', 'draft'], ['scheduled', 'rejected', 'scheduled'],
    ['draft', 'pending', 'pending_approval'], ['scheduled', 'pending', 'pending_approval'],
    ['scheduled', 'pending', 'expired'],
  ] as const)('%s・%s・%s から承認だけ更新しても削除表示が直ちに切り替わる', async (status, initialApproval, displayStatus) => {
    const saved = broadcast({ status, approvalStatus: initialApproval, displayStatus })
    function ApprovalFlow() {
      const [current, setCurrent] = React.useState<BroadcastApprovalState['approval']['status']>(initialApproval)
      const state: BroadcastApprovalState = {
        approval: { status: current, requestedByStaffId: 'staff-a', requestedAt: null, approverStaffId: 'staff-b', note: null, decidedByStaffId: null, decidedAt: null, rejectReason: null, confirmedCount: null },
        gate: { required: true, recipientCount: 1248, threshold: 1000, singleOperator: false, operatorCount: 2 },
        viewer: { isApprover: false, canApprove: false, isRequester: true },
      }
      return <BroadcastDetail {...detailProps({ broadcast: saved, approval: {
        ...approvalProps(state), canReRequest: current === 'rejected',
        onRequest: () => setCurrent('pending'), onCancel: () => setCurrent('cancelled'),
      } })} />
    }
    async function expectDelete(allowed: boolean) {
      const trigger = document.querySelector<HTMLButtonElement>('[aria-label="配信「未購入者フォロー」の操作"]')!
      await act(async () => trigger.click())
      const menu = document.querySelector('[role="menu"]')!
      expect(menu).toBeTruthy()
      expect([...menu.querySelectorAll('[role="menuitem"]')].some(item => item.textContent?.trim() === '削除する')).toBe(allowed)
      await act(async () => trigger.click())
    }
    await render(<ApprovalFlow />)
    await expectDelete(initialApproval !== 'pending')
    if (initialApproval === 'rejected') {
      await act(async () => buttonText('承認を依頼する')!.click())
      await expectDelete(false)
    }
    await act(async () => buttonText('依頼を取り消す')!.click())
    await expectDelete(true)
    expect(saved.approvalStatus).toBe(initialApproval)
  })

  it('承認の依頼と取り消しの直後に見出しの状態札と配信の状態の現在地が切り替わる', async () => {
    const saved = broadcast({
      status: 'scheduled',
      scheduledAt: '2099-08-24T01:00:00.000Z',
      approvalStatus: 'pending',
      displayStatus: 'pending_approval',
      displayStatusLabel: '承認待ち',
    })
    function ScheduledApprovalFlow() {
      const [current, setCurrent] = React.useState<BroadcastApprovalState['approval']['status']>('pending')
      const state: BroadcastApprovalState = {
        approval: { status: current, requestedByStaffId: 'staff-a', requestedAt: '2026-08-20T01:00:00.000Z', approverStaffId: 'staff-b', note: null, decidedByStaffId: null, decidedAt: null, rejectReason: null, confirmedCount: 1248 },
        gate: { required: true, recipientCount: 1248, threshold: 1000, singleOperator: false, operatorCount: 2 },
        viewer: { isApprover: false, canApprove: false, isRequester: current === 'pending' },
      }
      return <BroadcastDetail {...detailProps({
        broadcast: saved,
        approval: {
          ...approvalProps(state),
          canReRequest: current !== 'pending',
          reApproverId: 'staff-b',
          candidates: [{ id: 'staff-b', name: '見本 110', role: 'admin' }],
          onCancel: () => setCurrent('cancelled'),
          onRequest: () => setCurrent('pending'),
        },
      })} />
    }
    const titleRowText = () => host.querySelector('h1')?.parentElement?.textContent ?? ''
    const currentRailStep = () => host.querySelector('ol[aria-label="配信の状態"] [aria-current="step"]')?.textContent?.trim()

    await render(<ScheduledApprovalFlow />)
    expect(titleRowText()).toContain('承認待ち')
    expect(currentRailStep()).toBe('承認待ち')

    await act(async () => buttonText('依頼を取り消す')!.click())
    expect(titleRowText()).toContain('予約中')
    expect(titleRowText()).not.toContain('承認待ち')
    expect(currentRailStep()).toBe('予約中')

    await act(async () => buttonText('承認を依頼する')!.click())
    expect(titleRowText()).toContain('承認待ち')
    expect(currentRailStep()).toBe('承認待ち')
  })

  it('即時送信の下書きも承認依頼中は承認待ちの帯を出し、取り消すと下書きの手順へ戻る', async () => {
    const saved = broadcast({
      status: 'draft',
      scheduledAt: null,
      draftStep: 'confirm',
      approvalStatus: 'cancelled',
      displayStatus: 'draft',
      displayStatusLabel: '下書き',
    })
    function DraftApprovalFlow() {
      const [current, setCurrent] = React.useState<BroadcastApprovalState['approval']['status']>('cancelled')
      const state: BroadcastApprovalState = {
        approval: { status: current, requestedByStaffId: 'staff-a', requestedAt: null, approverStaffId: 'staff-b', note: null, decidedByStaffId: null, decidedAt: null, rejectReason: null, confirmedCount: 1248 },
        gate: { required: true, recipientCount: 1248, threshold: 1000, singleOperator: false, operatorCount: 2 },
        viewer: { isApprover: false, canApprove: false, isRequester: current === 'pending' },
      }
      return <BroadcastDetail {...detailProps({
        broadcast: saved,
        approval: {
          ...approvalProps(state),
          canReRequest: current !== 'pending',
          reApproverId: 'staff-b',
          candidates: [{ id: 'staff-b', name: '見本 110', role: 'admin' }],
          onRequest: () => setCurrent('pending'),
          onCancel: () => setCurrent('cancelled'),
        },
      })} />
    }
    const titleRowText = () => host.querySelector('h1')?.parentElement?.textContent ?? ''

    await render(<DraftApprovalFlow />)
    expect(titleRowText()).toContain('下書き')
    expect(host.querySelector('[aria-label="作成の進み"]')).not.toBeNull()

    await act(async () => buttonText('承認を依頼する')!.click())
    expect(titleRowText()).toContain('承認待ち')
    expect(host.querySelector('ol[aria-label="配信の状態"] [aria-current="step"]')?.textContent?.trim()).toBe('承認待ち')

    await act(async () => buttonText('依頼を取り消す')!.click())
    expect(titleRowText()).toContain('下書き')
    expect(titleRowText()).not.toContain('承認待ち')
    expect(host.querySelector('[aria-label="作成の進み"]')).not.toBeNull()
  })

  it('編集できてもテスト送信の鍵が無ければ押し口を隠す', async () => {
    access.role = 'staff'
    rememberStaffIdentity({ role: 'staff', permissionKeys: ['/broadcasts', 'broadcast.definition.edit'] } as StaffMember)
    await render(<BroadcastDetail {...detailProps()} />)
    expect(buttonText('テストを送る')).toBeUndefined()
    rememberStaffIdentity({ role: 'staff', permissionKeys: ['/broadcasts', 'broadcast.definition.edit', 'broadcast.test.send'] } as StaffMember)
    await render(<BroadcastDetail {...detailProps()} />)
    expect(buttonText('テストを送る')).toBeTruthy()
  })

  it('保存値がオーナーでもサーバーの役割が未確認ならテスト送信とCSVを隠す', async () => {
    access.role = null
    window.localStorage.setItem('lh_staff_role', 'owner')
    await render(<BroadcastDetail {...detailProps()} />)
    expect(buttonText('テストを送る')).toBeUndefined()
    expect(buttonText('CSVで書き出す')).toBeUndefined()
  })

  it('下書きは止まった手順（3 内容）から続けるボタンと、テスト送信・CSV・「…」を置く', async () => {
    await render(<BroadcastDetail {...detailProps()} />)
    const resume = linkText('3 内容から続ける')
    expect(resume?.getAttribute('href')).toBe('/broadcasts/new?draft=broadcast-1&step=message')
    expect(buttonText('テストを送る')).toBeTruthy()
    expect(buttonText('CSVで書き出す')).toBeTruthy()
    expect(document.querySelector('[aria-label="配信「未購入者フォロー」の操作"]')).toBeTruthy()
    // 済んだ手順は押すとその手順へ戻る（手順は型の共通部品 Steps。今の段・まだの段は押せない）。
    expect(document.querySelector('[aria-label="メッセージに戻る"]')).toBeNull()
    await act(async () => { (document.querySelector('[aria-label="送る相手に戻る"]') as HTMLButtonElement).click() })
    expect(push).toHaveBeenCalledWith('/broadcasts/new?draft=broadcast-1&step=audience')
    expect(host.textContent).toContain('「3 内容から続ける」で作るのを続けられます。')
  })

  it.each(['削除する', '予約を取り消す'])('詳細の%sは記録済みの対象を示し配信の変更で閉じる', async action => {
    const first = broadcast({ status: 'scheduled', scheduledAt: '2026-08-24T01:00:00.000Z' })
    await render(<BroadcastDetail {...detailProps({ broadcast: first })} />)
    await act(async () => { (document.querySelector('[aria-label="配信「未購入者フォロー」の操作"]') as HTMLButtonElement).click() })
    const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node => node.textContent?.trim() === action)!
    await act(async () => item.click())
    const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]')!
    expect(dialog.textContent).toContain('LINEアカウント'); expect(dialog.textContent).toContain('環境')
    expect(dialog.querySelector('[title="account-a"]')).toBeTruthy()
    await render(<BroadcastDetail {...detailProps({ broadcast: { ...first, id: 'other' } })} />)
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).toBeNull()
  })

  it('詳細の予約取消は確認時の版を送り、409後は読み直すまで再実行しない', async () => {
    const cancel = vi.spyOn(api.broadcasts, 'cancelReservation').mockRejectedValueOnce(new ApiError(409))
    const reload = vi.fn()
    await render(<BroadcastDetail {...detailProps({ broadcast: broadcast({ status: 'scheduled', scheduledAt: '2026-08-24T01:00:00.000Z', version: 7 }), onReload: reload })} />)
    await act(async () => { (document.querySelector('[aria-label="配信「未購入者フォロー」の操作"]') as HTMLButtonElement).click() })
    const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node => node.textContent?.trim() === '予約を取り消す')!
    await act(async () => item.click())
    const dialog = document.querySelector('[role="dialog"]')!
    const confirm = [...dialog.querySelectorAll('button')].find(button => button.textContent?.trim() === '予約を取り消す')!
    await act(async () => { confirm.click() })
    expect(cancel).toHaveBeenCalledWith('broadcast-1', 7)
    expect(dialog.textContent).toContain('ほかの人が予約を変えました。読み直してから、もう一度選んでください')
    expect(dialog.querySelector('[data-save-conflict]')).not.toBeNull()
    expect([...dialog.querySelectorAll('button')].some(button => button.textContent?.trim() === '予約を取り消す')).toBe(false)
    expect(cancel).toHaveBeenCalledTimes(1)
    const reloadButton = [...dialog.querySelectorAll('button')].find(button => button.textContent?.trim() === '最新を読み込んで続ける')!
    await act(async () => reloadButton.click())
    expect(reload).toHaveBeenCalledTimes(1)
    cancel.mockRestore()
  })

  it('詳細の取消が409になり閉じたときも最新の予約を読み直す', async () => {
    const cancel = vi.spyOn(api.broadcasts, 'cancelReservation').mockRejectedValueOnce(new ApiError(409, '', 'VERSION_CONFLICT', { status: 'sending' }))
    const reload = vi.fn()
    await render(<BroadcastDetail {...detailProps({ broadcast: broadcast({ status: 'scheduled', scheduledAt: '2026-08-24T01:00:00.000Z' }), onReload: reload })} />)
    await act(async () => { (document.querySelector('[aria-label="配信「未購入者フォロー」の操作"]') as HTMLButtonElement).click() })
    const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node => node.textContent?.trim() === '予約を取り消す')!
    await act(async () => item.click())
    const dialog = document.querySelector('[role="dialog"]')!
    const confirm = [...dialog.querySelectorAll('button')].find(button => button.textContent?.trim() === '予約を取り消す')!
    await act(async () => { confirm.click() })
    expect(dialog.textContent).toContain('送信が始まったため取り消せません')
    const close = dialog.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')!
    await act(async () => close.click())
    expect(reload).toHaveBeenCalledTimes(1)
    cancel.mockRestore()
  })

  it('承認状態の読み直し失敗時は案内と「読み直す」を出し、送信・取消・削除を灰色＋理由で止め、閲覧のみには編集操作を出さない', async () => {
    const onApprovalReload = vi.fn()
    const pendingState: BroadcastApprovalState = {
      approval: {
        status: 'pending', requestedByStaffId: 'staff-a', requestedAt: '2026-09-25T11:10:00.000Z', approverStaffId: 'staff-b',
        note: null, decidedByStaffId: null, decidedAt: null, rejectReason: null, confirmedCount: null,
      },
      gate: { required: true, recipientCount: 1248, threshold: 1000, singleOperator: false, operatorCount: 2 },
      viewer: { isApprover: false, canApprove: false, isRequester: true },
    }
    const approval = {
      ...approvalProps(pendingState),
      reloadFailed: true,
      reloading: false,
      onReload: onApprovalReload,
    }
    await render(<BroadcastDetail {...detailProps({
      broadcast: broadcast({ status: 'scheduled', scheduledAt: '2099-08-24T01:00:00.000Z', approvalStatus: 'pending', displayStatus: 'pending_approval', displayStatusLabel: '承認待ち' }),
      approval,
    })} />)

    expect(host.textContent).toContain('承認の状態を読み直せませんでした')
    const cancelReq = buttonText('依頼を取り消す')!
    const remindReq = buttonText('もう一度知らせる')!
    expect(cancelReq.getAttribute('aria-disabled')).toBe('true')
    expect(cancelReq.hasAttribute('data-permission-locked')).toBe(true)
    expect(remindReq.getAttribute('aria-disabled')).toBe('true')
    expect(remindReq.hasAttribute('data-permission-locked')).toBe(true)
    await act(async () => { cancelReq.click(); remindReq.click() })
    expect(approval.onCancel).not.toHaveBeenCalled()
    expect(approval.onRemind).not.toHaveBeenCalled()

    await act(async () => { buttonText('読み直す')!.click() })
    expect(onApprovalReload).toHaveBeenCalledTimes(1)

    // 閲覧のみでは従来どおり変える操作を置かず、disabled ボタンも増やさない
    access.role = 'staff'
    rememberStaffIdentity({ role: 'staff', permissionViewKeys: ['/broadcasts', 'broadcast.result.export'] } as StaffMember)
    await render(<BroadcastDetail {...detailProps({
      canEdit: false,
      broadcast: broadcast({ status: 'scheduled', scheduledAt: '2099-08-24T01:00:00.000Z', approvalStatus: 'pending', displayStatus: 'pending_approval', displayStatusLabel: '承認待ち' }),
      approval,
    })} />)
    expect(buttonText('依頼を取り消す')).toBeUndefined()
    expect(document.querySelector('[aria-label="配信「未購入者フォロー」の操作"]')).toBeNull()
    expect(buttons().filter((b) => b.disabled)).toEqual([])
  })

  it('承認状態の読み直し失敗中は「削除する」のメニュー項目を灰色＋理由で止め、開いた後の確認窓からも削除を実行しない', async () => {
    const deleteSpy = vi.spyOn(api.broadcasts, 'delete').mockResolvedValue({ success: true } as never)
    try {
      const rejectedState: BroadcastApprovalState = {
        approval: {
          status: 'rejected', requestedByStaffId: 'staff-a', requestedAt: '2026-09-25T11:10:00.000Z', approverStaffId: 'staff-b',
          note: null, decidedByStaffId: 'staff-b', decidedAt: '2026-09-25T11:20:00.000Z', rejectReason: '修正してください', confirmedCount: null,
        },
        gate: { required: true, recipientCount: 1248, threshold: 1000, singleOperator: false, operatorCount: 2 },
        viewer: { isApprover: false, canApprove: false, isRequester: true },
      }
      const targetBroadcast = broadcast({
        status: 'draft',
        approvalStatus: 'rejected',
        displayStatus: 'draft',
        displayStatusLabel: '下書き',
      })

      // 1. 読み直し失敗中：「…」の「削除する」が灰色＋理由になり、押しても確認窓が開かない
      await render(<BroadcastDetail {...detailProps({
        broadcast: targetBroadcast,
        approval: { ...approvalProps(rejectedState), reloadFailed: true },
      })} />)
      const trigger = document.querySelector<HTMLButtonElement>('[aria-label="配信「未購入者フォロー」の操作"]')!
      await act(async () => trigger.click())
      const deleteMenuItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes('削除する'))!
      expect(deleteMenuItem.getAttribute('aria-disabled')).toBe('true')
      expect(deleteMenuItem.hasAttribute('data-permission-locked')).toBe(true)
      await act(async () => deleteMenuItem.click())
      expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).toBeNull()
      expect(deleteSpy).not.toHaveBeenCalled()

      // 2. 削除の確認窓を開いた後に読み直し失敗へ切り替わった時も、確定処理（deleteBroadcast）で止める
      await render(<BroadcastDetail {...detailProps({
        broadcast: targetBroadcast,
        approval: { ...approvalProps(rejectedState), reloadFailed: false },
      })} />)
      if (!document.querySelector('[role="menu"]')) {
        const openTrigger = document.querySelector<HTMLButtonElement>('[aria-label="配信「未購入者フォロー」の操作"]')!
        await act(async () => openTrigger.click())
      }
      const openDeleteItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes('削除する'))!
      await act(async () => openDeleteItem.click())
      expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).not.toBeNull()

      await render(<BroadcastDetail {...detailProps({
        broadcast: targetBroadcast,
        approval: { ...approvalProps(rejectedState), reloadFailed: true },
      })} />)
      const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]')!
      const confirmDelete = [...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === '削除する')!
      await act(async () => confirmDelete.click())
      expect(deleteSpy).not.toHaveBeenCalled()
    } finally {
      deleteSpy.mockRestore()
    }
  })

  it.each(['busy','reloading'] as const)('承認の%s中は承認と差し戻しの二重実行を防ぐ', async mode => {
    const state: BroadcastApprovalState = {
      approval: {
        status: 'pending', requestedByStaffId: 'staff-a', requestedAt: '2026-09-25T11:10:00.000Z', approverStaffId: 'staff-b',
        note: null, decidedByStaffId: null, decidedAt: null, rejectReason: null, confirmedCount: null,
      },
      gate: { required: true, recipientCount: 1248, threshold: 1000, singleOperator: false, operatorCount: 2 },
      viewer: { isApprover: true, canApprove: true, isRequester: false },
    }
    const approval = { ...approvalProps(state), [mode]: true }
    await render(<BroadcastDetail {...detailProps({
      broadcast: broadcast({ id: 'broadcast-busy', status: 'scheduled', scheduledAt: '2099-08-24T01:00:00.000Z', approvalStatus: 'pending', displayStatus: 'pending_approval', displayStatusLabel: '承認待ち' }),
      approval,
    })} />)
    const reject = buttonText('差し戻す')!
    const approve = buttonText('承認して予約を確定する')!
    expect(reject.disabled).toBe(true)
    expect(approve.disabled).toBe(true)
    await act(async () => { reject.click(); approve.click() })
    expect(approval.onApprove).not.toHaveBeenCalled()
    expect(approval.onReject).not.toHaveBeenCalled()
  })

  it('閲覧のみには変える操作を置かない（押せないボタンも残さない）。CSV は出す', async () => {
    access.role = 'staff'
    rememberStaffIdentity({ role: 'staff', permissionViewKeys: ['/broadcasts', 'broadcast.result.export'] } as StaffMember)
    await render(<BroadcastDetail {...detailProps({ canEdit: false })} />)
    expect(linkText('3 内容から続ける')).toBeUndefined()
    expect(buttonText('テストを送る')).toBeUndefined()
    expect(document.querySelector('[aria-label="配信「未購入者フォロー」の操作"]')).toBeNull()
    expect(linkText('2 送る相手')).toBeUndefined()
    expect(buttonText('CSVで書き出す')).toBeTruthy()
    expect(host.textContent).not.toContain('から続ける')
    expect(buttons().filter((button) => button.disabled).map((button) => button.textContent)).toEqual([])
  })

  it('ほかの人が更新したら帯を出し、「読み直す」で読み直しを頼む（Q28Gb）', async () => {
    const onConflictReload = vi.fn()
    await render(<BroadcastDetail {...detailProps({ conflict: true, onConflictReload })} />)
    const alert = document.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('ほかの人が配信「未購入者フォロー」を更新しました')
    expect(alert?.textContent).toContain('この画面では書き換えません')
    await act(async () => { buttonText('最新を読み込んで続ける')!.click() })
    expect(onConflictReload).toHaveBeenCalledTimes(1)
  })

  it('送る相手を選んでいない下書きは、対象も送り方も全員と読ませない', async () => {
    await render(<BroadcastDetail {...detailProps({
      broadcast: broadcast({ status: 'draft', displayStatus: 'draft', displayStatusLabel: '下書き', scheduledAt: null, targetType: 'tag', targetTagId: null, draftPayload: { draftTargetMode: 'unselected', draftSendChoice: 'unselected' } }),
      audienceLabel: '送る相手は未選択',
    })} />)
    expect(host.textContent).toContain('送る相手は未選択')
    expect(host.textContent).toContain('送る相手を選んでから決まります')
    expect(host.textContent).not.toContain('全員')
  })

  it('承認を頼まれた人は空の理由で押すと欄を知らされ、理由を入れてから差し戻せる（pNiUk）', async () => {
    const state: BroadcastApprovalState = {
      approval: {
        status: 'pending', requestedByStaffId: 'staff-a', requestedAt: '2026-09-25T11:10:00.000Z', approverStaffId: 'staff-b',
        note: '秋の案内です', decidedByStaffId: null, decidedAt: null, rejectReason: null, confirmedCount: null,
      },
      gate: { required: true, recipientCount: 1248, threshold: 1000, singleOperator: false, operatorCount: 2 },
      viewer: { isApprover: true, canApprove: true, isRequester: false },
    }
    const approval = approvalProps(state)
    await render(<BroadcastDetail {...detailProps({
      broadcast: broadcast({ id: 'broadcast-0', status: 'scheduled', scheduledAt: '2026-08-24T01:00:00.000Z', approvalStatus: 'pending', displayStatus: 'pending_approval', displayStatusLabel: '承認待ち' }),
      approval,
    })} />)
    expect(host.textContent).toContain('予約時刻に全員へ一斉送信')
    expect(host.textContent).not.toContain('すぐに全員へ')
    expect(host.textContent).not.toContain('A/B の結果')
    expect(host.textContent).toContain('あなたの承認を待っています')
    expect(host.textContent).toContain('を過ぎると、送らずに期限切れになります。')
    const reject = buttonText('差し戻す')!
    expect(reject.disabled).toBe(false)
    await act(async () => { reject.click() })
    expect(approval.onReject).not.toHaveBeenCalled()
    expect(host.textContent).toContain('保存できません')
    expect(document.getElementById('approval-reject-reason')?.getAttribute('aria-invalid')).toBe('true')
    const input = document.getElementById('approval-reject-reason') as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, '日時を10月に')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(buttonText('差し戻す')!.disabled).toBe(false)
    await act(async () => { buttonText('差し戻す')!.click() })
    expect(approval.onReject).toHaveBeenCalledWith('日時を10月に')
    await act(async () => { buttonText('承認して予約を確定する')!.click() })
    expect(approval.onApprove).toHaveBeenCalledTimes(1)
  })

  it('A34: 人数を確かめられない下書きは「未確定（送る前に確認）」と出し、0人と混ぜない', async () => {
    await render(<BroadcastDetail {...detailProps({ broadcast: broadcast({ totalCount: null }) })} />)
    expect(host.textContent).toContain('人数は未確定（送る前に確認）')
    expect(host.textContent).toContain('宛先 未確定')
    expect(host.textContent).not.toMatch(/(?:^|[^\d,])0 人|— 人|宛先 —/)
  })

  it('A34: 本当に0人の下書きは0人のまま出す（未確定と区別する）', async () => {
    await render(<BroadcastDetail {...detailProps({ broadcast: broadcast({ totalCount: 0 }) })} />)
    expect(host.textContent).toContain('条件なし 0 人')
    expect(host.textContent).toContain('宛先 0')
    expect(host.textContent).not.toContain('未確定')
  })

  it('A34: 人数を確かめられない予約は、取り消しの窓でも0人と言わない', async () => {
    await render(<BroadcastDetail {...detailProps({ broadcast: broadcast({ status: 'scheduled', scheduledAt: '2026-08-24T01:00:00.000Z', totalCount: null }) })} />)
    expect(host.textContent).toContain('人数は未確定（送る前に確認）')
    await act(async () => { (document.querySelector('[aria-label="配信「未購入者フォロー」の操作"]') as HTMLButtonElement).click() })
    const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node => node.textContent?.trim() === '予約を取り消す')!
    await act(async () => item.click())
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('送る予定の 対象の友だち に送らなくなります')
    expect(dialog.textContent).not.toMatch(/— 人|0 人 に/)
  })

  it('送った配信は 複製して作る と CSV。テスト送信は出さない（F3X1Mo）', async () => {
    await render(<BroadcastDetail {...detailProps({
      broadcast: broadcast({ id: 'broadcast-2', status: 'sent', sentAt: '2026-08-20T03:00:00.000Z', successCount: 624, totalCount: 626, displayStatus: 'sent', displayStatusLabel: '送信済み', draftStep: null }),
    })} />)
    expect(linkText('複製して作る')?.getAttribute('href')).toBe('/broadcasts/new?duplicateFrom=broadcast-2')
    expect(buttonText('テストを送る')).toBeUndefined()
    expect(host.textContent).toContain('配信結果')
    expect(host.textContent).toContain('送信に失敗した人がいます（2 人）。')
  })

  it('結果不明がある配信は確認が必要として案内し、失敗と言い切らない', async () => {
    await render(<BroadcastDetail {...detailProps({
      broadcast: broadcast({
        id: 'broadcast-unknown',
        status: 'sent',
        sentAt: '2026-08-20T03:00:00.000Z',
        successCount: 0,
        totalCount: 3,
        displayStatus: 'needs_confirmation',
        displayStatusLabel: '確認が必要',
        ledger: { sent: 0, failed: 0, unknown: 3, inFlight: 0, retryableCount: 0 },
        draftStep: null,
      }),
    })} />)
    expect(host.textContent).toContain('確認が必要')
    expect(host.textContent).toContain('3件は届いたか確かめられませんでした。LINE の側で確かめてください。')
    expect(host.textContent).not.toContain('送信に失敗した人がいます')
    expect(host.textContent).toContain('送信に失敗した人はいません（0 人）。')
  })
})

describe('V8 一斉配信を予約したあと', () => {
  it('送る日時・人数・取り消せる期限を、説明を開かず見出しの直下で読める', async () => {
    await render(<Reserved {...reservedProps()} />)
    const heading = host.querySelector('[data-template-region="heading"]')!
    expect(heading.querySelector('p')?.textContent).toContain('1,213人へ送ります。開始の前までは確かめる・取り消すができます。')
    expect(heading.querySelector('p')?.textContent).toContain('8月24日')
    expect(heading.querySelector('[aria-label="8月キャンペーンのお知らせの説明"]')).toBeNull()
    await render(<Reserved {...reservedProps({ estimate: null })} />)
    expect(host.querySelector('[data-template-region="heading"] p')?.textContent).toContain('対象の友だちへ送ります')
    expect(host.querySelector('[data-template-region="heading"] p')?.textContent).not.toContain('0人')
  })
  it('「予約を取り消す…」で確かめの窓を開く。窓のボタンは 取り消す・やめる・予約のまま残す の順（BeNtj）', async () => {
    const props = reservedProps()
    await render(<Reserved {...props} />)
    await act(async () => { buttonText('予約を取り消す…')!.click() })
    expect(props.openCancel).toHaveBeenCalledTimes(1)
    await render(<Reserved {...props} cancelOpen />)
    const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]')!
    expect(dialog.textContent).toContain('「8月キャンペーンのお知らせ」の予約を取り消しますか？')
    expect(dialog.textContent).toContain('1,213 人 に送らなくなります。取り消すと下書きに戻り、もう一度予約できます。')
    expect(dialog.textContent).toContain('LINEアカウント')
    expect(dialog.textContent).toContain('環境')
    const order = [...dialog.querySelectorAll('button')].map((button) => button.textContent?.trim()).filter((text) => text && text !== '')
    expect(order.slice(-3)).toEqual(['予約を取り消す', 'やめる', '予約のまま残す'])
    await act(async () => { buttonText('予約を取り消す')!.click() })
    expect(props.confirmCancel).toHaveBeenCalledTimes(1)
  })

  it('予約取消は配信記録の複数アカウントを示し、対象が変わると旧窓を閉じる', async () => {
    const multi = broadcast({ id: 'one', targetType: 'multi-account-dedup', lineAccountId: null, accountIds: ['account-a', 'account-b'] })
    const props = reservedProps({ broadcast: multi, cancelOpen: true })
    await render(<Reserved {...props} />)
    const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]')!
    expect(dialog.querySelector('[title="account-a"]')).toBeTruthy()
    expect(dialog.querySelector('[title="account-b"]')).toBeTruthy()
    await render(<Reserved {...props} broadcast={{ ...multi, id: 'two' }} />)
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).toBeNull()
    expect(props.confirmCancel).not.toHaveBeenCalled()
  })
  it('送信元が記録されていない配信は選択中のアカウントで埋めない', async () => {
    await render(<Reserved {...reservedProps({ cancelOpen: true, broadcast: broadcast({ lineAccountId: null, accountIds: null }) })} />)
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')?.textContent).toContain('名前を確認できません')
  })

  it('閲覧のみには 次にできること の操作を置かない（押せないボタンも残さない）', async () => {
    await render(<Reserved {...reservedProps({ canEdit: false })} />)
    expect(buttonText('テストを送る')).toBeUndefined()
    expect(buttonText('複製して別の配信を作る')).toBeUndefined()
    expect(buttonText('予約を取り消す…')).toBeUndefined()
    expect(host.textContent).not.toContain('次にできること')
    expect(buttons().filter((button) => button.disabled)).toEqual([])
    expect(linkText('予約の内容を見る')?.getAttribute('href')).toBe('/broadcasts/detail?id=broadcast-0')
  })
})


it('予約前にはA/B結果を取得せず、送信後は結果を取得する', async () => {
  const result = vi.spyOn(broadcastAbApi, 'result').mockRejectedValue({ status: 404 })
  try {
    await render(<BroadcastDetail {...detailProps({ broadcast: broadcast({ status: 'scheduled' }) })} />)
    expect(result).not.toHaveBeenCalled()
    await render(<BroadcastDetail {...detailProps({ broadcast: broadcast({ status: 'sent' }) })} />)
    expect(result).toHaveBeenCalledWith('broadcast-1')
  } finally { result.mockRestore() }
})
it('予約完了は連携の有無を確認できないSlack通知を約束せず、配信内容の確認へ案内する', async () => {
  await render(<Reserved {...reservedProps()} />)
  expect(host.textContent).not.toContain('Slack')
  expect(host.textContent).toContain('配信の進み具合は「予約の内容を見る」から確認できます。')
  expect(linkText('予約の内容を見る')?.getAttribute('href')).toBe('/broadcasts/detail?id=broadcast-0')
})

it('詳細のテスト送信が1人にも届かなかった時は、完了と言わず窓を残す', async () => {
  const send = vi.spyOn(api.broadcasts, 'testSend').mockResolvedValueOnce({ success: true, sent: 0, failed: 1 })
  const recipients = vi.spyOn(api.accountSettings, 'getTestRecipients').mockResolvedValue({ success: true, confirmationRevision: 0, operatorId: 'staff-1', self: { id: 'me', displayName: '見本の自分', pictureUrl: null }, data: [] })
  try {
    await render(<BroadcastDetail {...detailProps()} />)
    await act(async () => { buttonText('テストを送る')!.click() })
    const button = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((el) => el.textContent?.trim() === '自分に送る')
    await act(async () => { button()!.click() })
    expect(send).toHaveBeenCalledTimes(1)
    expect(button()).toBeTruthy()
  } finally { send.mockRestore(); recipients.mockRestore() }
})
it('詳細のテスト送信で共通情報の未送信理由を案内する', async () => {
  const message = 'テスト送信していません。「営業時間」の共通情報を確認してください。'
  const send = vi.spyOn(api.broadcasts, 'testSend').mockRejectedValueOnce(new ApiError(422, message, 'COMMON_VAR_UNRESOLVED'))
  const recipients = vi.spyOn(api.accountSettings, 'getTestRecipients').mockResolvedValue({ success: true, confirmationRevision: 0, operatorId: 'staff-1', self: { id: 'me', displayName: '見本の自分', pictureUrl: null }, data: [{ id: 'me', displayName: '見本の自分', pictureUrl: null }, { id: 'other', displayName: '別の人', pictureUrl: null }] })
  try {
    await render(<BroadcastDetail {...detailProps()} />)
    await act(async () => { buttonText('テストを送る')!.click() })
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((el) => el.textContent?.trim() === '自分に送る')!.click() })
    expect(host.textContent).toContain(message)
    await render(<BroadcastDetail {...detailProps({broadcast:broadcast({id:'another-broadcast'})})} />)
    expect(host.textContent).not.toContain(message)
  } finally { send.mockRestore(); recipients.mockRestore() }
})
describe('訂正の下書きへの導線',()=>{
 it('送信済みから下書きだけを作り、失敗後の再試行にも同じキーを使う',async()=>{
  const correction=vi.spyOn(api.broadcasts,'correction').mockRejectedValueOnce(new Error('temporary')).mockResolvedValueOnce({success:true,data:{broadcastId:'correction-1'}});
  await render(<BroadcastDetail {...detailProps({broadcast:broadcast({status:'sent',displayStatus:'sent',displayStatusLabel:'送信済み'})})} />);
  const open=async()=>{const trigger=document.querySelector<HTMLButtonElement>('[aria-label="配信「未購入者フォロー」の操作"]')!;await act(async()=>trigger.click());};
  await open();await act(async()=>buttonText('訂正を送る')!.click());
  expect(push).not.toHaveBeenCalled();expect(host.textContent).toContain('訂正の下書きを作れませんでした');
  await open();await act(async()=>buttonText('訂正を送る')!.click());
  expect(correction).toHaveBeenCalledTimes(2);expect(correction.mock.calls[0][1]).toBe(correction.mock.calls[1][1]);expect(push).toHaveBeenCalledWith('/broadcasts/new?draft=correction-1&step=message');
 });
 it('閲覧のみには訂正を作る操作を出さない',async()=>{
  await render(<BroadcastDetail {...detailProps({canEdit:false,broadcast:broadcast({status:'sent',displayStatus:'sent'})})} />);
  expect(buttonText('訂正を送る')).toBeUndefined();
 });
});

it('承認状態の読み直し失敗時に失敗の知らせと「読み直す」を出し、押すと再読み込みを呼ぶ', async () => {
  const onApprovalReload = vi.fn()
  await render(
    <BroadcastDetail
      {...detailProps({
        broadcast: broadcast({ status: 'scheduled', approvalStatus: 'pending', displayStatus: 'pending_approval', displayStatusLabel: '承認待ち' }),
        approval: {
          ...approvalProps(),
          reloadFailed: true,
          onReload: onApprovalReload,
        } as BroadcastDetailProps['approval'],
      })}
    />,
  )
  const notice = host.querySelector('[data-design-part="notice"][data-tone="danger"]')
  expect(notice?.textContent).toContain('承認の状態を読み直せませんでした')
  const retry = buttonText('読み直す')
  expect(retry).toBeTruthy()
  await act(async () => { retry!.click() })
  expect(onApprovalReload).toHaveBeenCalledTimes(1)
})

it('途中で止まった配信は、「いま送っています」「まだ送っていません」と出さず、止めたことと届いた数を出す', async () => {
  await act(async () => { root.render(<BroadcastDetail {...detailProps({ broadcast: broadcast({
    status: 'sending', stopped: true, displayStatus: 'stopped', displayStatusLabel: '停止', draftStep: null, totalCount: 18, successCount: 5,
  }) })} />) })
  const text = host.textContent ?? ''
  expect(text).toContain('途中で止めました')
  expect(text).toContain('送信を止めました')
  expect(text).toContain('今までに届いた数')
  expect(text).not.toMatch(/いま送っています|まだ送っていません|まだありません/)
})
