// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'acc-1',
  search: 'view=edit&id=rule-a&step=basic',
  getRule: vi.fn(),
  listRules: vi.fn(),
  saveDraft: vi.fn(),
  testRule: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/inflow-links/common/rules',
  useSearchParams: () => new URLSearchParams(fx.search),
}))
vi.mock('@/v8/friend-add/list', () => ({ default: () => <div data-testid="friend-add-list">一覧</div> }))
vi.mock('@/components/shared/list-navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/list-navigation')>()),
  useListNavigationRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))
vi.mock('@/lib/use-same-page-url', () => ({ useSamePageUrl: () => ({ replace: vi.fn() }) }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({ ...(await original<typeof import('@/lib/staff-role')>()), useStaffRole: () => 'owner' }))
vi.mock('@/lib/use-insert-token-names', () => ({ useInsertTokenNames: () => new Map() }))
vi.mock('@/components/shared/toast', () => ({ notifySaved: vi.fn(), notifyToast: vi.fn() }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      friendAddRules: {
        ...actual.api.friendAddRules,
        get: (...args: unknown[]) => fx.getRule(...args),
        list: (...args: unknown[]) => fx.listRules(...args),
        saveDraft: (...args: unknown[]) => fx.saveDraft(...args),
        test: (...args: unknown[]) => fx.testRule(...args),
      },
    },
  }
})

import FriendAddSettingsPage from '@/app/inflow-links/common/rules/page'
import FriendAddEditorV8 from './editor'
import { EMPTY_DEFINITION } from './editor-model'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const makeRulePayload = (id: string, name: string) => ({
  success: true,
  data: {
    rule: {
      id,
      name,
      folderName: null,
      friendKind: 'first_time' as const,
      priority: 1,
      status: 'draft' as const,
      isFallback: false,
      version: 1,
      definition: { ...EMPTY_DEFINITION, routeIds: ['rt-1'], scenarioId: 'sc-1' },
    },
    options: { routes: [{ id: 'rt-1', name: '経路1' }], scenarios: [{ id: 'sc-1', name: 'シナリオ1' }], tags: [], folders: [] },
    staffNotification: { status: 'connected' as const },
  },
})

beforeEach(() => {
  vi.clearAllMocks()
  fx.accountId = 'acc-1'
  fx.search = 'view=edit&id=rule-a&step=basic'
  fx.listRules.mockResolvedValue({ success: true, data: { items: [], options: { routes: [], scenarios: [], tags: [], folders: [] } } })
})

afterEach(() => {
  cleanup()
})

describe('友だち追加URLの決まりエディタの対象切替時の旧データ書き込み防止と対象別ロック保持', () => {
  it('ルールAの下書き保存中にルールBへ切り替えると読み込み中表示でAの内容を隠し、Aへ戻しても通信完了まで二重保存しない', async () => {
    const holdSaveA = deferred<{ success: boolean; data: { id: string; version: number } }>()
    const holdLoadB = deferred<ReturnType<typeof makeRulePayload>>()
    fx.getRule.mockImplementation((_accountId: string, ruleId: string) => {
      if (ruleId === 'rule-a') return Promise.resolve(makeRulePayload('rule-a', '初回案内A'))
      return holdLoadB.promise
    })
    fx.saveDraft.mockReturnValue(holdSaveA.promise)

    const view = render(<FriendAddEditorV8 ruleId="rule-a" />)
    await screen.findByDisplayValue('初回案内A')

    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    await waitFor(() => expect(fx.saveDraft).toHaveBeenCalledTimes(1))

    view.rerender(<FriendAddEditorV8 ruleId="rule-b" />)
    expect(screen.queryByDisplayValue('初回案内A')).toBeNull()

    view.rerender(<FriendAddEditorV8 ruleId="rule-a" />)
    await screen.findByDisplayValue('初回案内A')
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    expect(fx.saveDraft).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdLoadB.resolve(makeRulePayload('rule-b', '初回案内B'))
      holdSaveA.resolve({ success: true, data: { id: 'rule-a', version: 2 } })
      await Promise.resolve()
    })
  })

  it('実際のルート入口 FriendAddSettingsPage で下書き保存中に一覧（view 未指定）へ移って戻しても saveDraft を2回呼ばない', async () => {
    const holdSaveA = deferred<{ success: boolean; data: { id: string; version: number } }>()
    fx.getRule.mockResolvedValue(makeRulePayload('rule-a', '初回案内A'))
    fx.saveDraft.mockReturnValue(holdSaveA.promise)
    fx.search = 'view=edit&id=rule-a&step=basic'

    const view = render(<FriendAddSettingsPage />)
    await screen.findByDisplayValue('初回案内A')
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    await waitFor(() => expect(fx.saveDraft).toHaveBeenCalledTimes(1))

    // 一覧表示へ切り替えて FriendAddEditorV8 をアンマウントし、再度 edit へ戻す
    fx.search = ''
    view.rerender(<FriendAddSettingsPage />)
    expect(screen.getByTestId('friend-add-list')).toBeTruthy()

    fx.search = 'view=edit&id=rule-a&step=basic'
    view.rerender(<FriendAddSettingsPage />)
    await screen.findByDisplayValue('初回案内A')
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    expect(fx.saveDraft).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdSaveA.resolve({ success: true, data: { id: 'rule-a', version: 2 } })
      await Promise.resolve()
    })
  })

  it('実際のルート入口 FriendAddSettingsPage の確認ステップでテスト実行（runTest）の通信中に一覧へ移って戻しても test API を2回呼ばない', async () => {
    const holdTest = deferred<{ success: boolean; data: { matched: boolean; actions: string[] } }>()
    fx.getRule.mockResolvedValue(makeRulePayload('rule-a', '初回案内A'))
    fx.testRule.mockReturnValue(holdTest.promise)
    fx.search = 'view=edit&id=rule-a&step=preview'

    const view = render(<FriendAddSettingsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'テストする（送らずに判定）' }))
    await waitFor(() => expect(fx.testRule).toHaveBeenCalledTimes(1))

    fx.search = ''
    view.rerender(<FriendAddSettingsPage />)
    expect(screen.getByTestId('friend-add-list')).toBeTruthy()

    fx.search = 'view=edit&id=rule-a&step=preview'
    view.rerender(<FriendAddSettingsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'テストする（送らずに判定）' }))
    expect(fx.testRule).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdTest.resolve({ success: true, data: { matched: true, actions: [] } })
      await Promise.resolve()
    })
  })
})
