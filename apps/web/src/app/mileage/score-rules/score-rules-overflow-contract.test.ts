// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ rules: vi.fn(), role: 'owner' as string }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', loading: false }) }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => state.role,
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      actionScores: { ...actual.api.actionScores, rules: state.rules },
    },
  }
})

import ActionScoreRulesPage from '@/v8/mileage/score-rules'

const version = {
  id: 'draft-1',
  versionNumber: 2,
  status: 'draft',
  createdAt: '2026-01-01',
  publishedAt: null,
  bands: { min: 0, max: 100, normalMin: 10, highMin: 30 },
  rules: [
    {
      id: 'rule-1',
      name: '来店',
      eventType: 'booking_created',
      source: 'booking',
      operation: 'delta',
      value: 1,
      frequency: { kind: 'per_day', limit: 1 },
      enabled: true,
    },
  ],
}

beforeEach(() => {
  state.role = 'owner'
  state.rules.mockResolvedValue({
    success: true,
    data: {
      configured: true,
      status: 'published',
      currentDraftVersionId: 'draft-1',
      currentPublishedVersionId: 'published-1',
      editableVersion: version,
      publishedVersion: version,
    },
  })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('スコアのルールの保存エリア', () => {
  it('状態文と押し口をV8のフッター領域へ分けて配置し、4列固定の箱を使わない', async () => {
    const { container } = render(React.createElement(ActionScoreRulesPage))
    const publishButton = await screen.findByRole('button', { name: 'スコアのルールを公開' })
    const template = container.querySelector('[data-page-template="create"]')
    expect(template).not.toBeNull()
    const footer = container.querySelector('[data-template-region="footer"]') as HTMLElement | null
    expect(footer).not.toBeNull()
    expect(within(footer!).getByText(/公開後に起きたことから新しい点数が付きます/)).toBeTruthy()
    expect(within(footer!).getByRole('button', { name: '下書きを保存する' })).toBeTruthy()
    expect(footer!.contains(publishButton)).toBe(true)
    expect(footer!.querySelector('.grid-cols-4')).toBeNull()
    expect(container.querySelector('.sticky.bottom-0')).toBeNull()
  })

  it('閲覧のみの担当者には公開・保存ボタンを出さず、閲覧専用の案内を出す', async () => {
    state.role = 'viewer'
    render(React.createElement(ActionScoreRulesPage))
    expect(await screen.findByText('来店')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'スコアのルールを公開' })).toBeNull()
    expect(screen.queryByRole('button', { name: '下書きを保存する' })).toBeNull()
  })
})
