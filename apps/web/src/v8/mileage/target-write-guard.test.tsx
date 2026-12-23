// @vitest-environment happy-dom
import { getPageAction, queryPageAction } from '@/test-utils/page-action'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'acc-1',
  role: 'owner' as string | null,
  rules: vi.fn(),
  saveDraft: vi.fn(),
  tags: vi.fn(),
  createRule: vi.fn(),
  saveEarningDraft: vi.fn(),
  testEarningRule: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shared/list-navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/list-navigation')>()),
  useListNavigationRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({ ...(await original<typeof import('@/lib/staff-role')>()), useStaffRole: () => fx.role }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: (...args: unknown[]) => fx.tags(...args) },
      actionScores: {
        ...actual.api.actionScores,
        rules: (...args: unknown[]) => fx.rules(...args),
        saveDraft: (...args: unknown[]) => fx.saveDraft(...args),
      },
      mileage: {
        ...actual.api.mileage,
        createRule: (...args: unknown[]) => fx.createRule(...args),
        saveEarningRuleDraft: (...args: unknown[]) => fx.saveEarningDraft(...args),
        testEarningRule: (...args: unknown[]) => fx.testEarningRule(...args),
      },
    },
  }
})

import ActionScoreRulesV8 from './score-rules'
import EarningRuleCreateV8 from './earning-rule-new/create'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const sampleConfig = {
  configured: true,
  status: 'draft' as const,
  currentDraftVersionId: 'dv-1',
  currentPublishedVersionId: null,
  publishedVersion: null,
  editableVersion: {
    id: 'dv-1',
    versionNumber: 1,
    status: 'draft' as const,
    createdAt: '2026-10-01T00:00:00Z',
    publishedAt: null,
    bands: { min: 0, max: 100, normalMin: 40, highMin: 80 },
    rules: [
      {
        id: 'sr-1',
        name: '返信加点',
        eventType: 'message_received',
        source: 'line_webhook',
        operation: 'delta' as const,
        value: 1,
        frequency: { kind: 'per_day' as const, limit: 1 },
        sameSourceEventOnce: true,
        validFrom: null,
        validUntil: null,
        enabled: true,
      },
    ],
    updatedAt: '2026-10-01T00:00:00Z',
  },
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.accountId = 'acc-1'
  fx.role = 'owner'
  fx.tags.mockResolvedValue({ success: true, data: [] })
  fx.rules.mockResolvedValue({ success: true, data: sampleConfig })
})

afterEach(() => {
  cleanup()
})

