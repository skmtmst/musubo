// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ruleEventLabel } from './earning-rule-view'
import type { MileageEarningRuleV6 } from '@/lib/api'

const state = vi.hoisted(() => ({
  query: '',
  earningRulesV6: vi.fn(),
  history: vi.fn(),
  friendsV6: vi.fn(),
  saveOrder: vi.fn(),
  saveDraft: vi.fn(),
  deleteRule: vi.fn(),
  updateRule: vi.fn(),
  createRule: vi.fn(),
  tagsList: vi.fn(),
  toast: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(state.query),
  usePathname: () => '/mileage',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/components/shared/toast', () => ({ notifyToast: state.toast }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: state.tagsList },
      mileage: {
        ...actual.api.mileage,
        earningRulesV6: state.earningRulesV6,
        history: state.history,
        friendsV6: state.friendsV6,
        saveEarningRulesOrder: state.saveOrder,
        saveEarningRuleDraft: state.saveDraft,
        deleteRule: state.deleteRule,
        updateRule: state.updateRule,
        createRule: state.createRule,
      },
    },
  }
})

import { MileageShell } from '@/v8/mileage/frame'
import V8EarningRulesTab from '@/v8/mileage/earning-rules'
import EarningRuleEditPage from './earning-rules/edit/v8-earning-rule-edit'
import EarningRuleCreateV8 from '@/v8/mileage/earning-rule-new/create'

function makeRule(overrides: Partial<MileageEarningRuleV6> = {}): MileageEarningRuleV6 {
  return {
    id: 'r-1',
    published: {
      name: '来店付与', eventType: 'booking_created', source: null, amount: 50,
      initialStatus: 'available', validFrom: null, validUntil: null, status: 'published',
      updatedAt: '2026-09-01T00:00:00Z',
    },
    draft: {
      name: '来店付与', eventType: 'booking_created', source: null, amount: 100,
      initialStatus: 'available', validFrom: null, validUntil: null,
      expiresAfterDays: 365, cancellationEventTypes: [], targetConditions: null, sortOrder: 0,
    },
    draftVersion: 3,
    draftUpdatedAt: '2026-09-01T00:00:00Z',
    publishedVersion: 1,
    metrics30d: { eligible: 10, granted: 4, grantedMiles: 250, excluded: 6 },
    ...overrides,
  }
}

