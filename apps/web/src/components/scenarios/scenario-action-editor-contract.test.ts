// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ActionEditor, { ACTION_KINDS } from './action-editor'

const net = vi.hoisted(() => ({
  list: vi.fn(),
  draft: vi.fn(),
  saveDraft: vi.fn(),
}))

const stableAccount = { selectedAccountId: 'acc-1', accounts: [] }
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ status: 'ready' as const, features: {}, enabled: () => true }),
}))
vi.mock('./scenario-reference-data', () => ({
  scenarioReferenceData: {
    tags: async () => ({ success: true as const, data: [] }),
    friendFields: async () => ({ success: true as const, data: [] }),
    supportMarks: async () => ({ success: true as const, data: [] }),
    scenarios: async () => ({ success: true as const, data: [] }),
    commonVars: async () => ({ success: true as const, data: [] }),
    templates: async () => ({ success: true as const, data: [] }),
    reminders: async () => ({ success: true as const, data: [] }),
    events: async () => ({ success: true as const, data: [] }),
  },
}))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    api: {
      ...actual.api,
      scenarios: {
        ...actual.api.scenarios,
        list: async () => ({ success: true as const, data: [] }),
        actions: { ...actual.api.scenarios.actions, list: net.list, update: vi.fn(async () => ({ success: true, data: {} })) },
        getDraft: net.draft,
        saveDraft: net.saveDraft,
      },
      tags: { ...actual.api.tags, list: async () => ({ success: true as const, data: [] }) },
      friendFields: { ...actual.api.friendFields, list: async () => ({ success: true as const, data: [] }) },
      supportMarks: { ...actual.api.supportMarks, list: async () => ({ success: true as const, data: [] }) },
      segments: { ...actual.api.segments, count: async () => ({ success: true as const, data: { count: 0 } }) },
    },
  }
})

beforeEach(() => {
  net.list.mockResolvedValue({
    success: true,
    data: [{
      id: 'a-1', scenarioId: 'sc-1', hook: 'scenario_completed', stepId: null, choiceIndex: null,
      sortOrder: 0, actionType: 'send_message', config: { content: 'ありがとう' }, condition: null, repeatOnRefire: true,
    }],
  })
  net.draft.mockResolvedValue({
    success: true,
    data: { version: 3, draft: { steps: [], afterActions: [] } },
  })
  net.saveDraft.mockResolvedValue({ success: true, data: { version: 4 } })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('送信後アクションの契約', () => {
  it('作れる動作9種類を定義し、メッセージ・テンプレート・リマインダ・イベント予約を含む', () => {
    expect(ACTION_KINDS).toHaveLength(9)
    const types = ACTION_KINDS.map((k) => k.type)
    expect(types).toContain('send_message')
    expect(types).toContain('send_template')
    expect(types).toContain('reminder')
    expect(types).toContain('event_booking')
  })

  it('動作ごとの「発動2回目以降も実行する」を持ち、変更時に版付きで下書きAPIへ保存する', async () => {
    render(React.createElement(ActionEditor, {
      scenarioId: 'sc-1',
      hook: 'scenario_completed',
      title: '送信後アクション',
      onClose: vi.fn(),
    }))
    await waitFor(() => expect(net.draft).toHaveBeenCalledWith('sc-1', 'acc-1'))
    const expandBtn = await screen.findByRole('button', { name: /ありがとう|メッセージ/ })
    fireEvent.click(expandBtn)
    const repeatSwitch = await screen.findByRole('switch', { name: /発動2回目以降も実行する/ })
    expect(repeatSwitch.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(repeatSwitch)
    fireEvent.click(screen.getByRole('button', { name: 'このアクションを反映' }))
    await waitFor(() => expect(net.saveDraft).toHaveBeenCalledWith(
      'sc-1',
      expect.objectContaining({
        expectedVersion: 3,
        afterActions: expect.any(Array),
      }),
    ))
  })
})
