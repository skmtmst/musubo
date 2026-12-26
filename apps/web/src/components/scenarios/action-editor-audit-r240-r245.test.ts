// @vitest-environment happy-dom
import React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, eventsApi } from '@/lib/api'
import ActionEditor, { describeAction, findConditionDraftIssue, type ActionLookups } from './action-editor'
import { scenarioReferenceData } from './scenario-reference-data'

const EDITOR_SRC = fs.readFileSync(path.join(__dirname, 'action-editor.tsx'), 'utf8')

const mocks = vi.hoisted(() => ({
  actionsList: vi.fn(),
  getDraft: vi.fn(),
  saveDraft: vi.fn(),
}))

const stableAccount = { selectedAccountId: 'acc-1', accounts: [] }
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ status: 'ready' as const, features: {}, enabled: () => true }),
}))

const LOOKUPS: ActionLookups = {
  tags: [{ id: 'tag-1', name: '初回案内済み' }],
  fields: [{ id: 'field-1', name: '来店回数' }],
  marks: [{ id: 'mark-1', name: 'フォロー中' }],
  scenarios: [{ id: 'sc-2', name: '次回案内' }],
  vars: [{ varKey: 'points', name: 'ポイント' }],
  templates: [{ id: 'tpl-1', name: '初回クーポン' }],
  reminders: [{ id: 'rem-1', name: '来店リマインド' }],
  events: [{ id: 'ev-1', name: '試食会' }],
}