beforeEach(() => {
  state.query = ''
  state.tagsList.mockResolvedValue({ success: true, data: [] })
  state.history.mockResolvedValue({
    success: true,
    data: { summary: { byType: [{ entryType: 'grant', count: 5, amount: 1200 }] } },
  })
  state.friendsV6.mockResolvedValue({
    success: true,
    data: {
      balanceSource: 'musubo',
      items: [],
      summary: { totalMembers: 100, withBalanceCount: 40, available: 8000, pending: 0, monthChange: 0, rankCounts: [], expiringMiles30d: null, nextExpiringAt: null },
      pagination: { total: 100, limit: 1, offset: 0 },
      measuredAt: '2026-10-01T00:00:00Z',
    },
  })
  state.earningRulesV6.mockResolvedValue({
    success: true,
    data: {
      items: [
        makeRule({ id: 'r-pub', publishedVersion: 1 }),
        makeRule({ id: 'r-draft', published: { ...makeRule().published, name: '未公開下書き', status: 'stopped' }, publishedVersion: null, draft: { ...makeRule().draft, name: '未公開下書き' } }),
      ],
      pagination: { total: 2, limit: 100, offset: 0 },
      unassignedLegacyCount: 0,
      measuredAt: '2026-10-01T00:00:00Z',
    },
  })
  state.saveOrder.mockResolvedValue({ success: true, data: {} })
  state.saveDraft.mockResolvedValue({ success: true, data: {} })
  state.deleteRule.mockResolvedValue({ success: true, data: {} })
  state.updateRule.mockResolvedValue({ success: true, data: {} })
  state.createRule.mockResolvedValue({ success: true, data: { id: 'r-new' } })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('たまる決めごとの見せ方', () => {
  it('未知の行動は内部語を出さず運用者の言葉にする', () => {
    expect(ruleEventLabel('message_received', { message_received: 'メッセージ' })).toBe('メッセージ')
    expect(ruleEventLabel('internal_new_event', {})).toBe('その他の行動')
  })
})

describe('たまる決めごと一覧・編集・作成の振る舞い', () => {
  it('30日集計と残高のある人数の平均分母・実額を表示し、未公開下書きだけ削除確認から消せる', async () => {
    render(React.createElement(MileageShell.Provider, {
      value: { tab: 'earning-rules', readonly: false, narrow: false, counts: {}, setCount: () => {} },
    }, React.createElement(V8EarningRulesTab)))
    expect(await screen.findByText('来店付与')).toBeTruthy()
    expect(document.body.textContent).toContain('直近30日 付けたマイル')
    expect(document.body.textContent).toContain('1,200')
    expect(document.body.textContent).toContain('残高の合計')
    expect(document.body.textContent).toContain('8,000')
    // 行の30日額は台帳の実額 250（回数4×下書き100=400 ではない）
    expect(document.body.textContent).toContain('250')
    expect(screen.getByTitle(/残高0の人は除き.*40人で割った平均/)).toBeTruthy()

    // 公開済みには削除を出さず、未公開下書きには削除確認を出す
    fireEvent.click(screen.getByRole('button', { name: '来店付与の操作' }))
    expect(screen.queryByRole('menuitem', { name: 'この決めごとを削除する' })).toBeNull()
    expect(document.querySelector('a[href*="/mileage/earning-rules/edit?id=r-pub"]')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '未公開下書きの操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'この決めごとを削除する' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('を削除しますか？')
    expect(dialog.textContent).toContain('取り消せません')
    fireEvent.click(within(dialog).getByRole('button', { name: /削除/ }))
    await waitFor(() => expect(state.deleteRule).toHaveBeenCalledWith('r-draft'))
  })

  it('残高のある人が0人のときは平均を計算していないと表示し、読込中・失敗・空を言い分ける', async () => {
    state.friendsV6.mockResolvedValue({
      success: true,
      data: {
        balanceSource: 'musubo', items: [],
        summary: { totalMembers: 5, withBalanceCount: 0, available: 0, pending: 0, monthChange: 0, rankCounts: [], expiringMiles30d: null, nextExpiringAt: null },
        pagination: { total: 5, limit: 1, offset: 0 }, measuredAt: '2026-10-01T00:00:00Z',
      },
    })
    state.earningRulesV6.mockResolvedValue({
      success: true,
      data: { items: [], pagination: { total: 0, limit: 100, offset: 0 }, unassignedLegacyCount: 0, measuredAt: '2026-10-01T00:00:00Z' },
    })
    render(React.createElement(MileageShell.Provider, {
      value: { tab: 'earning-rules', readonly: false, narrow: false, counts: {}, setCount: () => {} },
    }, React.createElement(V8EarningRulesTab)))
    expect(await screen.findByText('まだたまる決めごとがありません')).toBeTruthy()
    expect(screen.getByTitle('残高がある人がいないため計算していません')).toBeTruthy()
    cleanup()

    state.earningRulesV6.mockRejectedValue(new Error('offline'))
    render(React.createElement(MileageShell.Provider, {
      value: { tab: 'earning-rules', readonly: false, narrow: false, counts: {}, setCount: () => {} },
    }, React.createElement(V8EarningRulesTab)))
    expect(await screen.findByText('たまる決めごとを読み込めませんでした')).toBeTruthy()
  })

  it('編集画面は下書きだけを版つきで保存し、見つからない・読み込み失敗を言い分ける', async () => {
    state.query = 'id=r-pub'
    render(React.createElement(EarningRuleEditPage))
    const nameInput = await screen.findByDisplayValue('来店付与')
    const helpBtn = document.querySelector('header button')
    if (helpBtn) fireEvent.click(helpBtn)
    expect(document.body.textContent).toContain('動いている内容は変わりません')
    fireEvent.change(nameInput, { target: { value: '来店付与改' } })
    fireEvent.click(screen.getByRole('button', { name: /下書きを保存/ }))
    await waitFor(() => expect(state.saveDraft).toHaveBeenCalledWith('r-pub', expect.objectContaining({
      expectedVersion: 3,
      draft: expect.objectContaining({ name: '来店付与改' }),
    })))
    cleanup()

    state.query = 'id=missing-id'
    render(React.createElement(EarningRuleEditPage))
    expect(await screen.findByText('この決めごとが見つかりません')).toBeTruthy()
    cleanup()

    state.query = 'id=r-pub'
    state.earningRulesV6.mockRejectedValue(new Error('network'))
    render(React.createElement(EarningRuleEditPage))
    expect(await screen.findByText('たまる決めごとを読み込めませんでした')).toBeTruthy()
  })

  it('作成画面は共通ConditionBuilderで対象条件を組み、保存時にpruned条件を下書きへ渡す', async () => {
    render(React.createElement(EarningRuleCreateV8))
    fireEvent.change(screen.getByLabelText(/ルール名|名前/), { target: { value: '条件付き付与' } })
    const amountInput = document.querySelector('input[inputmode="numeric"], input[type="number"]') as HTMLInputElement
    fireEvent.change(amountInput, { target: { value: '20' } })
    fireEvent.click(screen.getByRole('button', { name: /保存して動かす/ }))
    await waitFor(() => expect(state.saveDraft).toHaveBeenCalledWith('r-new', expect.objectContaining({
      draft: expect.objectContaining({ targetConditions: null }),
    })))
  })
})
