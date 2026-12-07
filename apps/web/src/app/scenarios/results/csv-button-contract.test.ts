// @vitest-environment happy-dom
/*
 * シナリオ結果画面のCSV書き出しボタンが主要ボタンでないことを実描画で確かめる。
 */
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const reference = vi.hoisted(() => ({ scenario: vi.fn(), stats: vi.fn() }))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
  useSearchParams: () => new URLSearchParams('id=sc-1'),
}))
vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => undefined, usePageCrumbs: () => undefined }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => {
  const actual = await importOriginal()
  return { ...actual, useStaffRole: () => 'owner' }
})
vi.mock('@/components/scenarios/scenario-reference-data', () => ({
  scenarioReferenceData: { scenario: reference.scenario, stats: reference.stats, invalidateScenario: () => {} },
}))

import ScenarioResultsV8 from '@/v8/scenarios/results'

const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  reference.scenario.mockReset().mockResolvedValue({
    success: true,
    data: {
      id: 'sc-1', name: '新規登録フォロー', description: null, triggerType: 'friend_add', triggerTagId: null,
      isActive: true, deliveryMode: 'elapsed', allowConcurrent: true, displayOrder: 0, folderId: null,
      lineAccountId: 'account-a', createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z',
      steps: [],
    },
  })
  reference.stats.mockReset().mockResolvedValue({
    success: true,
    data: { enrolledTotal: 1, activeNow: 1, completed: 0, paused: 0, steps: [] },
  })
  vi.stubGlobal('fetch', vi.fn(async () => json({
    success: true,
    data: {
      summary: { active: 0, paused: 0, completed: 0, delivering: 0 },
      subscriptions: [],
      pagination: { total: 0, limit: 50, cursor: '', nextCursor: null },
      testSends: [],
      quota: { limit: null, used: null, remaining: null, state: 'unavailable', reason: null, asOf: '' },
      concurrentBroadcasts: [],
      scenarioClickTotal: 0,
      steps: [],
    },
  })))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('シナリオ結果のCSV書き出し', () => {
  it('主要ボタンにしない', async () => {
    render(React.createElement(ScenarioResultsV8))
    const button = await screen.findByRole('button', { name: 'CSVで書き出す' })
    expect(button.getAttribute('data-variant')).not.toBe('primary')
  })
})
