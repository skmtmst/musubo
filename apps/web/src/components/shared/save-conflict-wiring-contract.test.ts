// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyLayout } from '@line-crm/shared'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const nav = vi.hoisted(() => ({
  pathname: '/',
  query: '',
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
}))

const stableRouter = vi.hoisted(() => ({
  push: (...args: unknown[]) => nav.push(...args),
  replace: (...args: unknown[]) => nav.replace(...args),
  back: (...args: unknown[]) => nav.back(...args),
  forward: (...args: unknown[]) => nav.forward(...args),
  refresh: (...args: unknown[]) => nav.refresh(...args),
  prefetch: (...args: unknown[]) => nav.prefetch(...args),
}))

const stableAccountObj = vi.hoisted(() => ({
  selectedAccountId: 'account-a',
  selectedAccount: { id: 'account-a', name: '本店', displayName: '本店LINE', liffId: 'liff-1' },
  accounts: [{ id: 'account-a', name: '本店', displayName: '本店LINE', liffId: 'liff-1' }],
  loading: false,
  error: null as string | null,
}))

const mocks = vi.hoisted(() => ({
  formsGet: vi.fn(),
  formsUpdate: vi.fn(),
  remindersCreateDraft: vi.fn(),
  remindersGetDraft: vi.fn(),
  remindersSaveDraft: vi.fn(),
  remindersValidateDraft: vi.fn(),
  tagsDefinition: vi.fn(),
  tagsDependencies: vi.fn(),
  tagsUpdateDefinition: vi.fn(),
  tagGroupsList: vi.fn(),
  templatesGet: vi.fn(),
  templatesUpdate: vi.fn(),
  autoRepliesGetDraft: vi.fn(),
  autoRepliesGet: vi.fn(),
  autoRepliesSaveDraft: vi.fn(),
  autoRepliesValidateDraft: vi.fn(),
  autoRepliesList: vi.fn(),
  autoRepliesConflicts: vi.fn(),
  friendAddGet: vi.fn(),
  friendAddList: vi.fn(),
  friendAddConflicts: vi.fn(),
  friendAddSaveDraft: vi.fn(),
  richMenuGet: vi.fn(),
  richMenuUpdate: vi.fn(),
  richMenuList: vi.fn(),
  scenarioGet: vi.fn(),
  scenarioUpdate: vi.fn(),
  scenarioRefGet: vi.fn(),
  commonVarDetail: vi.fn(),
  commonVarUpdate: vi.fn(),
  conversionsPoints: vi.fn(),
  conversionsCreate: vi.fn(),
  conversionsPreview: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, ...rest }: { children: React.ReactNode; href: string; prefetch?: boolean } & Record<string, unknown>) =>
    React.createElement('a', { href, ...rest }, children),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => stableRouter,
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.query),
  useParams: () => ({}),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => stableAccountObj,
}))

vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
  usePageChrome: () => ({ title: '' }),
}))

vi.mock('@/lib/staff-role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/staff-role')>()
  return { ...actual, useStaffRole: () => 'owner', canManageRole: () => true }
})

vi.mock('@/lib/use-feature-access', () => ({
  useFeatureAccess: () => true,
  usePermissionAccess: () => true,
}))

vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ status: 'ready', enabled: () => true }),
}))

vi.mock('@/lib/use-narrow-viewport', () => ({
  useNarrowViewport: () => false,
}))

vi.mock('@/components/auto-replies/inline-action-list', () => ({
  default: () => null,
  useActionOptions: () => ({ tags: [], fields: [], marks: [], scenarios: [], vars: [], notificationRules: [] }),
}))

