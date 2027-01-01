import { querySupplementaryPageAction } from '@/test-utils/page-action'
// @vitest-environment happy-dom
/*
 * ★V8 （詳細の下書きの頭出し）。
 * 下書きには「テストを送る」が出て、押すとテスト送信の口を呼ぶ。
 * 送った後・予約には出さない（送る相手が決まっているものは予約完了・詳細の流れを使う）。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import BroadcastDetailV8 from '@/v8/broadcast-detail/detail'
import { api, type ApiBroadcast } from '@/lib/api'
import type { StaffMember } from '@line-crm/shared'
import { rememberStaffIdentity, forgetStaffIdentity } from '@/lib/staff-identity-state'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@/lib/api', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual }
})
vi.mock('@/components/shared/toast', () => ({ ...(() => { const notifyToast = vi.fn(); return { notifyToast, notifySaved: notifyToast } })() }))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: () => {} }),
}))
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a> }))

const draft = {
  lineAccountId: 'acc-1',
  id: 'b1',
  title: '未購入者フォロー',
  status: 'draft',
  draftStep: 'message',
  messageContent: 'まだご購入いただいていない方へ',
  totalCount: 18,
  successCount: 0,
  scheduledAt: null,
  sentAt: null,
} as unknown as ApiBroadcast

const baseProps = {
  broadcast: draft,
  insight: null,
  insightState: 'ready' as const,
  audienceLabel: '条件なし',
  accountName: 'LINE公式アカウント',
  tab: 'overview' as const,
  onSelectTab: () => {},
  onExportCsv: () => {},
  onReload: () => {},
  canEdit: true,
  contentRef: { current: null } as React.RefObject<HTMLElement | null>,
  approval: {
    state: null,
    busy: false,
    message: null,
    requesterName: null,
    approverName: null,
    candidates: [],
    messageSummary: null,
    canReRequest: false,
    reApproverId: '',
    reApprovalNote: '',
    onApproverChange: () => {},
    onNoteChange: () => {},
    onRequest: () => {},
    onCancel: () => {},
    onRemind: () => {},
    onReject: () => {},
    onApprove: () => {},
  },
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  rememberStaffIdentity({ role: 'owner', permissionKeys: [] } as unknown as StaffMember)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  forgetStaffIdentity()
  vi.restoreAllMocks()
})

describe('詳細の下書きのテスト送信（Q28Gb）', () => {
  it('下書きには「テストを送る」が出て、窓で確かめてから自分にだけ送る', async () => {
    const testSend = vi.spyOn(api.broadcasts, 'testSend').mockResolvedValue({ success: true, sent: 1, failed: 0 })
    vi.spyOn(api.accountSettings, 'getTestRecipients').mockResolvedValue({ success: true, confirmationRevision: 0, operatorId: 'staff-1', self: { id: 'me', displayName: '見本の自分', pictureUrl: null }, data: [{ id: 'me', displayName: '見本の自分', pictureUrl: null }, { id: 'other', displayName: '別の人', pictureUrl: null }] })
    act(() => {
      root.render(<BroadcastDetailV8 {...baseProps} />)
    })
    const button = (Array.from(host.querySelectorAll('button')).find((el) => el.textContent === 'テストを送る') ?? querySupplementaryPageAction('テストを送る'))
    expect(button).toBeDefined()
    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(testSend).not.toHaveBeenCalled()
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((el) => el.textContent?.trim() === '自分に送る')!.click() })
    expect(testSend).toHaveBeenCalledWith('b1', ['me'])
  })

  it('送った後には「テストを送る」が出ない', () => {
    act(() => {
      root.render(<BroadcastDetailV8 {...baseProps} broadcast={{ ...draft, status: 'sent' } as unknown as ApiBroadcast} />)
    })
    expect(
      (Array.from(host.querySelectorAll('button')).find((el) => el.textContent === 'テストを送る') ?? querySupplementaryPageAction('テストを送る')),
    ).toBeUndefined()
  })
})