describe('マイル・行動スコアルールの店切替時の旧データ書き込み防止と対象別ロック保持', () => {
  it('行動スコアの下書き保存中に店を切り替えて元の店へ戻しても通信完了まで同じ店へ二重保存しない', async () => {
    const holdSave = deferred<{ success: boolean; data: typeof sampleConfig }>()
    const holdLoadAcc2 = deferred<{ success: boolean; data: typeof sampleConfig }>()
    fx.rules.mockImplementation((accountId: string) => {
      if (accountId === 'acc-2') return holdLoadAcc2.promise
      return Promise.resolve({ success: true, data: sampleConfig })
    })
    fx.saveDraft.mockReturnValue(holdSave.promise)

    const view = render(<ActionScoreRulesV8 />)
    await waitFor(() => expect(queryPageAction({ name: '下書きを保存する' })).toBeTruthy())
    fireEvent.click(getPageAction({ name: '下書きを保存する' }))
    await waitFor(() => expect(fx.saveDraft).toHaveBeenCalledTimes(1))

    fx.accountId = 'acc-2'
    view.rerender(<ActionScoreRulesV8 />)
    expect(screen.queryByRole('button', { name: /下書きを保存する|保存しています/ })).toBeNull()

    await act(async () => {
      holdLoadAcc2.resolve({ success: true, data: sampleConfig })
      await Promise.resolve()
    })
    expect(await screen.findByRole('button', { name: '下書きを保存する' })).toBeTruthy()

    fx.accountId = 'acc-1'
    view.rerender(<ActionScoreRulesV8 />)

    const saveBackOnAcc1 = await screen.findByRole('button', { name: '下書きを保存する' })
    fireEvent.click(saveBackOnAcc1)
    expect(fx.saveDraft).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdSave.resolve({ success: true, data: sampleConfig })
      await Promise.resolve()
    })
  })

  it('たまる決めごとの作成保存中に店を切り替えて元の店へ戻しても通信完了まで同じ店へ二重作成しない', async () => {
    const holdCreate = deferred<{ success: boolean; data: { id: string } }>()
    fx.createRule.mockReturnValue(holdCreate.promise)

    const view = render(<EarningRuleCreateV8 />)
    fireEvent.change(await screen.findByLabelText('名前'), { target: { value: '予約特典' } })
    fireEvent.change(screen.getByLabelText('マイル'), { target: { value: '50' } })
    fireEvent.click(getPageAction({ name: '保存して続けて作る' }))
    await waitFor(() => expect(fx.createRule).toHaveBeenCalledTimes(1))

    fx.accountId = 'acc-2'
    view.rerender(<EarningRuleCreateV8 />)
    fx.accountId = 'acc-1'
    view.rerender(<EarningRuleCreateV8 />)

    fireEvent.click(getPageAction({ name: '保存して動かす' }))
    expect(fx.createRule).toHaveBeenCalledTimes(1)

    await act(async () => {
      fx.saveEarningDraft.mockResolvedValue({ success: true, data: {} })
      holdCreate.resolve({ success: true, data: { id: 'er-1' } })
      await Promise.resolve()
    })
  })

  it('たまる決めごとの作成保存中に店切替の一瞬で権限読込中（!canManage の早期 return）を挟んで戻っても同じ店へ二重作成しない', async () => {
    const holdCreate = deferred<{ success: boolean; data: { id: string } }>()
    fx.createRule.mockReturnValue(holdCreate.promise)

    const view = render(<EarningRuleCreateV8 />)
    fireEvent.change(await screen.findByLabelText('名前'), { target: { value: '予約特典' } })
    fireEvent.change(screen.getByLabelText('マイル'), { target: { value: '50' } })
    fireEvent.click(getPageAction({ name: '保存して続けて作る' }))
    await waitFor(() => expect(fx.createRule).toHaveBeenCalledTimes(1))

    // 店切替中の一時的な role=null で EarningRuleCreateV8 の !canManage 早期 return を通る
    fx.accountId = 'acc-2'
    fx.role = null
    view.rerender(<EarningRuleCreateV8 />)

    fx.accountId = 'acc-1'
    fx.role = 'owner'
    view.rerender(<EarningRuleCreateV8 />)

    fireEvent.change(await screen.findByLabelText('名前'), { target: { value: '予約特典2' } })
    fireEvent.change(screen.getByLabelText('マイル'), { target: { value: '50' } })
    fireEvent.click(getPageAction({ name: '保存して動かす' }))
    expect(fx.createRule).toHaveBeenCalledTimes(1)

    await act(async () => {
      fx.saveEarningDraft.mockResolvedValue({ success: true, data: {} })
      holdCreate.resolve({ success: true, data: { id: 'er-1' } })
      await Promise.resolve()
    })
  })

  it('EarningRuleCreateV8 で試算（runTrial）の通信中に一時的に !canManage の早期 return を挟んで戻っても testEarningRule を2回呼ばない', async () => {
    const holdTrial = deferred<{ success: boolean; data: { matchedFriends: number; estimatedTotalMiles: number } }>()
    fx.testEarningRule.mockReturnValue(holdTrial.promise)

    const view = render(<EarningRuleCreateV8 />)
    fireEvent.change(await screen.findByLabelText('名前'), { target: { value: '予約特典' } })
    fireEvent.change(screen.getByLabelText('マイル'), { target: { value: '50' } })
    fireEvent.click(screen.getByRole('button', { name: /試算する|数え直す|計算する|試す/ }))
    await waitFor(() => expect(fx.testEarningRule).toHaveBeenCalledTimes(1))

    fx.role = null
    view.rerender(<EarningRuleCreateV8 />)
    fx.role = 'owner'
    view.rerender(<EarningRuleCreateV8 />)

    fireEvent.change(await screen.findByLabelText('名前'), { target: { value: '予約特典' } })
    fireEvent.change(screen.getByLabelText('マイル'), { target: { value: '50' } })
    fireEvent.click(screen.getByRole('button', { name: /試算する|数え直す|計算する|試す/ }))
    expect(fx.testEarningRule).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdTrial.resolve({ success: true, data: { matchedFriends: 10, estimatedTotalMiles: 500 } })
      await Promise.resolve()
    })
  })
})
