// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ rules: vi.fn() }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', loading: false }) }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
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

const LONG_NAME = 'とても長い行動スコアのルール名で省略されても全文が読める'

beforeEach(() => {
  const version = {
    id: 'draft-1',
    versionNumber: 1,
    status: 'draft',
    createdAt: '2026-01-01',
    publishedAt: null,
    bands: { min: 0, max: 100, normalMin: 10, highMin: 30 },
    rules: [
      {
        id: 'rule-add',
        name: LONG_NAME,
        eventType: 'booking_created',
        source: 'booking',
        operation: 'delta',
        value: 5,
        frequency: { kind: 'per_day', limit: 1 },
        enabled: true,
      },
      {
        id: 'rule-sub',
        name: '30日間反応がない',
        eventType: 'inactivity_30d',
        source: 'scheduler',
        operation: 'delta',
        value: -3,
        frequency: { kind: 'per_day', limit: 3 },
        enabled: true,
      },
      {
        id: 'rule-zero',
        name: 'ブロックした',
        eventType: 'friend_unfollow',
        source: 'line_webhook',
        operation: 'set',
        value: 0,
        frequency: { kind: 'unlimited', limit: 1 },
        enabled: true,
      },
    ],
  }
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

describe('スコアのルールの行表示', () => {
  it('点数の向き・頻度・省略時の全文案内・操作ボタンを各行に出す', async () => {
    render(React.createElement(ActionScoreRulesPage))
    const longLabel = await screen.findByText(LONG_NAME)
    expect(longLabel.getAttribute('title')).toBe(LONG_NAME)
    expect(longLabel.closest('button')?.className).toContain('col-span-12')
    expect(longLabel.closest('button')?.className).toContain('sm:col-span-6')

    expect(screen.getByText('+5')).toBeTruthy()
    expect(screen.getByText('−3')).toBeTruthy()
    expect(screen.getByText('0にする')).toBeTruthy()
    expect(screen.getByText('1日に1回まで')).toBeTruthy()
    expect(screen.getByText('1日ごと 3回まで')).toBeTruthy()
    expect(screen.getByText('行動するたび')).toBeTruthy()
    expect(screen.getByRole('button', { name: new RegExp(`${LONG_NAME}.*操作`) })).toBeTruthy()
  })
})
