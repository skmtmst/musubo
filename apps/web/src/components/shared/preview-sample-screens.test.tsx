// @vitest-environment happy-dom
import React, { createRef } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CommonVar, FriendField, ReminderDraftSettings } from '@line-crm/shared'
import EarningRuleEditScreen from '@/app/mileage/earning-rules/edit/v8-earning-rule-edit'
import { BroadcastPreviewRail } from '@/components/broadcasts/broadcast-preview-rail'
import StepPreview from '@/components/scenarios/step-preview'
import { referenceTokenNames } from '@/components/shared/insert-tokens'
import { PREVIEW_SAMPLE } from '@/components/shared/preview-sample'
import { MessageTemplateEditor, type TemplateReferences } from '@/components/templates/message-template-editor'
import { renderWizardPreview } from '@/v8/auto-replies/edit/wizard-preview'
import { EMPTY_FORM } from '@/v8/auto-replies/edit/wizard-model'
import { MessagesStageV8 as ReminderMessagesStage } from '@/v8/reminders/edit-messages'

const mocks = vi.hoisted(() => ({
  friendFieldsList: vi.fn(),
  commonVarsList: vi.fn(),
  earningRulesList: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean }) =>
    React.createElement('a', { href, ...props }, children),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/mileage/earning-rules/edit',
  useSearchParams: () => new URLSearchParams('id=rule-sample-1'),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'acc-sample-1',
    selectedAccount: { id: 'acc-sample-1', name: '青山サロン' },
    accounts: [{ id: 'acc-sample-1', name: '青山サロン' }],
    loading: false,
  }),
}))

vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ status: 'ready', enabled: () => true }),
}))

vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))

vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      friendFields: {
        ...actual.api.friendFields,
        list: (...args: unknown[]) => mocks.friendFieldsList(...args),
      },
      commonVars: {
        ...actual.api.commonVars,
        list: (...args: unknown[]) => mocks.commonVarsList(...args),
      },
      mileage: {
        ...actual.api.mileage,
        earningRulesV6: (...args: unknown[]) => mocks.earningRulesList(...args),
      },
      interpolation: {
        ...actual.api.interpolation,
        candidates: vi.fn().mockResolvedValue({
          success: true,
          data: { accountId: 'acc-sample-1', surface: 'reminder', media: 'line', targetAccountIds: [], candidates: [], capabilities: { dateOffset: true, daysUntil: true } },
        }),
      },
      tags: {
        ...actual.api.tags,
        list: vi.fn().mockResolvedValue({ success: true, data: [] }),
      },
    },
  }
})

const FIELD_DEF_ID = '11111111-1111-4111-8111-111111111111'
const VAR_DEF_ID = '22222222-2222-4222-8222-222222222222'

const SAMPLE_FIELDS: FriendField[] = [
  {
    id: FIELD_DEF_ID,
    accountId: 'acc-sample-1',
    fieldKey: 'pet_name',
    name: '愛犬のお名前',
    fieldType: 'text',
    options: [],
    defaultValue: '',
    sortOrder: 1,
    canInsertText: true,
    createdAt: '',
    updatedAt: '',
  } as unknown as FriendField,
]

const SAMPLE_VARS: CommonVar[] = [
  {
    id: VAR_DEF_ID,
    accountId: 'acc-sample-1',
    varKey: 'campaign_code',
    name: '冬の特典コード',
    value: '',
    status: 'active',
    createdAt: '',
    updatedAt: '',
  } as unknown as CommonVar,
]

const SAMPLE_REFERENCES: TemplateReferences = {
  friendFields: SAMPLE_FIELDS,
  commonVars: SAMPLE_VARS,
}

const ALL_INTERPOLATIONS_TEXT = [
  '{{name}}さま',
  'ご予約: {{reservation.reservation_datetime}} {{reservation.course_name}}（担当 {{reservation.staff_name}}・{{reservation.guest_count}}名）',
  '参加URL: {{reservation.meet_url}} / LIFF: https://liff.line.me/{{liff_id}}',
  'ご回答: {{answer:form_survey:block_course}}',
  '統括項目: {{field_ref:11111111-1111-4111-8111-111111111111:1:pet_name}} / {{var_ref:22222222-2222-4222-8222-222222222222:1:campaign_code}}',
  '店舗項目: {{field.pet_name}} / {{var.campaign_code}} / {{date+3:md_w}}',
].join('\n')

function assertTalkClean(container: HTMLElement, expectedSnippets: readonly string[]) {
  const talks = [...container.querySelectorAll<HTMLElement>('[data-line-preview-part="talk"]')]
  expect(talks.length).toBeGreaterThan(0)
  const combined = talks.map((node) => node.textContent ?? '').join('\n')
  expect(combined).not.toContain('{{')
  expect(combined).not.toContain('}}')
  expect(combined).not.toContain('［差し込みの値］')
  for (const snippet of expectedSnippets) {
    expect(combined).toContain(snippet)
  }
}