vi.mock('@/components/scenarios/scenario-reference-data', () => ({
  scenarioReferenceData: {
    scenario: (...args: unknown[]) => mocks.scenarioRefGet(...args),
    stats: vi.fn(async () => ({ success: true, data: { enrolledTotal: 10, activeNow: 5, completed: 5, paused: 0, steps: [] } })),
    templates: vi.fn(async () => ({ success: true, data: [] })),
    tags: vi.fn(async () => ({ success: true, data: [] })),
    friendFields: vi.fn(async () => ({ success: true, data: [] })),
    supportMarks: vi.fn(async () => ({ success: true, data: [] })),
    scenarios: vi.fn(async () => ({ success: true, data: [] })),
  },
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  const emptyList = vi.fn(async () => ({ success: true as const, data: [] as never[] }))
  return {
    ...actual,
    fetchApi: vi.fn(async () => ({ success: true, data: [] })),
    bookingApi: {
      ...actual.bookingApi,
      listMenus: vi.fn(async () => ({ menus: [] })),
      listMenuStaff: vi.fn(async () => ({ staff: [] })),
    },
    api: {
      ...actual.api,
      staff: {
        ...actual.api.staff,
        me: vi.fn(async () => ({ success: true as const, data: { role: 'owner' } })),
      },
      folders: {
        ...actual.api.folders,
        list: emptyList,
      },
      friendFields: {
        ...actual.api.friendFields,
        list: emptyList,
      },
      friends: {
        ...actual.api.friends,
        list: vi.fn(async () => ({ success: true as const, data: { items: [], total: 0 } })),
      },
      trackedLinks: {
        ...actual.api.trackedLinks,
        list: emptyList,
      },
      events: {
        ...actual.api.events,
        list: emptyList,
      },
      commonActions: {
        ...actual.api.commonActions,
        resources: vi.fn(async () => ({ success: false as const, error: 'none' })),
      },
      analytics: {
        ...actual.api.analytics,
        v6Funnels: { list: emptyList },
      },
      nenCampaigns: {
        ...actual.api.nenCampaigns,
        settings: vi.fn(async () => ({ success: true as const, data: { items: [] } })),
      },
      automations: {
        ...actual.api.automations,
        list: emptyList,
      },
      forms: {
        ...actual.api.forms,
        list: emptyList,
        get: mocks.formsGet,
        update: mocks.formsUpdate,
      },
      reminders: {
        ...actual.api.reminders,
        list: emptyList,
        createDraft: mocks.remindersCreateDraft,
        getDraft: mocks.remindersGetDraft,
        saveDraft: mocks.remindersSaveDraft,
        validateDraft: mocks.remindersValidateDraft,
      },
      tags: {
        ...actual.api.tags,
        list: emptyList,
        definition: mocks.tagsDefinition,
        dependencies: mocks.tagsDependencies,
        updateDefinition: mocks.tagsUpdateDefinition,
      },
      tagGroups: {
        ...actual.api.tagGroups,
        list: mocks.tagGroupsList,
      },
      templates: {
        ...actual.api.templates,
        list: emptyList,
        get: mocks.templatesGet,
        update: mocks.templatesUpdate,
      },
      autoReplies: {
        ...actual.api.autoReplies,
        getDraft: mocks.autoRepliesGetDraft,
        get: mocks.autoRepliesGet,
        saveDraft: mocks.autoRepliesSaveDraft,
        validateDraft: mocks.autoRepliesValidateDraft,
        list: mocks.autoRepliesList,
        conflicts: mocks.autoRepliesConflicts,
      },
      friendAddRules: {
        ...actual.api.friendAddRules,
        get: mocks.friendAddGet,
        list: mocks.friendAddList,
        conflicts: mocks.friendAddConflicts,
        saveDraft: mocks.friendAddSaveDraft,
      },
      richMenuGroups: {
        ...actual.api.richMenuGroups,
        get: mocks.richMenuGet,
        update: mocks.richMenuUpdate,
        list: mocks.richMenuList,
      },
      scenarios: {
        ...actual.api.scenarios,
        list: emptyList,
        get: mocks.scenarioGet,
        update: mocks.scenarioUpdate,
        confirmation: vi.fn(async () => ({ success: true as const, data: { contentRevision: 1, activeCount: 0, rowIdSum: 0, rowIdSquareSum: 0, totalCount: 0, totalRowIdSum: 0, totalRowIdSquareSum: 0, referrers: [] } })),
        simulate: vi.fn(async () => ({ success: true as const, data: { audience: { newStartPlanned: 0 }, steps: [] } })),
        runs: vi.fn(async () => ({ success: true as const, data: { steps: [], subscriptions: [], testSends: [], quota: { remaining: null, state: 'unlimited' } } })),
        triggers: { list: vi.fn(async () => ({ success: true as const, data: [{ id: 'tr-1', kind: 'friend_add', tagId: null }] })) },
        actions: { list: emptyList },
        preview: vi.fn(async () => ({ success: true as const, data: { steps: [] } })),
      },
      commonVars: {
        ...actual.api.commonVars,
        list: emptyList,
        detail: mocks.commonVarDetail,
        update: mocks.commonVarUpdate,
        schedules: emptyList,
        impactPreview: vi.fn(async () => ({ success: true as const, data: { total: 0, items: [], impactProof: 'proof-1' } })),
        deleteImpact: vi.fn(async () => ({ success: true as const, data: { variable: { id: 'var-1', name: '営業時間', varKey: 'hours' }, total: 0, blockingTotal: 0, historicalTotal: 0, unscopedFormTotal: 0, canDelete: true, byKind: {}, items: [], unavailableReferences: [], checkedAt: '2026-10-01T00:00:00Z', recommendedAction: 'delete' } })),
      },
      conversions: {
        ...actual.api.conversions,
        points: mocks.conversionsPoints,
        createDefinition: mocks.conversionsCreate,
        previewDefinition: mocks.conversionsPreview,
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import FormEditV8 from '@/v8/form-edit/edit'
import NewReminderV8 from '@/v8/reminders/new/new'
import ReminderEditV8 from '@/v8/reminders/edit'
import TagEditV8 from '@/v8/tag-edit/edit'
import TemplateMessageEditor from '@/v8/template-edit/message'
import AutoReplyWizardV8 from '@/v8/auto-replies/edit/wizard'
import FriendAddEditorV8 from '@/v8/friend-add/editor'
import RichMenuCreateV8 from '@/v8/rich-menus/new/create'
import ScenarioDetailV8 from '@/v8/scenario-detail/detail'
import EditCommonVarV8 from '@/v8/common-vars-edit/edit'
import ConversionCreateV8 from '@/v8/conversions/create'

function conflictBand(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-save-conflict]')
  if (!el) throw new Error('SaveConflictBand ([data-save-conflict]) not found')
  return el
}

beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  verifiedStaffRole('owner')
  forgetSessionSnapshot()
  nav.pathname = '/'
  nav.query = ''
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  forgetStaffIdentity()
  forgetSessionSnapshot()
})

describe('12画面それぞれの409保存競合で共通帯・比較・最新再読込が接続される', () => {
  it('1. 回答フォーム編集(v8/form-edit/edit.tsx): 409競合で帯・比較窓・最新再読込が動く', async () => {
    const layout = emptyLayout()
    layout.sections = [{ id: 's1', name: '基本', blocks: [{ id: 'q1', kind: 'input', type: 'text', name: 'memo', label: 'ご要望', required: false }] }]
    const baseForm = {
      id: 'form-1', name: '来店アンケート', description: '', isActive: true, submitCount: 1, onSubmitTagId: null,
      layout, ogTitle: null, ogDescription: null, ogImageUrl: null, contentRevision: 3, publishedVersionId: 'v1', publishedContentRevision: 2,
    }
    mocks.formsGet
      .mockResolvedValueOnce({ success: true, data: structuredClone(baseForm) })
      .mockResolvedValue({ success: true, data: { ...structuredClone(baseForm), name: '相手の保存後フォーム', contentRevision: 4 } })
    mocks.formsUpdate.mockRejectedValueOnce(new ApiError(409, 'conflict', 'VERSION_CONFLICT', { updatedAt: '2026-10-07T05:02:00Z' }))

    nav.pathname = '/form-submissions/edit'
    nav.query = 'id=form-1'
    render(React.createElement(FormEditV8))
    await screen.findByText('ページ1 のブロック')

    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    const band = await waitFor(() => conflictBand())
    const readsBeforeCompare = mocks.formsGet.mock.calls.length
    fireEvent.click(within(band).getByRole('button', { name: /違いを比べる/ }))
    await waitFor(() => expect(mocks.formsGet.mock.calls.length).toBeGreaterThan(readsBeforeCompare))
    expect(await screen.findByRole('dialog')).toBeTruthy()

    const readsBeforeReload = mocks.formsGet.mock.calls.length
    fireEvent.click(within(band).getByRole('button', { name: /最新を読み込んで続ける/ }))
    await waitFor(() => expect(mocks.formsGet.mock.calls.length).toBeGreaterThan(readsBeforeReload))
  })

  it('2. リマインダ新規作成(v8/reminders/new/new.tsx): 下書き作成後の409競合で帯・比較窓・最新再読込が動く', async () => {
    const baseDraft = {
      reminderId: 'rem-new-1',
      versionId: 'v1',
      updatedAt: '2026-10-07T05:00:00Z',
      settings: {
        name: '初回リマインダ', description: null, lineAccountId: 'account-a', folderId: null,
        triggerType: 'booking', deliveryMode: 'time', triggerFieldId: null, triggerEventId: null,
        repeatYearly: false, leapYearPolicy: 'feb28', triggerOffsetMinutes: null, sendAtTime: null,
        targetTagId: null, targetCondition: null,
        stopConditions: { bookingCancelled: true, supportMarkCompleted: true, daysAfterTarget: 7, friendBlocked: true },
        steps: [],
      },
    }
    mocks.remindersCreateDraft.mockResolvedValueOnce({ success: true, data: structuredClone(baseDraft) })
    mocks.remindersSaveDraft.mockRejectedValueOnce(new ApiError(409, 'conflict', 'VERSION_CONFLICT', { updatedAt: '2026-10-07T05:05:00Z' }))
    mocks.remindersGetDraft.mockResolvedValue({
      success: true,
      data: { ...structuredClone(baseDraft), versionId: 'v2', settings: { ...baseDraft.settings, name: '相手が変えたリマインダ' } },
    })

    nav.pathname = '/reminders/new'
    render(React.createElement(NewReminderV8))
    const nameInput = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('input[type="text"], input:not([type])')
      if (!el) throw new Error('name input not found')
      return el
    })
    fireEvent.change(nameInput, { target: { value: '初回リマインダ' } })
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    await waitFor(() => expect(mocks.remindersCreateDraft).toHaveBeenCalledTimes(1))

    fireEvent.change(nameInput, { target: { value: '初回リマインダ改' } })
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    const band = await waitFor(() => conflictBand())
    fireEvent.click(within(band).getByRole('button', { name: /違いを比べる/ }))
    await waitFor(() => expect(mocks.remindersGetDraft).toHaveBeenCalled())
    expect(await screen.findByRole('dialog')).toBeTruthy()

    const beforeReload = mocks.remindersGetDraft.mock.calls.length
    fireEvent.click(within(band).getByRole('button', { name: /最新を読み込んで続ける/ }))
    await waitFor(() => expect(mocks.remindersGetDraft.mock.calls.length).toBeGreaterThan(beforeReload))
  })

  it('3. リマインダ編集(v8/reminders/edit.tsx): 409競合で帯・比較窓・最新再読込が動く', async () => {
    const draftData = {
      reminderId: 'rem-1',
      versionId: 'v1',
      updatedAt: '2026-10-07T05:00:00Z',
      settings: {
        name: '予約前日のご案内', description: null, lineAccountId: 'account-a', folderId: null,
        triggerType: 'booking', deliveryMode: 'time', triggerFieldId: null, triggerEventId: null,
        repeatYearly: false, leapYearPolicy: 'feb28', triggerOffsetMinutes: null, sendAtTime: '18:00',
        targetTagId: null, targetCondition: null,
        stopConditions: { bookingCancelled: true, supportMarkCompleted: true, daysAfterTarget: 7, friendBlocked: true },
        steps: [{ stableStepId: 'st-1', offsetMinutes: -1440, offsetDays: -1, sendAtTime: '18:00', messageType: 'text', messageContent: '明日のご案内' }],
      },
    }
    mocks.remindersGetDraft
      .mockResolvedValueOnce({ success: true, data: structuredClone(draftData) })
      .mockResolvedValue({ success: true, data: { ...structuredClone(draftData), versionId: 'v2', settings: { ...draftData.settings, name: '相手の保存後リマインダ' } } })
    mocks.remindersSaveDraft.mockRejectedValueOnce(new ApiError(409, 'conflict', 'VERSION_CONFLICT'))
    mocks.remindersValidateDraft.mockResolvedValue({ success: true, data: { valid: true, checks: [], audience: { matched: 1, excluded: 0 } } })

    nav.pathname = '/reminders/edit'
    nav.query = 'id=rem-1&stage=basics'
    render(React.createElement(ReminderEditV8, { reminderId: 'rem-1', stage: 'basics' }))
    await screen.findByDisplayValue('予約前日のご案内')

    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    const band = await waitFor(() => conflictBand())
    const beforeCompare = mocks.remindersGetDraft.mock.calls.length
    fireEvent.click(within(band).getByRole('button', { name: /違いを比べる/ }))
    await waitFor(() => expect(mocks.remindersGetDraft.mock.calls.length).toBeGreaterThan(beforeCompare))
    expect(await screen.findByRole('dialog')).toBeTruthy()

    const beforeReload = mocks.remindersGetDraft.mock.calls.length
    fireEvent.click(within(band).getByRole('button', { name: /最新を読み込んで続ける/ }))
    await waitFor(() => expect(mocks.remindersGetDraft.mock.calls.length).toBeGreaterThan(beforeReload))
  })

  it('4・5. タグ編集(v8/tag-edit/edit.tsx + edit-form.tsx): 409競合で帯・比較窓・最新再読込が動く', async () => {
    const defBase = {
      tag: { id: 'tag-1', name: 'VIP', color: '#2F6FDE', groupId: null, status: 'active', version: 1, friendCount: 2, lineAccountId: 'account-a' },
      actions: [],
      definition: { version: 1, actions: [] },
    }
    mocks.tagsDefinition
      .mockResolvedValueOnce({ success: true, data: structuredClone(defBase) })
      .mockResolvedValue({ success: true, data: { ...structuredClone(defBase), tag: { ...defBase.tag, name: 'VIP相手更新', version: 2 } } })
    mocks.tagsDependencies.mockResolvedValue({ success: true, data: { tag: defBase.tag, friendCount: 2, references: [], linkedActions: [], pendingRunCount: 0, blockingReferenceCount: 0, canArchive: true, revision: 'r1' } })
    mocks.tagGroupsList.mockResolvedValue({ success: true, data: [] })
    mocks.tagsUpdateDefinition.mockRejectedValueOnce(new ApiError(409, 'conflict', 'VERSION_CONFLICT'))

    nav.pathname = '/tags/edit'
    nav.query = 'id=tag-1'
    render(React.createElement(TagEditV8))
    await screen.findByDisplayValue('VIP')

    fireEvent.click(screen.getByRole('button', { name: 'タグを保存する' }))
    const band = await waitFor(() => conflictBand())
    const beforeCompare = mocks.tagsDefinition.mock.calls.length
    fireEvent.click(within(band).getByRole('button', { name: /違いを比べる/ }))
    await waitFor(() => expect(mocks.tagsDefinition.mock.calls.length).toBeGreaterThan(beforeCompare))
    expect(await screen.findByRole('dialog')).toBeTruthy()

    const beforeReload = mocks.tagsDefinition.mock.calls.length
    fireEvent.click(within(band).getByRole('button', { name: /最新を読み込んで続ける/ }))
    await waitFor(() => expect(mocks.tagsDefinition.mock.calls.length).toBeGreaterThan(beforeReload))
  })

  it('6. テンプレート編集(v8/template-edit/message.tsx): 409競合で帯・比較窓・最新再読込が動く', async () => {
    const tplBase = {
      id: 'tpl-1', name: '予約前日のご案内', category: 'general', folderId: null, messageType: 'text',
      messageContent: '明日のご予約です。', accountId: 'account-a', publishedVersion: 1, draftRevision: 2,
      updatedAt: '2026-10-06T05:02:00Z',
      usedBy: { autoReplies: [], automations: [], scenarioSteps: [], reminderSteps: [], richMenuAreas: [], trackedLinks: [] },
    }
    mocks.templatesGet
      .mockResolvedValueOnce({ success: true, data: structuredClone(tplBase) })
      .mockResolvedValue({ success: true, data: { ...structuredClone(tplBase), name: '相手が変えたテンプレ', draftRevision: 3 } })
    mocks.templatesUpdate.mockRejectedValueOnce(new ApiError(409, 'conflict', 'VERSION_CONFLICT'))

    nav.pathname = '/templates/edit'
    nav.query = 'id=tpl-1'
    render(React.createElement(TemplateMessageEditor, { id: 'tpl-1', visual: false }))
    await screen.findByDisplayValue('予約前日のご案内')

    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    const band = await waitFor(() => conflictBand())
    fireEvent.click(within(band).getByRole('button', { name: /違いを比べる/ }))
    expect(await screen.findByRole('dialog')).toBeTruthy()

    const beforeReload = mocks.templatesGet.mock.calls.length
    fireEvent.click(within(band).getByRole('button', { name: /最新を読み込んで続ける/ }))
    await waitFor(() => expect(mocks.templatesGet.mock.calls.length).toBeGreaterThan(beforeReload))
  })

  it('7. 自動応答編集(v8/auto-replies/edit/wizard.tsx): 409競合で帯・比較窓・最新再読込が動く', async () => {
    const arDraft = {
      autoReplyId: 'ar-1', versionId: 'v1', versionNumber: 1, status: 'draft',
      lastTestStatus: null, lastTestedAt: null, publishedAt: null, matchedLast28Days: null,
      settings: {
        keyword: '予約', matchType: 'contains', responseType: 'text', responseContent: '承りました', templateId: null,
        lineAccountId: 'account-a', activeFrom: null, activeUntil: null, cooldownMinutes: null, skipWhenOperatorActive: false,
        priority: 5, messageKinds: null, receiveSources: ['line'], friendConditions: null, actions: null, responseWeekdays: null,
        responseHolidayRule: null, oncePerFriend: false, keywords: null, respondToAll: false, name: '予約の受付',
        keywordMatchMode: 'any', folderId: null, internalMemo: null, replyDelaySeconds: null, unmatchedAction: null,
      },
    }
    mocks.autoRepliesGetDraft
      .mockResolvedValueOnce({ success: true, data: structuredClone(arDraft) })
      .mockResolvedValue({ success: true, data: { ...structuredClone(arDraft), versionNumber: 2, settings: { ...arDraft.settings, name: '相手が変えた自動応答' } } })
    mocks.autoRepliesGet.mockResolvedValue({ success: true, data: { isActive: false, lifecycleStatus: 'draft' } })
    mocks.autoRepliesList.mockResolvedValue({ success: true, data: [] })
    mocks.autoRepliesConflicts.mockResolvedValue({ success: true, data: { conflicts: [] } })
    mocks.autoRepliesValidateDraft.mockResolvedValue({ success: true, data: { errors: [], warnings: [], conflicts: [] } })
    mocks.autoRepliesSaveDraft.mockRejectedValueOnce(new ApiError(409, 'conflict', 'VERSION_CONFLICT'))

    nav.pathname = '/auto-replies/edit'
    nav.query = 'id=ar-1&step=priority'
    render(React.createElement(AutoReplyWizardV8))
    await screen.findAllByText(/予約の受付/)

    fireEvent.click(screen.getByRole('button', { name: '下書きとして保存' }))
    const band = await waitFor(() => conflictBand())
    const beforeCompare = mocks.autoRepliesGetDraft.mock.calls.length
    fireEvent.click(within(band).getByRole('button', { name: /違いを比べる/ }))
    await waitFor(() => expect(mocks.autoRepliesGetDraft.mock.calls.length).toBeGreaterThan(beforeCompare))
    expect(await screen.findByRole('dialog')).toBeTruthy()

    const beforeReload = mocks.autoRepliesGetDraft.mock.calls.length
    fireEvent.click(within(band).getByRole('button', { name: /最新を読み込んで続ける/ }))
    await waitFor(() => expect(mocks.autoRepliesGetDraft.mock.calls.length).toBeGreaterThan(beforeReload))
  })

  it('8. 友だち追加URLの決まりの編集(v8/friend-add/editor.tsx): 409競合で帯・比較窓・最新再読込が動く', async () => {
    const ruleBase = {
      id: 'fa-1', name: '初回あいさつ', friendKind: 'first_time', version: 1, status: 'draft', isActive: false,
      priority: 1, isFallback: false, folderId: null,
      definition: {
        messages: [{ type: 'text', text: 'ようこそ' }],
        actions: [],
        routeIds: [],
        conditions: null,
        internalMemo: '',
      },
      updatedAt: '2026-10-07T05:00:00Z',
    }
    const emptyOpts = { routes: [], scenarios: [], tags: [], folders: [] }
    mocks.friendAddGet
      .mockResolvedValueOnce({ success: true, data: { rule: structuredClone(ruleBase), options: emptyOpts } })
      .mockResolvedValue({ success: true, data: { rule: { ...structuredClone(ruleBase), name: '相手が変えたあいさつ', version: 2 }, options: emptyOpts } })
    mocks.friendAddList.mockResolvedValue({ success: true, data: { items: [], options: emptyOpts } })
    mocks.friendAddConflicts.mockResolvedValue({ success: true, data: { rules: [], conflicts: [] } })
    mocks.friendAddSaveDraft.mockRejectedValueOnce(new ApiError(409, 'conflict', 'VERSION_CONFLICT'))

    nav.pathname = '/inflow-links/common/rules'
    nav.query = 'step=basic'
    render(React.createElement(FriendAddEditorV8, { ruleId: 'fa-1' }))
    await screen.findByDisplayValue('初回あいさつ')

    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    const band = await waitFor(() => conflictBand())
    const beforeCompare = mocks.friendAddGet.mock.calls.length
    fireEvent.click(within(band).getByRole('button', { name: /違いを比べる/ }))
    await waitFor(() => expect(mocks.friendAddGet.mock.calls.length).toBeGreaterThan(beforeCompare))
    expect(await screen.findByRole('dialog')).toBeTruthy()

    const beforeReload = mocks.friendAddGet.mock.calls.length
    fireEvent.click(within(band).getByRole('button', { name: /最新を読み込んで続ける/ }))
    await waitFor(() => expect(mocks.friendAddGet.mock.calls.length).toBeGreaterThan(beforeReload))
  })

  it('9. リッチメニュー作成・編集(v8/rich-menus/new/create.tsx): 409競合で帯・比較窓・最新再読込が動く', async () => {
    const groupBase = {
      id: 'rm-1', accountId: 'account-a', name: '通常メニュー', chatBarText: 'メニュー', size: 'large',
      folderId: null, defaultPageIndex: 0, isDefaultForAll: true, targetingEnabled: false,
      targetingCondition: null, targetingPriority: 0, defaultOpen: true, version: 1,
      status: 'draft', publishingGeneration: 0, updatedAt: '2026-10-07T05:00:00Z',
      pages: [{ id: 'p-1', name: 'タブ1', orderIndex: 0, imageUrl: null, areas: [] }],
    }
    mocks.richMenuGet
      .mockResolvedValueOnce({ success: true, data: structuredClone(groupBase) })
      .mockResolvedValue({ success: true, data: { ...structuredClone(groupBase), name: '相手が変えたメニュー', version: 2 } })
    mocks.richMenuList.mockResolvedValue({ success: true, data: [] })
    mocks.richMenuUpdate.mockRejectedValueOnce(new ApiError(409, 'conflict', 'RICH_MENU_VERSION_CONFLICT'))

    nav.pathname = '/rich-menus/new'
    render(React.createElement(RichMenuCreateV8, { editGroupId: 'rm-1' }))
    await screen.findByDisplayValue('通常メニュー')

    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    const band = await waitFor(() => conflictBand())
    fireEvent.click(within(band).getByRole('button', { name: /違いを比べる/ }))
    expect(await screen.findByRole('dialog')).toBeTruthy()

    fireEvent.click(within(band).getByRole('button', { name: /最新を読み込んで続ける/ }))
    await waitFor(() => {
      expect(screen.getByDisplayValue('相手が変えたメニュー')).toBeTruthy()
      expect(document.querySelector('[data-save-conflict]')).toBeNull()
    })
  })

  it('10. シナリオ編集(v8/scenario-detail/detail.tsx): 409競合で帯・比較窓・最新再読込が動く', async () => {
    const scBase = {
      id: 'sc-1', name: '新規登録7日間フォロー', description: '', triggerType: 'friend_add',
      isActive: true, contentRevision: 1, allowConcurrent: true, folderId: null,
      deliveryMode: 'absolute_time', onCompleteMode: 'pause', lineAccountId: 'account-a',
      audienceCondition: null, createdAt: '2026-08-16T00:00:00.000Z', updatedAt: '2026-10-01T05:02:00.000Z',
      steps: [{ id: 'step-1', stepOrder: 1, delayMinutes: 0, offsetDays: 0, offsetMinutes: null, deliveryTime: '10:00', templateId: null, onReachTagId: null, afterSend: 'continue', messageType: 'text', messageContent: 'ご登録ありがとうございます。', targetCondition: null, question: null, isDraft: false }],
    }
    mocks.scenarioRefGet
      .mockResolvedValueOnce({ success: true, data: structuredClone(scBase) })
      .mockResolvedValue({ success: true, data: { ...structuredClone(scBase), name: '相手が変えたシナリオ', contentRevision: 2 } })
    mocks.scenarioGet.mockResolvedValue({ success: true, data: { ...structuredClone(scBase), name: '相手が変えたシナリオ', contentRevision: 2 } })
    mocks.scenarioUpdate.mockRejectedValueOnce(new ApiError(409, 'conflict', 'VERSION_CONFLICT'))

    nav.pathname = '/scenarios/detail'
    render(React.createElement(ScenarioDetailV8, { scenarioId: 'sc-1' }))
    await screen.findByText('新規登録7日間フォロー')

    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    const band = await waitFor(() => conflictBand())
    fireEvent.click(within(band).getByRole('button', { name: /違いを比べる/ }))
    expect(await screen.findByRole('dialog')).toBeTruthy()

    const beforeReload = mocks.scenarioRefGet.mock.calls.length + mocks.scenarioGet.mock.calls.length
    fireEvent.click(within(band).getByRole('button', { name: /最新を読み込んで続ける/ }))
    await waitFor(() => expect(mocks.scenarioRefGet.mock.calls.length + mocks.scenarioGet.mock.calls.length).toBeGreaterThan(beforeReload))
  })

  it('11. 共通情報編集(v8/common-vars-edit/edit.tsx): 409競合で帯・比較窓・最新再読込が動く', async () => {
    const varBase = {
      id: 'var-1', lineAccountId: 'account-a', name: '営業時間', varKey: 'hours', type: 'text',
      value: '10時〜19時', memo: '', status: 'active', validFrom: null, validUntil: null,
      expiryBehavior: 'stop', fallbackValue: null, version: 1, usages: [], history: [],
      usageCount: 0, usagePage: { total: 0, shown: 0 },
    }
    mocks.commonVarDetail
      .mockResolvedValueOnce({ success: true, data: structuredClone(varBase) })
      .mockResolvedValue({ success: true, data: { ...structuredClone(varBase), value: '9時〜20時', version: 2 } })
    mocks.commonVarUpdate.mockRejectedValueOnce(new ApiError(409, 'conflict', 'VERSION_CONFLICT'))

    nav.pathname = '/contents/vars/edit'
    nav.query = 'id=var-1'
    render(React.createElement(EditCommonVarV8))
    await screen.findByRole('heading', { name: '営業時間' })

    const valueInput = screen.getAllByDisplayValue('10時〜19時')[0]!
    fireEvent.change(valueInput, { target: { value: '11時〜18時' } })
    const reasonInput = document.getElementById('cv-change-reason') as HTMLInputElement | HTMLTextAreaElement
    fireEvent.change(reasonInput, { target: { value: '営業時間変更のため' } })
    fireEvent.click(screen.getByRole('button', { name: /保存する|変更を保存/ }))
    const band = await waitFor(() => conflictBand())
    fireEvent.click(within(band).getByRole('button', { name: /違いを比べる/ }))
    expect(await screen.findByRole('dialog')).toBeTruthy()

    fireEvent.click(within(band).getByRole('button', { name: /最新を読み込んで続ける/ }))
    await waitFor(() => {
      expect(screen.getAllByDisplayValue('9時〜20時').length).toBeGreaterThan(0)
      expect(document.querySelector('[data-save-conflict]')).toBeNull()
    })
  })

  it('12. 成果地点作成(v8/conversions/create.tsx): 409競合で帯・比較リンク・最新再読込が動く', async () => {
    mocks.conversionsPoints
      .mockResolvedValueOnce({ success: true, data: [] })
      .mockResolvedValue({ success: true, data: [{ id: 'cp-1', name: '商品を買った', eventType: 'ec_order_confirmed', value: null, lineAccountId: 'account-a', version: 1, createdAt: '' }] })
    mocks.conversionsPreview.mockResolvedValue({
      success: true,
      data: { range: { from: '2026-09-01', to: '2026-09-30', timeZone: 'Asia/Tokyo' }, matchedCount: 1, estimatedCount: 1, estimatedValue: 1000, duplicateExcludedCount: 0, cancellationCount: 0, excludedReasons: [], missingValueCount: 0, dailyAverage: 1, deduplicationWindowDays: null },
    })
    mocks.conversionsCreate.mockRejectedValueOnce(new ApiError(409, '同じ名前の成果地点があります'))

    nav.pathname = '/conversions/new'
    render(React.createElement(ConversionCreateV8))
    const nameInputs = await screen.findAllByPlaceholderText(/商品を買った|例/)
    fireEvent.change(nameInputs[0]!, { target: { value: '商品を買った' } })
    fireEvent.click(screen.getByRole('button', { name: /保存して数えはじめる/ }))
    const band = await waitFor(() => conflictBand())
    const compareLink = await within(band).findByRole('link', { name: /違いを比べる/ })
    expect(compareLink.getAttribute('href')).toContain('highlight=cp-1')

    const beforeReload = mocks.conversionsPoints.mock.calls.length
    fireEvent.click(within(band).getByRole('button', { name: /最新を読み込んで続ける/ }))
    await waitFor(() => expect(mocks.conversionsPoints.mock.calls.length).toBeGreaterThan(beforeReload))
  })
})
