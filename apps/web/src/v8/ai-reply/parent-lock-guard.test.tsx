// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    search: '',
    listQa: vi.fn(),
    importQa: vi.fn(),
    listLogs: vi.fn(),
    getLog: vi.fn(),
    stopQa: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/auto-replies',
  useSearchParams: () => new URLSearchParams(fx.search),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/components/shared/toast', () => ({ notifyToast: vi.fn(), notifySaved: vi.fn() }))
vi.mock('@/lib/environment-features', () => ({ conversationAiUiEnabled: () => true }))
vi.mock('@/v8/auto-replies/list', () => ({ default: () => <div data-testid="keyword-tab">キーワード一覧</div> }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/session-snapshot', async (original) => ({
  ...(await original<typeof import('@/lib/session-snapshot')>()),
  readSessionSnapshot: () => null,
}))
vi.mock('./api', async (original) => {
  const actual = await original<typeof import('./api')>()
  return {
    ...actual,
    aiReplyApi: {
      ...actual.aiReplyApi,
      settings: vi.fn(async () => ({
        success: true,
        data: { mode: 'draft_only', suspendedReason: null, publishedQaCount: 1, draftQaCount: 0, version: 1 },
      })),
      listQa: (...args: unknown[]) => fx.listQa(...args),
      importQa: (...args: unknown[]) => fx.importQa(...args),
      logs: (...args: unknown[]) => fx.listLogs(...args),
      log: (...args: unknown[]) => fx.getLog(...args),
      stopQa: (...args: unknown[]) => fx.stopQa(...args),
    },
  }
})

import { flushListUrlState } from '@/components/shared/list-url-state'
import AutoRepliesPage from '@/app/auto-replies/page'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.search = 'tab=qa'
  window.history.replaceState(null, '', '/auto-replies?tab=qa')
  flushListUrlState()
  fx.listQa.mockResolvedValue({ success: true, data: { items: [], total: 0 } })
  fx.listLogs.mockResolvedValue({
    success: true,
    data: {
      items: [
        { id: 'log-1', createdAt: '2026-10-01T00:00:00Z', chatId: 'ch-1', friendId: 'fr-1', friendName: '田中', questionText: '営業時間は？', action: 'answered', handoffReason: null, qaEntryId: 'qa-1', qaTitle: '営業時間案内', qaVersion: 1 },
      ],
      total: 1,
      summary: { answered: 1, handedOff: 0, askedAgainRate: 0 },
    },
  })
  fx.getLog.mockResolvedValue({
    success: true,
    data: {
      id: 'log-1',
      createdAt: '2026-10-01T00:00:00Z',
      chatId: 'ch-1',
      friendId: 'fr-1',
      friendName: '田中',
      questionText: '営業時間は？',
      answerText: '10時からです',
      action: 'answered',
      handoffReason: null,
      qaEntryId: 'qa-1',
      qaTitle: '営業時間案内',
      qaVersion: 1,
      qa: { id: 'qa-1', title: '営業時間案内', status: 'published', version: 1 },
      followUps: [],
    },
  })
})

afterEach(() => {
  cleanup()
})

describe('AutoRepliesPage 親タブ切替境界をまたぐ Q&A 取り込み・回答停止のロック保持', () => {
  it('Q&A タブの QaImportDialog で Web 取り込み通信中にキーワードタブへ切り替えて戻っても importQa を2回呼ばない', async () => {
    const holdImport = deferred<unknown>()
    fx.importQa.mockReturnValue(holdImport.promise)
    fx.search = 'tab=qa'

    const view = render(<AutoRepliesPage />)
    fireEvent.click(await screen.findByRole('button', { name: /取り込む（PDF・Web）/ }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'https://example.com/faq' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /取り込みを始める|取り込む/ }))
    await waitFor(() => expect(fx.importQa).toHaveBeenCalledTimes(1))

    // キーワードタブへ切り替えて QaListV8 ごとアンマウントし、再び Q&A タブへ戻す
    fx.search = ''
    view.rerender(<AutoRepliesPage />)
    expect(screen.getByTestId('keyword-tab')).toBeTruthy()

    fx.search = 'tab=qa'
    view.rerender(<AutoRepliesPage />)
    fireEvent.click(await screen.findByRole('button', { name: /取り込む（PDF・Web）/ }))
    const dialog2 = await screen.findByRole('dialog')
    fireEvent.change(within(dialog2).getByRole('textbox'), { target: { value: 'https://example.com/faq' } })
    fireEvent.click(within(dialog2).getByRole('button', { name: /取り込みを始める|取り込む/ }))
    expect(fx.importQa).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdImport.resolve({})
      await Promise.resolve()
    })
  })

  it('AI が答えた記録タブ（AnswerLogV8）で「この答えを止める」通信中に別タブへ切り替えて戻っても stopQa を2回呼ばない', async () => {
    const holdStop = deferred<unknown>()
    fx.stopQa.mockReturnValue(holdStop.promise)
    fx.search = 'tab=ai-log&log=log-1'
    window.history.replaceState(null, '', '/auto-replies?tab=ai-log&log=log-1')
    flushListUrlState()

    const view = render(<AutoRepliesPage />)
    await screen.findByText('10時からです')
    const menuTriggers = screen.getAllByRole('button').filter((b) => b.getAttribute('aria-haspopup') === 'menu')
    fireEvent.click(menuTriggers[menuTriggers.length - 1])
    fireEvent.click(await screen.findByRole('menuitem', { name: 'この答えを止める' }))
    fireEvent.click(await screen.findByRole('button', { name: '止める' }))
    await waitFor(() => expect(fx.stopQa).toHaveBeenCalledTimes(1))

    // Q&A タブへ切り替えて AnswerLogV8 をアンマウントし、再び ai-log タブへ戻す
    fx.search = 'tab=qa'
    window.history.replaceState(null, '', '/auto-replies?tab=qa')
    flushListUrlState()
    view.rerender(<AutoRepliesPage />)

    fx.search = 'tab=ai-log&log=log-1'
    window.history.replaceState(null, '', '/auto-replies?tab=ai-log&log=log-1')
    flushListUrlState()
    view.rerender(<AutoRepliesPage />)

    await screen.findByText('10時からです')
    const menuTriggers2 = screen.getAllByRole('button').filter((b) => b.getAttribute('aria-haspopup') === 'menu')
    fireEvent.click(menuTriggers2[menuTriggers2.length - 1])
    fireEvent.click(await screen.findByRole('menuitem', { name: 'この答えを止める' }))
    fireEvent.click(await screen.findByRole('button', { name: '止める' }))
    expect(fx.stopQa).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdStop.resolve({})
      await Promise.resolve()
    })
  })
})
