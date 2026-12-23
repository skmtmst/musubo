// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpsApplication } from '@/lib/api'

const state = vi.hoisted(() => ({
  search: 'id=application-1',
  get: vi.fn(),
  contact: vi.fn(),
  approve: vi.fn(),
  resendInvite: vi.fn(),
  tickets: vi.fn(),
  ticket: vi.fn(),
  reply: vi.fn(),
  update: vi.fn(),
  deleteDraft: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => '/ops/support',
  useSearchParams: () => new URLSearchParams(state.search),
}))
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a> }))
vi.mock('./use-ops-read-only', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./use-ops-read-only')>()),
  useOpsReadOnly: () => false,
  useOpsReadOnlyState: () => 'writer' as const,
}))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      ops: {
        ...actual.api.ops,
        applications: {
          get: state.get,
          contact: state.contact,
          approve: state.approve,
          resendInvite: state.resendInvite,
        },
        support: {
          ...actual.api.ops.support,
          summary: async () => ({
            success: true,
            data: {
              byStage: { all: 1, new: 1, in_progress: 0, waiting: 0, resolved: 0, closed: 0 },
              kpis: {
                untouched: 0,
                untouchedFromLine: 0,
                avgFirstReplyMinutes: null,
                prevAvgFirstReplyMinutes: null,
                resolutionRate: null,
                prevResolutionRate: null,
                avgResolutionMinutes: null,
                prevAvgResolutionMinutes: null,
              },
            },
          }),
          tickets: (...args: unknown[]) => state.tickets(...args),
          ticket: (...args: unknown[]) => state.ticket(...args),
          reply: (...args: unknown[]) => state.reply(...args),
          update: (...args: unknown[]) => state.update(...args),
          deleteDraft: (...args: unknown[]) => state.deleteDraft(...args),
        },
      },
      pricingConditions: {
        list: () => Promise.resolve({
          success: true,
          data: [{ id: 'normal', conditionKey: 'normal', internalName: '通常条件', status: 'active', trialPeriod: { unit: 'days', value: 30 }, lineBasicDiscountPercent: 0 }],
        }),
      },
    },
  }
})

import OpsApplicationDetail from './application-detail'
import OpsSupportV8 from './support'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const approvedApplication: OpsApplication = {
  id: 'application-1',
  company_name: '申込会社',
  contact_name: '担当者',
  email: 'applicant@example.com',
  phone: '03-0000-5678',
  referral_source: 'SNS',
  status: 'approved',
  contact_note: '確認済み',
  contacted_at: '2026-10-29T02:00:00.000Z',
  approved_at: '2026-10-29T02:10:00.000Z',
  invite_sent_at: '2026-10-29T02:11:00.000Z',
  tenant_id: null,
  created_at: '2026-10-29T01:40:00.000Z',
}

const sampleTicket = {
  id: 't1',
  ticketNo: 1,
  ticketLabel: '#1',
  tenantId: 'ten',
  tenantName: '契約先A',
  tenantPlanKey: null,
  tenantPlanStatus: 'active',
  tenantStatus: 'active',
  staffId: null,
  staffName: '担当',
  staffRole: null,
  staffEmailRegistered: true,
  kind: 'usage',
  kindLabel: '使い方',
  subject: '件名1',
  subjectAuto: false,
  body: '本文',
  attachments: [],
  stage: 'new',
  stageLabel: '新規',
  priority: 'medium',
  priorityLabel: '中',
  channel: 'admin',
  channelLabel: '管理画面',
  assigneeStaffId: null,
  replyCount: 0,
  firstRepliedAt: null,
  lastMessageAt: '2026-10-01T00:00:00Z',
  resolvedAt: null,
  closedAt: null,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
}

beforeEach(() => {
  state.search = 'id=application-1'
  state.get.mockResolvedValue({ success: true, data: approvedApplication })
  state.tickets.mockResolvedValue({ success: true, data: [sampleTicket] })
  state.ticket.mockResolvedValue({
    success: true,
    data: {
      ticket: sampleTicket,
      messages: [],
      draft: { body: '下書きの返事', updatedAt: '' },
      tenant: { accountCount: 1, staffCount: 1, staffWithLine: 0, pastTickets: 0, pastOpen: 0 },
    },
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('運営画面の処理中スピナーと非連動・二度押し防止', () => {
  it('申込詳細の「招待メールを再送」は通信中にスピナーを出し、二度押しを防ぎ、失敗時に元の表示へ戻る', async () => {
    const hold = deferred<{ success: boolean; error?: string }>()
    state.resendInvite.mockReturnValueOnce(hold.promise)

    render(<OpsApplicationDetail />)
    const button = await screen.findByRole('button', { name: '招待メールを再送' })

    fireEvent.click(button)
    fireEvent.click(button)

    await waitFor(() => expect(button.getAttribute('aria-busy')).toBe('true'))
    expect(state.resendInvite).toHaveBeenCalledTimes(1)

    await act(async () => {
      hold.reject(new Error('network'))
      await Promise.resolve()
    })

    await waitFor(() => expect(button.getAttribute('aria-busy')).toBeNull())
    expect((button as HTMLButtonElement).disabled).toBe(false)
  })

  it('お問い合わせの返信確認窓で「送信する」を押すと「送信する」だけスピナーが出て、左の「下書きを削除」は連動して回らない', async () => {
    state.search = ''
    const hold = deferred<{ success: boolean; error?: string }>()
    state.reply.mockReturnValueOnce(hold.promise)

    render(<OpsSupportV8 />)
    const box = (await screen.findByLabelText('返信')) as HTMLTextAreaElement
    await waitFor(() => expect(box.value).toBe('下書きの返事'))

    fireEvent.click(screen.getByRole('button', { name: '返信する' }))
    const dialog = await screen.findByRole('dialog')
    const deleteDraftButton = within(dialog).getByRole('button', { name: '下書きを削除する' })
    const sendButton = within(dialog).getByRole('button', { name: '送信する' })

    fireEvent.click(sendButton)
    fireEvent.click(sendButton)

    await waitFor(() => expect(sendButton.getAttribute('aria-busy')).toBe('true'))
    expect(deleteDraftButton.getAttribute('aria-busy')).toBeNull()
    expect(state.reply).toHaveBeenCalledTimes(1)

    await act(async () => {
      hold.reject(new Error('send failed'))
      await Promise.resolve()
    })

    await waitFor(() => expect(sendButton.getAttribute('aria-busy')).toBeNull())
    expect(deleteDraftButton.getAttribute('aria-busy')).toBeNull()
  })
})
