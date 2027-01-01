// @vitest-environment happy-dom
/* 新規のお客さまへの返信に付ける署名。確認の窓に出た文と、送る文が同じであること。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: () => {} }),
  usePathname: () => '/ops/support',
  useSearchParams: () => new URLSearchParams('audience=lead'),
}))
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a> }))

const net = vi.hoisted(() => ({ signature: vi.fn(), tickets: vi.fn(), reply: vi.fn(), update: vi.fn(), ticket: vi.fn() }))
const ticket = vi.hoisted(() => (i: number) => ({
  id: `t${i}`, ticketNo: i, ticketLabel: `#${i}`, tenantId: 'ten', tenantName: '契約先A', tenantPlanKey: null, tenantPlanStatus: 'active',
  tenantStatus: 'active', staffId: null, staffName: '担当', staffRole: null, staffEmailRegistered: true, kind: 'usage', kindLabel: '使い方',
  subject: `件名${i}`, subjectAuto: false, body: '本文', attachments: [], stage: 'new', stageLabel: '新規', priority: 'medium',
  priorityLabel: '中', channel: 'admin', channelLabel: '管理画面', assigneeStaffId: null, replyCount: 0, firstRepliedAt: null,
  lead: { company: '見本カフェ', email: 'cafe@example.com', replyFrom: 'contact@musubo.jp', source: null, spamReason: null, unverified: false, follows: null },
  lastMessageAt: '2026-10-01T00:00:00Z', resolvedAt: null, closedAt: null, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
}))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      ops: {
        ...actual.api.ops,
        support: {
          ...actual.api.ops.support,
          signature: (...args: unknown[]) => net.signature(...args),
          summary: async () => ({ success: true, data: { byStage: { all: 51, new: 51, in_progress: 0, waiting: 0, resolved: 0, closed: 0 }, kpis: { untouched: 0, untouchedFromLine: 0, avgFirstReplyMinutes: null, prevAvgFirstReplyMinutes: null, resolutionRate: null, prevResolutionRate: null, avgResolutionMinutes: null, prevAvgResolutionMinutes: null } } }),
          tickets: (...args: unknown[]) => net.tickets(...args),
          ticket: (...args: unknown[]) => net.ticket(...args),
          reply: (...args: unknown[]) => net.reply(...args),
          update: (...args: unknown[]) => net.update(...args),
        },
      },
    },
  }
})
vi.mock('./use-ops-read-only', () => ({ useOpsReadOnly: () => false, useOpsReadOnlyState: () => 'writer' as const }))

import OpsSupportV8 from './support'

beforeEach(() => {
  window.history.replaceState(null, '', '/ops/support?audience=lead')
  net.signature.mockResolvedValue({ success: true, data: { text: '――\n担当：{担当者名}', updatedAt: 'x', senderName: '見本 太郎' } })
  net.tickets.mockImplementation(async (params: { offset?: number }) => ({ success: true, data: (params.offset ?? 0) === 0 ? Array.from({ length: 50 }, (_, i) => ticket(i + 1)) : [ticket(51)] }))
  net.ticket.mockImplementation(async (id: string) => ({ success: true, data: { ticket: { ...ticket(Number(id.slice(1))), id }, messages: [], draft: { body: 'ご案内します。', updatedAt: '' }, tenant: { accountCount: 1, staffCount: 1, staffWithLine: 0, pastTickets: 0, pastOpen: 0 } } }))
  net.update.mockResolvedValue({ success: true, data: { ...ticket(1), priority: 'high', priorityLabel: '高' } })
  net.reply.mockResolvedValue({ success: true, data: { ticket: ticket(1), message: {}, mailSent: true, mailSkippedReason: null } })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

const SIGNED = 'ご案内します。\n\n――\n担当：見本 太郎'
async function openConfirm() {
  await waitFor(() => expect((screen.getByLabelText('返信') as HTMLTextAreaElement).value).toBe('ご案内します。'))
  await waitFor(() => expect((screen.getByRole('button', { name: '返信する' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: '返信する' }))
  return screen.getByRole('dialog')
}

test('署名を付けた文を確かめてから、同じ文を送る。入力欄の文には足さない', async () => {
  render(<OpsSupportV8 />)
  const dialog = await openConfirm()
  expect(dialog.textContent).toContain('担当：見本 太郎')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '送信する' })) })
  await waitFor(() => expect(net.reply).toHaveBeenCalledWith('t1', expect.objectContaining({ body: SIGNED })))
})

test('「署名を付ける」がオフの返信には付けない', async () => {
  render(<OpsSupportV8 />)
  fireEvent.click(await screen.findByLabelText('署名を付ける'))
  const dialog = await openConfirm()
  expect(dialog.textContent).not.toContain('担当：見本 太郎')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '送信する' })) })
  await waitFor(() => expect(net.reply).toHaveBeenCalledWith('t1', expect.objectContaining({ body: 'ご案内します。' })))
})
