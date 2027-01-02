// @vitest-environment happy-dom
import contractCases from '../../../../worker/src/features/scenarios/scenario-action-contract-cases.json'
import type { ScenarioAction } from '@/lib/api'
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ActionEditor, { toDraftActions, ACTION_KINDS } from './action-editor'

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
  it.each(contractCases)('画面の$actionTypeを各発火点で同じ意味の下書きへ写す', ({ actionType, config, draftType }) => {
    for (const hook of ['step_sent', 'scenario_completed', 'choice_selected'] as const) {
      const draft = toDraftActions([{
        id: 'action', scenarioId: 'scenario', hook, stepId: hook === 'scenario_completed' ? null : 'step',
        choiceIndex: hook === 'choice_selected' ? 0 : null, sortOrder: 0,
        actionType: actionType as ScenarioAction['actionType'], config, condition: null, repeatOnRefire: true,
      }]);
      expect(draft.map(action => action.type)).toEqual(draftType ? [draftType] : []);
      expect(draft[0]?.params).toEqual(config);
      if (draftType) expect(draft[0]).toMatchObject({ hook, choiceKey: hook === 'choice_selected' ? '0' : null });
    }
  });

  it.each([false, true])('移動先の保存で同じIDの古い控えを残さない（入替=%s）', async (swap) => {
    const a = { id: 'a', scenarioId: 'sc-1', hook: 'choice_selected' as const, stepId: 'step', choiceIndex: 1, sortOrder: 0, actionType: 'send_message' as const, config: { content: 'ありがとう' }, condition: null, repeatOnRefire: true };
    net.list.mockResolvedValue({ success: true, data: [a] });
    net.draft.mockResolvedValue({ success: true, data: { version: 3, afterActions: [
      { id: 'a', hook: 'choice_selected', stepId: 'step', choiceKey: '0', type: 'send_message', params: { content: '旧本文' } },
      ...(swap ? [{ id: 'b', hook: 'choice_selected', stepId: 'step', choiceKey: '1', type: 'send_message', params: { content: '別の動作' } }] : []),
    ] } });
    render(React.createElement(ActionEditor, { scenarioId: 'sc-1', hook: 'choice_selected', stepId: 'step', choiceIndex: 1, title: '動作', onClose: vi.fn() }));
    fireEvent.click(await screen.findByRole('button', { name: /ありがとう|メッセージ/ }));
    fireEvent.click(await screen.findByRole('switch', { name: /発動2回目以降も実行する/ }));
    fireEvent.click(screen.getByRole('button', { name: 'このアクションを反映' }));
    await waitFor(() => expect(net.saveDraft).toHaveBeenCalled());
    const payload = net.saveDraft.mock.calls.at(-1)?.[1];
    expect(payload.afterActions.filter((action: { id: string }) => action.id === 'a')).toHaveLength(1);
    expect(payload.afterActions.find((action: { id: string }) => action.id === 'a').choiceKey).toBe('1');
  });

  it('既存の再開操作を新規開始に変えず、解除と対象日を失わない', () => {
    const base = { id: 'a', scenarioId: 's', hook: 'scenario_completed' as const, stepId: null, choiceIndex: null, sortOrder: 0, condition: null, repeatOnRefire: true };
    expect(toDraftActions([{ ...base, actionType: 'scenario', config: { op: 'resume_previous', scenarioId: 'old' } }])[0]).toMatchObject({ type: 'scenario', params: { op: 'resume_previous', scenarioId: 'old' } });
    for (const op of ['stop', 'cancel']) {
      expect(toDraftActions([{ ...base, actionType: 'reminder', config: { reminderId: 'r', op, targetDate: '2099-01-01' } }])[0])
        .toMatchObject({ type: 'stop_reminder', params: { reminderId: 'r', op, targetDate: '2099-01-01' } });
    }
  });

  it('作れる動作9種類を定義し、メッセージ・テンプレート・リマインダ・イベント予約を含む', () => {
    expect(ACTION_KINDS.map(kind => kind.type).sort()).toEqual(contractCases.map(item => item.actionType).sort())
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
