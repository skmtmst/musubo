// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AutomationFields } from './automation-fields'
import { AutomationReview } from './automation-review'
import { newActionDraft } from './draft-model'
import { EVENTS } from './draft-options'
vi.mock('@/components/shared/friend-picker-field', () => ({ default: ({ onChange }: { onChange: (id: string) => void }) => <button onClick={() => onChange('example')}>見本の友だちを選ぶ</button> }))
afterEach(cleanup)
it('下書きと試す友だちがそろうまで理由をボタンとは別段の箱で示し、条件は変えない', () => {
  const ask = vi.fn()
  const props = { ruleSentence: '見本', previewFailed: false, previewCount: null, totalForDraft: null, savedDraft: null, selectedAccountId: 'example', previewRefreshing: false, refreshAudiencePreview: vi.fn(), testFriendId: '', setTestFriendId: vi.fn(), canEdit: true, askOnePersonTest: ask, saving: false, testing: false, preparingTest: false, testConfirmation: null, draftActions: () => [], testTicketRef: { current: 0 }, setTestConfirmation: vi.fn(), runOnePersonTest: vi.fn(), testRun: null, guarded: vi.fn(), router: { push: vi.fn() }, refreshTestRun: vi.fn(), saveOutcome: 'idle', publishedRuleId: null, existingError: false, setExistingRetry: vi.fn(), hasSameTrigger: false, usedScenarioNames: [], usedTagNames: [], usedCommonActionNames: [] }
  const view = render(<AutomationReview {...props as unknown as React.ComponentProps<typeof AutomationReview>} />)
  const testButton = screen.getByRole('button', { name: '1人で試す' })
  const reason = screen.getByText('下書きを保存すると試せます。')
  expect(reason.getAttribute('role')).toBe('status')
  expect(testButton.parentElement).toBe(reason.parentElement)
  expect(testButton.parentElement?.className).toBeTruthy()
  view.rerender(<AutomationReview {...{ ...props, savedDraft: { followupManagement: { path: '/restaurant-test/line-followup', storeName: '本店' } } } as unknown as React.ComponentProps<typeof AutomationReview>} />)
  expect(screen.getByText('来店フォローの画面で、登録済みのテスト宛先へ試してください')).toBeTruthy()
  expect((screen.getByRole('button', { name: '1人で試す' }) as HTMLButtonElement).disabled).toBe(true)
  view.rerender(<AutomationReview {...{ ...props, savedDraft: {} } as unknown as React.ComponentProps<typeof AutomationReview>} />)
  expect(screen.getByText('試す友だちを選んでください。')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '見本の友だちを選ぶ' }))
  expect(props.setTestFriendId).toHaveBeenCalledWith('example')
  view.rerender(<AutomationReview {...{ ...props, savedDraft: {}, testFriendId: 'example' } as unknown as React.ComponentProps<typeof AutomationReview>} />)
  expect(screen.queryByText('試す友だちを選んでください。')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '1人で試す' }))
  expect(ask).toHaveBeenCalledTimes(1)
})

it('下書き仕上げでは左の4段の見出しに1から4まで抜けなく番号を振り、新規作成では番号を付けない', () => {
  const fieldProps: React.ComponentProps<typeof AutomationFields> = {
    isDraft: true,
    inputError: null,
    name: '見本ルール',
    setName: vi.fn(),
    setInputError: vi.fn(),
    expandedEvents: false,
    normalizedEventQuery: '',
    eventQuery: '',
    setEventQuery: vi.fn(),
    triggerEventGroups: [{ id: 'g1', label: '代表', events: [EVENTS[0]] }],
    matchedEvents: null,
    eventType: 'message_received',
    setEventType: vi.fn(),
    representativeIcon: {},
    setShowAllEvents: vi.fn(),
    usesKeyword: false,
    keyword: '',
    setKeyword: vi.fn(),
    triggerConfig: {},
    setTriggerConfig: vi.fn(),
    tags: [],
    selectedAccountId: 'account-a',
    triggerConfigSummary: '',
    conditionUnreadable: false,
    unknownCondition: false,
    setConditionUnreadable: vi.fn(),
    conditionSummaries: [],
    setConditionOpen: vi.fn(),
    actions: [newActionDraft()],
    setActions: vi.fn(),
    canEdit: true,
    editingActionKey: null,
    actionRowDetail: () => '共通アクション',
    scenarios: [],
    commonActions: [],
    updateAction: vi.fn(),
    tagsLoading: false,
    tagsFailed: false,
  }
  const view = render(<AutomationFields {...fieldProps} />)
  expect(screen.getAllByRole('heading', { level: 2 }).map(node => node.textContent)).toEqual([
    '1. どのルールか',
    '2. 何が起きたら動かすか',
    '3. だれに動かしますか',
    '4. 何をするか',
  ])
  view.rerender(<AutomationFields {...fieldProps} isDraft={false} />)
  expect(screen.getAllByRole('heading', { level: 2 }).map(node => node.textContent)).toEqual([
    '名前',
    'どんなときに動かしますか',
    'だれに動かしますか',
    '何をするか',
  ])
})