beforeEach(() => {
  mocks.friendFieldsList.mockResolvedValue({ success: true, data: SAMPLE_FIELDS })
  mocks.commonVarsList.mockResolvedValue({ success: true, data: SAMPLE_VARS })
  mocks.earningRulesList.mockResolvedValue({
    success: true,
    data: {
      items: [
        {
          id: 'rule-sample-1',
          version: 1,
          isActive: true,
          hasUnpublishedDraft: false,
          draft: {
            name: '来店マイル',
            eventType: 'booking_created',
            source: null,
            amount: 100,
            initialStatus: 'available',
            validFrom: null,
            validUntil: null,
            expiresAfterDays: 365,
            cancellationEventTypes: [],
            targetConditions: null,
            sortOrder: 0,
            notification: {
              enabled: true,
              messageTemplate: `${ALL_INTERPOLATIONS_TEXT}\n付与: {awardedMiles} / 残高: {balance}`,
            },
          },
        },
      ],
      pagination: { total: 1, limit: 100, offset: 0 },
    },
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('主なメッセージ編集画面のスマホ見本で差し込み記号を残さない', () => {
  it('テンプレート編集（テキスト・カード型）のスマホ見本に具体的な見本値を描く', () => {
    const textView = render(
      <MessageTemplateEditor
        value={{ messageType: 'text', messageContent: ALL_INTERPOLATIONS_TEXT }}
        onChange={() => {}}
        targetDate=""
        onTargetDateChange={() => {}}
        references={SAMPLE_REFERENCES}
        referenceState="ready"
      />,
    )
    assertTalkClean(textView.container, [
      PREVIEW_SAMPLE.dateTime,
      PREVIEW_SAMPLE.courseName,
      PREVIEW_SAMPLE.staffName,
      PREVIEW_SAMPLE.liffId,
      PREVIEW_SAMPLE.answer,
      '愛犬のお名前',
      '冬の特典コード',
    ])
    textView.unmount()

    const flexJson = JSON.stringify({
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        contents: [
          { type: 'text', text: '{{reservation.reservation_datetime}} {{answer:form_1:block_1}}' },
          { type: 'text', text: '{{field.pet_name}} {{var.campaign_code}} {{liff_id}}' },
        ],
      },
    })
    const flexView = render(
      <MessageTemplateEditor
        value={{ messageType: 'flex', messageContent: flexJson }}
        onChange={() => {}}
        targetDate=""
        onTargetDateChange={() => {}}
        references={SAMPLE_REFERENCES}
        referenceState="ready"
      />,
    )
    assertTalkClean(flexView.container, [
      PREVIEW_SAMPLE.dateTime,
      PREVIEW_SAMPLE.answer,
      '愛犬のお名前',
      '冬の特典コード',
      PREVIEW_SAMPLE.liffId,
    ])
  })

  it('一斉配信（テキスト・カルーセル・ボタン）のスマホ見本に具体的な見本値を描く', () => {
    const tokenNames = referenceTokenNames(SAMPLE_REFERENCES)
    const carouselColumns = JSON.stringify([
      {
        title: '{{reservation.course_name}}のご案内',
        text: '{{field.pet_name}} / {{answer:form_1:block_1}}',
        actions: [{ type: 'uri', label: '{{var.campaign_code}}を見る', uri: 'https://example.com' }],
      },
    ])
    const { container } = render(
      <BroadcastPreviewRail
        ab={{ hasB: false, tab: 'A', b: null, setTab: vi.fn() } as never}
        afterActionVersionId=""
        audienceDisplayCount={120}
        bubbles={[
          { id: 'b-text', type: 'text', content: { text: ALL_INTERPOLATIONS_TEXT } },
          { id: 'b-carousel', type: 'carousel', content: { columnsJson: carouselColumns } },
        ]}
        confirmAudienceLabel="友だち全員"
        currentStep="message"
        excludeTagId=""
        messageButtons={[{ id: 'btn-1', label: '{{reservation.menu_name}}を予約', url: 'https://example.com' } as never]}
        openTestDialog={vi.fn(async () => {})}
        preflight={null}
        preflightStatus="ready"
        previewCloseRef={createRef<HTMLButtonElement>()}
        reviewKey="sample"
        previewConfirmed={false}
        previewOpen={false}
        previewToggleRef={createRef<HTMLButtonElement>()}
        publishedActions={[]}
        saving={false}
        scheduledLabel={null}
        selectedAccount={{ id: 'acc-sample-1', name: '青山サロン' } as never}
        sendWhenLabel={null}
        setPreviewConfirmed={vi.fn()}
        setPreviewOpen={vi.fn()}
        tags={[]}
        testBlockReason=""
        tokenNames={tokenNames}
      />,
    )
    assertTalkClean(container, [
      PREVIEW_SAMPLE.name,
      PREVIEW_SAMPLE.dateTime,
      PREVIEW_SAMPLE.courseName,
      PREVIEW_SAMPLE.menuName,
      PREVIEW_SAMPLE.liffId,
      PREVIEW_SAMPLE.answer,
      '愛犬のお名前',
      '冬の特典コード',
    ])
  })

  it('シナリオのステップ編集のスマホ見本に具体的な見本値を描く', () => {
    const tokenNames = referenceTokenNames(SAMPLE_REFERENCES)
    const { container } = render(
      <StepPreview
        accountName="青山サロン"
        deliveryMode="elapsed"
        offsetDays={1}
        deliveryTime="10:00"
        offsetHours={0}
        kind="text"
        body={ALL_INTERPOLATIONS_TEXT}
        question={null}
        audienceLabel="購読中の全員"
        tokenNames={tokenNames}
      />,
    )
    assertTalkClean(container, [
      PREVIEW_SAMPLE.name,
      PREVIEW_SAMPLE.dateTime,
      PREVIEW_SAMPLE.courseName,
      PREVIEW_SAMPLE.staffName,
      PREVIEW_SAMPLE.liffId,
      PREVIEW_SAMPLE.answer,
      '愛犬のお名前',
      '冬の特典コード',
    ])
    expect(container.textContent).not.toContain('{{')
  })

  it('リマインダ編集のスマホ見本に友だち情報と共通情報の項目名を含む見本値を描く', async () => {
    const settings: ReminderDraftSettings = {
      name: '予約前日のご案内',
      folderId: null,
      triggerType: 'booking_datetime',
      deliveryMode: 'absolute_time',
      targetCondition: null,
      stopConditions: {
        bookingCancelled: true,
        supportMarkCompleted: false,
        daysAfterTarget: 7,
      },
      steps: [
        {
          stableStepId: 'step-1',
          offsetMinutes: 0,
          offsetDays: -1,
          sendAtTime: '18:00',
          messageType: 'text',
          messageContent: ALL_INTERPOLATIONS_TEXT,
        },
      ],
    } as unknown as ReminderDraftSettings

    const { container } = render(
      <ReminderMessagesStage
        frame={{ boardId: 'sample', title: '通知の中身', steps: <div /> } as never}
        notice={null}
        narrow={false}
        settings={settings}
        onChange={() => {}}
        busy={false}
        onNext={() => {}}
        onSaveDraft={() => {}}
        onCancel={() => {}}
      />,
    )

    await waitFor(() => {
      assertTalkClean(container, [
        PREVIEW_SAMPLE.name,
        PREVIEW_SAMPLE.dateTime,
        PREVIEW_SAMPLE.courseName,
        PREVIEW_SAMPLE.liffId,
        PREVIEW_SAMPLE.answer,
        '愛犬のお名前',
        '冬の特典コード',
      ])
    })
  })

  it('自動応答編集のスマホ見本に具体的な見本値を描く', () => {
    const tokenNames = referenceTokenNames(SAMPLE_REFERENCES)
    const { container } = render(
      <>
        {renderWizardPreview(
          {
            acknowledged: new Set(),
            autoReplyId: 'ar-1',
            conflicts: [],
            dryRun: null,
            form: { ...EMPTY_FORM, mode: 'inline-text', responseContent: ALL_INTERPOLATIONS_TEXT },
            imageContent: null,
            isActive: false,
            matchedLast28Days: 5,
            myIndex: 0,
            myPositionLabel: '1番目',
            orderedRules: [],
            previewAccountName: '青山サロン',
            replyPreviewText: ALL_INTERPOLATIONS_TEXT,
            selectedTemplate: null,
            setAcknowledged: vi.fn(),
            step: 'response',
            testMessage: '予約したいです',
            tokenNames,
            triggerSamples: [{ text: '予約したいです', hit: true }],
          },
          true,
        )}
      </>,
    )
    assertTalkClean(container, [
      PREVIEW_SAMPLE.name,
      PREVIEW_SAMPLE.dateTime,
      PREVIEW_SAMPLE.courseName,
      PREVIEW_SAMPLE.liffId,
      PREVIEW_SAMPLE.answer,
      '愛犬のお名前',
      '冬の特典コード',
    ])
  })

  it('マイルのルール編集のスマホ見本にマイル数値と各項目の見本値を描く', async () => {
    const { container } = render(<EarningRuleEditScreen />)
    await waitFor(() => {
      assertTalkClean(container, [
        PREVIEW_SAMPLE.name,
        PREVIEW_SAMPLE.dateTime,
        PREVIEW_SAMPLE.courseName,
        PREVIEW_SAMPLE.liffId,
        PREVIEW_SAMPLE.answer,
        '愛犬のお名前',
        '冬の特典コード',
        PREVIEW_SAMPLE.awardedMiles,
        PREVIEW_SAMPLE.balance,
      ])
    })
  })
})