const makeAction = (actionType: Parameters<typeof describeAction>[0]['actionType'], config: unknown) =>
  ({
    id: `${actionType}-1`,
    scenarioId: 'sc-1',
    hook: 'scenario_completed',
    stepId: null,
    choiceIndex: null,
    sortOrder: 0,
    actionType,
    config,
    condition: null,
    repeatOnRefire: true,
  }) as Parameters<typeof describeAction>[0]

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('送信後アクションの要約・条件検証・候補取得', () => {
  it('動作名と要約は実際の設定から作り、未入力や未選択を明示する', () => {
    expect(describeAction(makeAction('scenario', { op: 'start', scenarioId: 'sc-2' }), LOOKUPS)).toContain('次回案内')
    expect(describeAction(makeAction('friend_field', { fieldId: 'field-1', op: 'set', value: '3' }), LOOKUPS)).toContain('来店回数')
    expect(describeAction(makeAction('event_booking', { eventId: 'ev-1' }), LOOKUPS)).toContain('試食会')
    expect(describeAction(makeAction('event_booking', { eventId: 'ev-1', op: 'cancel', slotId: 'slot-1' }), LOOKUPS)).toBe('申し込みを取り消す「試食会」（選んだ回）')
    expect(describeAction(makeAction('event_booking', { eventId: 'ev-1', op: 'register' }), LOOKUPS)).toBe('イベントに申し込む「試食会」')
    expect(describeAction(makeAction('send_message', { content: '' }), LOOKUPS)).toBe('本文未入力')
    expect(describeAction(makeAction('send_template', { templateId: '' }), LOOKUPS)).toBe('テンプレートを送信（テンプレート未選択）')
    expect(describeAction(makeAction('tag', { op: 'add', tagIds: [] }), LOOKUPS)).toBe('タグを追加（タグ未選択）')
    expect(describeAction(makeAction('tag', { op: 'add', tagIds: ['tag-1'] }), LOOKUPS)).toBe('タグを追加「初回案内済み」')
  })

  it('未完成の条件や空のORを検出し、完成した条件と条件なしは許可する', () => {
    expect(findConditionDraftIssue({ operator: 'AND', rules: [{ type: 'name', value: { text: '', targets: ['display'] } }] })).toContain('未完成')
    expect(findConditionDraftIssue({ operator: 'AND', rules: [{ type: 'tag_exists', value: '' }] })).toContain('未完成')
    expect(findConditionDraftIssue({
      operator: 'AND',
      rules: [{ type: 'name', value: { text: '田中', targets: ['display'] } }],
      groups: [{ operator: 'OR', rules: [] }],
    })).toContain('空の')
    expect(findConditionDraftIssue(null)).toBeNull()
    expect(findConditionDraftIssue({ operator: 'AND', rules: [] })).toBeNull()
    expect(findConditionDraftIssue({ operator: 'AND', rules: [{ type: 'name', value: { text: '田中', targets: ['display'] } }] })).toBeNull()
  })

  it('禁止パターン（行番号固定要約・未実装セット・ID直入力・details要素）を持たず、実描画でイベント予約欄とキャンセル確認を備える', async () => {
    expect(EDITOR_SRC).not.toContain("index === 2 ? 'テキスト送信'")
    expect(EDITOR_SRC).not.toContain('タグ「初回案内済み」を追加する')
    expect(EDITOR_SRC).not.toContain('担当者へSlackと管理画面通知')
    expect(EDITOR_SRC).not.toContain('pruneCondition(next)')
    expect(EDITOR_SRC).not.toContain('<details>')
    expect(EDITOR_SRC).not.toContain('保存済みセットを呼び出す')
    expect(EDITOR_SRC).not.toContain('保存するアクション名')
    expect(EDITOR_SRC).not.toContain('初回案内完了処理')
    expect(EDITOR_SRC).not.toContain('テンプレートID')
    expect(EDITOR_SRC).not.toContain('リマインダID')
    expect(EDITOR_SRC).not.toContain('イベント予約ID')

    vi.spyOn(api.scenarios.actions, 'list').mockResolvedValue({
      success: true,
      data: [makeAction('event_booking', { eventId: 'ev-1', op: 'register', slotId: null })],
    })
    vi.spyOn(api.scenarios, 'getDraft').mockResolvedValue({ success: true, data: { version: 1, draft: { steps: [], afterActions: [] } } } as never)
    vi.spyOn(api.tags, 'list').mockResolvedValue({ success: true, data: [] })
    vi.spyOn(api.friendFields, 'list').mockResolvedValue({ success: true, data: [] })
    vi.spyOn(api.supportMarks, 'list').mockResolvedValue({ success: true, data: [] })
    vi.spyOn(api.scenarios, 'list').mockResolvedValue({ success: true, data: [] })
    vi.spyOn(api.commonVars, 'list').mockResolvedValue({ success: true, data: [] } as never)
    vi.spyOn(api.templates, 'list').mockResolvedValue({ success: true, data: [] } as never)
    vi.spyOn(api.reminders, 'list').mockResolvedValue({ success: true, data: [] })
    vi.spyOn(eventsApi, 'listEvents').mockResolvedValue({ items: [{ id: 'ev-1', name: '試食会' }], total: 1, limit: 200, sort: [] } as never)
    vi.spyOn(eventsApi, 'listSlots').mockResolvedValue([{ id: 'slot-1', starts_at: '2026-10-01T01:00:00Z' }] as never)

    const { container } = render(React.createElement(ActionEditor, {
      scenarioId: 'sc-1',
      hook: 'scenario_completed',
      title: '送信後アクション',
      onClose: vi.fn(),
    }))
    const rowBtn = await screen.findByRole('button', { name: /試食会/ })
    expect(container.querySelector('details')).toBeNull()
    fireEvent.click(rowBtn)
    await waitFor(() => expect(screen.getByRole('button', { name: 'イベント予約の操作' })).toBeTruthy())
    expect(screen.getByRole('button', { name: '開催回' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'キャンセル' })).toBeTruthy()
  })

  it('リマインダ・イベント予約の候補は今のアカウントで絞る', async () => {
    const reminderSpy = vi.spyOn(api.reminders, 'list').mockResolvedValue({ success: true as const, data: [] })
    const eventSpy = vi.spyOn(eventsApi, 'listEvents').mockResolvedValue({ items: [], total: 0, limit: 200, sort: [] })
    await scenarioReferenceData.reminders('r245-acc-a')
    await scenarioReferenceData.events('r245-acc-a')
    expect(reminderSpy).toHaveBeenCalledWith({ accountId: 'r245-acc-a' })
    expect(eventSpy).toHaveBeenCalledWith('r245-acc-a', { limit: 200 })
  })
})
