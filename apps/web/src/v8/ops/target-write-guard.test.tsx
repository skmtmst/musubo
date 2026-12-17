// @vitest-environment happy-dom
import { getPageAction } from '@/test-utils/page-action'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpsAnnouncement, OpsApplication } from '@/lib/api'

const state = vi.hoisted(() => ({
  search: 'id=app-a',
  appGet: vi.fn(),
  appContact: vi.fn(),
  appApprove: vi.fn(),
  annList: vi.fn(),
  annUpdate: vi.fn(),
  annRemove: vi.fn(),
  annPreview: vi.fn(),
  tickets: vi.fn(),
  ticket: vi.fn(),
  reply: vi.fn(),
  updateTicket: vi.fn(),
  tenant: vi.fn(),
  changeTenantStatus: vi.fn(),
  impersonateStart: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => '/ops/applications/detail',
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
          ...actual.api.ops.applications,
          get: (...args: unknown[]) => state.appGet(...args),
          contact: (...args: unknown[]) => state.appContact(...args),
          approve: (...args: unknown[]) => state.appApprove(...args),
        },
        announcements: {
          ...actual.api.ops.announcements,
          list: (...args: unknown[]) => state.annList(...args),
          update: (...args: unknown[]) => state.annUpdate(...args),
          remove: (...args: unknown[]) => state.annRemove(...args),
          preview: (...args: unknown[]) => state.annPreview(...args),
        },
        support: {
          ...actual.api.ops.support,
          summary: async () => ({
            success: true,
            data: {
              byStage: { all: 2, new: 2, in_progress: 0, waiting: 0, resolved: 0, closed: 0 },
              kpis: { untouched: 0, untouchedFromLine: 0, avgFirstReplyMinutes: null, prevAvgFirstReplyMinutes: null, resolutionRate: null, prevResolutionRate: null, avgResolutionMinutes: null, prevAvgResolutionMinutes: null },
            },
          }),
          tickets: (...args: unknown[]) => state.tickets(...args),
          ticket: (...args: unknown[]) => state.ticket(...args),
          reply: (...args: unknown[]) => state.reply(...args),
          update: (...args: unknown[]) => state.updateTicket(...args),
        },
        tenant: (...args: unknown[]) => state.tenant(...args),
        changeTenantStatus: (...args: unknown[]) => state.changeTenantStatus(...args),
        impersonation: {
          ...actual.api.ops.impersonation,
          start: (...args: unknown[]) => state.impersonateStart(...args),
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
import OpsAnnouncementEditV8 from './announcement-edit'
import OpsSupportV8 from './support'
import OpsTenantDetailV8 from './tenant-detail'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const appA: OpsApplication = {
  id: 'app-a',
  company_name: '株式会社アルファ',
  contact_name: '担当A',
  email: 'a@example.com',
  phone: '03-1111-1111',
  referral_source: '検索',
  status: 'contacted',
  contact_note: '初回連絡済み',
  contacted_at: '2026-10-29T02:00:00.000Z',
  approved_at: null,
  invite_sent_at: null,
  tenant_id: null,
  created_at: '2026-10-29T01:40:00.000Z',
}

const appB: OpsApplication = {
  ...appA,
  id: 'app-b',
  company_name: '株式会社ベータ',
  email: 'b@example.com',
}

const announcementA: OpsAnnouncement = {
  id: 'ann-a',
  subject: 'お知らせA',
  body: '本文A',
  audienceKind: 'all',
  audiencePlans: [],
  audienceTenantIds: [],
  channels: ['screen'],
  status: 'draft',
  publishAt: null,
  publishedAt: null,
  recipientsTotal: 0,
  lineSent: 0,
  mailSent: 0,
  readCount: 0,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
}

const announcementB: OpsAnnouncement = {
  ...announcementA,
  id: 'ann-b',
  subject: 'お知らせB',
}

beforeEach(() => {
  vi.clearAllMocks()
  state.search = 'id=app-a'
  state.annPreview.mockResolvedValue({ success: true, data: { tenants: 10, staff: 12, lineLinked: 8, withEmail: 10 } })
})

afterEach(() => {
  cleanup()
})

describe('運営画面の対象切替時の旧データ書き込み防止と対象別ロック保持', () => {
  it('申込Aの連絡保存中に申込BへURLを切り替えると読み込み中表示になってAへの誤承認を防ぎ、Aへ戻しても通信完了まで二重送信しない', async () => {
    const holdContactA = deferred<{ success: boolean; data: OpsApplication }>()
    const holdLoadB = deferred<{ success: boolean; data: OpsApplication }>()
    state.appGet.mockImplementation((targetId: string) => {
      if (targetId === 'app-a') return Promise.resolve({ success: true, data: appA })
      return holdLoadB.promise
    })
    state.appContact.mockReturnValue(holdContactA.promise)

    const view = render(<OpsApplicationDetail />)
    await screen.findByRole('heading', { name: '株式会社アルファ' })

    const contactButton = screen.getByRole('button', { name: '連絡済みとして保存' })
    fireEvent.click(contactButton)
    await waitFor(() => expect(state.appContact).toHaveBeenCalledTimes(1))

    state.search = 'id=app-b'
    view.rerender(<OpsApplicationDetail />)

    expect(screen.queryByRole('heading', { name: '株式会社アルファ' })).toBeNull()
    expect(screen.queryByRole('button', { name: '承認して招待メールを送る' })).toBeNull()
    expect(state.appApprove).not.toHaveBeenCalled()

    state.search = 'id=app-a'
    view.rerender(<OpsApplicationDetail />)
    await screen.findByRole('heading', { name: '株式会社アルファ' })

    const contactAgain = screen.getByRole('button', { name: '連絡済みとして保存' })
    fireEvent.click(contactAgain)
    expect(state.appContact).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdLoadB.resolve({ success: true, data: appB })
      holdContactA.resolve({ success: true, data: appA })
      await Promise.resolve()
    })
  })

  it('お知らせAの下書き保存中に別のお知らせBへ切り替えてAへ戻しても通信完了までAへ二重保存しない', async () => {
    state.search = 'id=ann-a'
    const holdUpdateA = deferred<{ success: boolean; data: OpsAnnouncement }>()
    state.annList.mockResolvedValue({ success: true, noticeLineConfigured: true, data: [announcementA, announcementB] })
    state.annUpdate.mockReturnValue(holdUpdateA.promise)

    const view = render(<OpsAnnouncementEditV8 />)
    const saveDraftButton = await screen.findByRole('button', { name: '下書きを保存する' })
    fireEvent.click(saveDraftButton)
    await waitFor(() => expect(state.annUpdate).toHaveBeenCalledTimes(1))

    state.search = 'id=ann-b'
    view.rerender(<OpsAnnouncementEditV8 />)
    await screen.findByDisplayValue('お知らせB')

    state.search = 'id=ann-a'
    view.rerender(<OpsAnnouncementEditV8 />)
    await screen.findByDisplayValue('お知らせA')

    fireEvent.click(screen.getByRole('button', { name: '下書きを保存する' }))
    expect(state.annUpdate).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdUpdateA.resolve({ success: true, data: announcementA })
      await Promise.resolve()
    })
  })

  it('お問い合わせチケット1の優先度変更の通信中にチケット2へ切り替えてチケット1へ戻しても通信完了まで二重送信しない', async () => {
    state.search = ''
    window.history.replaceState(null, '', '/ops/support')
    const t1 = {
      id: 't-1', ticketNo: 1, ticketLabel: '#1', tenantId: 'ten-1', tenantName: '契約先1',
      tenantPlanKey: null, tenantPlanStatus: 'active', tenantStatus: 'active', staffId: null,
      staffName: '担当1', staffRole: null, staffEmailRegistered: true, kind: 'usage', kindLabel: '使い方',
      subject: '質問1', subjectAuto: false, body: '本文1', attachments: [],
      stage: 'new' as const, stageLabel: '新規', priority: 'medium' as const, priorityLabel: '中',
      channel: 'admin', channelLabel: '管理画面', assigneeStaffId: null, replyCount: 0,
      firstRepliedAt: null, lastMessageAt: '2026-10-01T00:00:00Z', resolvedAt: null, closedAt: null,
      createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
    }
    const t2 = { ...t1, id: 't-2', ticketNo: 2, ticketLabel: '#2', subject: '質問2' }
    state.tickets.mockResolvedValue({ success: true, data: [t1, t2], total: 2 })
    state.ticket.mockImplementation(async (id: string) => ({
      success: true,
      data: {
        ticket: id === 't-2' ? t2 : t1,
        messages: [],
        draft: null,
        tenant: { accountCount: 1, staffCount: 1, staffWithLine: 0, pastTickets: 0, pastOpen: 0 },
      },
    }))
    const holdUpdate1 = deferred<{ success: boolean; data: typeof t1 }>()
    state.updateTicket.mockReturnValue(holdUpdate1.promise)

    render(<OpsSupportV8 />)
    await screen.findByText('#1 質問1')
    fireEvent.click(screen.getByRole('button', { name: /優先度を変える/ }))
    const high1 = [...document.querySelectorAll('[role="option"]')].find((el) => el.textContent?.includes('高')) as HTMLElement
    fireEvent.click(high1.querySelector('button') ?? high1)
    await waitFor(() => expect(state.updateTicket).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByText('質問2'))
    await screen.findByText('#2 質問2')

    fireEvent.click(screen.getByText('質問1'))
    await screen.findByText('#1 質問1')

    fireEvent.click(screen.getByRole('button', { name: /優先度を変える/ }))
    const high2 = [...document.querySelectorAll('[role="option"]')].find((el) => el.textContent?.includes('高')) as HTMLElement
    fireEvent.click(high2.querySelector('button') ?? high2)
    expect(state.updateTicket).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdUpdate1.resolve({ success: true, data: { ...t1, priority: 'high', priorityLabel: '高' } })
      await Promise.resolve()
    })
  })

  it('契約先Aの停止通信中に契約先Bへ切り替えて停止窓を開いているとき、Aの完了でBの窓を閉じず、Aへ戻って開き直しても通信完了まで二重送信しない', async () => {
    const holdStatusA = deferred<{ success: boolean }>()
    const makeTenantDetail = (id: string, name: string) => ({
      tenant: {
        id,
        name,
        status: 'active',
        plan_key: 'pro',
        plan_status: 'active',
        trial_ends_at: null,
        current_period_ends_at: '2026-12-31T00:00:00Z',
        created_at: '2026-01-01T00:00:00Z',
        last_login_at: '2026-10-01T00:00:00Z',
      },
      accounts: [],
      members: [],
      audit: [],
    })
    state.tenant.mockImplementation(async (targetId: string) => ({
      success: true,
      data: targetId === 'ten-b' ? makeTenantDetail('ten-b', '契約先ベータ') : makeTenantDetail('ten-a', '契約先アルファ'),
    }))
    state.changeTenantStatus.mockReturnValue(holdStatusA.promise)

    state.search = 'id=ten-a'
    const view = render(<OpsTenantDetailV8 />)
    await screen.findByRole('heading', { name: '契約先アルファ' })
    fireEvent.click(getPageAction({ name: '停止' }))
    fireEvent.change(screen.getByPlaceholderText('契約先アルファ'), { target: { value: '契約先アルファ' } })
    fireEvent.change(screen.getByLabelText('理由（4文字以上）'), { target: { value: '支払い遅延のため停止' } })
    fireEvent.click(screen.getByRole('button', { name: '停止する' }))
    await waitFor(() => expect(state.changeTenantStatus).toHaveBeenCalledTimes(1))

    state.search = 'id=ten-b'
    view.rerender(<OpsTenantDetailV8 />)
    await screen.findByRole('heading', { name: '契約先ベータ' })
    fireEvent.click(getPageAction({ name: '停止' }))
    expect(screen.getByText('契約先ベータ を停止する')).toBeTruthy()

    state.search = 'id=ten-a'
    view.rerender(<OpsTenantDetailV8 />)
    await screen.findByRole('heading', { name: '契約先アルファ' })
    fireEvent.click(getPageAction({ name: '停止' }))
    fireEvent.change(screen.getByPlaceholderText('契約先アルファ'), { target: { value: '契約先アルファ' } })
    fireEvent.change(screen.getByLabelText('理由（4文字以上）'), { target: { value: '支払い遅延のため停止' } })
    fireEvent.click(screen.getByRole('button', { name: '停止する' }))
    expect(state.changeTenantStatus).toHaveBeenCalledTimes(1)

    state.search = 'id=ten-b'
    view.rerender(<OpsTenantDetailV8 />)
    await screen.findByRole('heading', { name: '契約先ベータ' })
    fireEvent.click(getPageAction({ name: '停止' }))
    const tenantCallsBeforeResolve = state.tenant.mock.calls.length

    await act(async () => {
      holdStatusA.resolve({ success: true })
      await Promise.resolve()
    })

    expect(screen.getByText('契約先ベータ を停止する')).toBeTruthy()
    expect(state.tenant.mock.calls.slice(tenantCallsBeforeResolve)).toEqual([])
  })

  it('お知らせの削除APIが失敗したとき finally で対象ロックが解除され、同じお知らせの削除を再試行できる', async () => {
    state.search = 'id=ann-a'
    state.annList.mockResolvedValue({ success: true, noticeLineConfigured: true, data: [announcementA] })
    state.annRemove
      .mockResolvedValueOnce({ success: false, error: '一時エラー' })
      .mockResolvedValueOnce({ success: true })

    render(<OpsAnnouncementEditV8 />)
    await screen.findByDisplayValue('お知らせA')
    fireEvent.click(screen.getByRole('button', { name: '削除する' }))
    const confirmDialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '削除する' }))
    await waitFor(() => expect(state.annRemove).toHaveBeenCalledTimes(1))
    await screen.findAllByText('一時エラー')

    // finally で inFlightTargetsRef が解除されていれば同じ窓から削除を再試行できる
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '削除する' }))
    await waitFor(() => expect(state.annRemove).toHaveBeenCalledTimes(2))
  })

  it('契約先Aの代理ログイン通信中にURLを契約先Bへ切り替えるとBの読込中はAの古い画面を操作できず、B読込完了後はBの操作が解け、Aへ戻しても通信完了までAへ二重送信しない', async () => {
    const holdImpersonateA = deferred<{ success: boolean }>()
    const holdTenantB = deferred<{ success: boolean; data: unknown }>()
    const makeTenantDetail = (id: string, name: string) => ({
      tenant: {
        id,
        name,
        status: 'active',
        plan_key: 'pro',
        plan_status: 'active',
        trial_ends_at: null,
        current_period_ends_at: '2026-12-31T00:00:00Z',
        created_at: '2026-01-01T00:00:00Z',
        last_login_at: '2026-10-01T00:00:00Z',
      },
      accounts: [],
      members: [],
      audit: [],
    })
    state.tenant.mockImplementation((targetId: string) =>
      targetId === 'ten-b'
        ? holdTenantB.promise
        : Promise.resolve({ success: true, data: makeTenantDetail('ten-a', '契約先アルファ') }),
    )
    state.impersonateStart.mockReturnValue(holdImpersonateA.promise)

    state.search = 'id=ten-a'
    const view = render(<OpsTenantDetailV8 />)
    await screen.findByRole('heading', { name: '契約先アルファ' })
    fireEvent.click(getPageAction({ name: '代理ログイン（閲覧のみ）' }))
    fireEvent.click(screen.getByRole('button', { name: '代理ログインを始める' }))
    await waitFor(() => expect(state.impersonateStart).toHaveBeenCalledTimes(1))
    expect(state.impersonateStart).toHaveBeenLastCalledWith('ten-a')

    // URL を ten-b に切り替えた直後（ten-b 読込中）は ten-a の古い画面を見せない
    state.search = 'id=ten-b'
    view.rerender(<OpsTenantDetailV8 />)
    expect(screen.queryByRole('heading', { name: '契約先アルファ' })).toBeNull()

    // ten-b 読込完了後は busy が解けて ten-b の代理ログインボタンが押せる
    await act(async () => {
      holdTenantB.resolve({ success: true, data: makeTenantDetail('ten-b', '契約先ベータ') })
      await Promise.resolve()
    })
    await screen.findByRole('heading', { name: '契約先ベータ' })
    expect(getPageAction({ name: '代理ログイン（閲覧のみ）' }).hasAttribute('disabled')).toBe(false)

    // ten-a に戻しても通信完了まで ten-a への2回目の代理ログインは送らない
    state.search = 'id=ten-a'
    view.rerender(<OpsTenantDetailV8 />)
    await screen.findByRole('heading', { name: '契約先アルファ' })
    fireEvent.click(getPageAction({ name: '代理ログイン（閲覧のみ）' }))
    fireEvent.click(screen.getByRole('button', { name: '代理ログインを始める' }))
    expect(state.impersonateStart).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdImpersonateA.resolve({ success: false, error: '中断' })
      await Promise.resolve()
    })
  })
})
