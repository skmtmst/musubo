// @vitest-environment happy-dom
import React from 'react'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FriendField, SavedSearch, Tag } from '@line-crm/shared'
import type { SupportMarkListItem } from '@/lib/api'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const state = vi.hoisted(() => ({
  pathname: '/chats',
  searchParams: '',
  role: 'owner',
  accountId: 'account-a',
  friendFieldsList: vi.fn(),
  friendFieldsStats: vi.fn(),
  foldersList: vi.fn(),
  marksList: vi.fn(),
  listStatsGet: vi.fn(),
  savedSearchesList: vi.fn(),
  tagsList: vi.fn(),
  tagGroupsList: vi.fn(),
  scenariosList: vi.fn(),
  commonVarsList: vi.fn(),
  commonVarsExports: vi.fn(),
  remindersRuns: vi.fn(),
  remindersGet: vi.fn(),
  remindersRegistrants: vi.fn(),
  friendGet: vi.fn(),
  affiliateReport: vi.fn(),
  affiliateLinks: vi.fn(),
  affiliateJourneys: vi.fn(),
  affiliateSettlement: vi.fn(),
  conversionApprovalsList: vi.fn(),
}))

const stableRouter = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
}))

const stableAccount = vi.hoisted(() => ({
  selectedAccountId: 'account-a',
  selectedAccount: { id: 'account-a', name: '本店' },
  accounts: [{ id: 'account-a', name: '本店' }],
  loading: false,
}))

const stableAccountsList = vi.hoisted(() => [
  { id: 'account-a', name: '本店' },
])

vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, ...rest }: { children: React.ReactNode; href: string; prefetch?: boolean } & Record<string, unknown>) =>
    React.createElement('a', { href, ...rest }, children),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => stableRouter,
  usePathname: () => state.pathname,
  useSearchParams: () => new URLSearchParams(state.searchParams),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    ...stableAccount,
    selectedAccountId: state.accountId,
    selectedAccount: { id: state.accountId, name: '本店' },
    accounts: stableAccountsList,
  }),
}))

vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
  usePageChrome: () => ({ title: null }),
}))

vi.mock('@/lib/staff-role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/staff-role')>()
  return { ...actual, useStaffRole: () => state.role }
})

vi.mock('@/lib/line-accounts-cache', () => ({
  loadLineAccounts: async () => ({ success: true, data: stableAccountsList }),
}))

vi.mock('@/lib/use-narrow-viewport', () => ({
  useNarrowViewport: () => false,
}))

vi.mock('@/lib/use-insert-token-names', () => ({
  useInsertTokenNames: () => ({ vars: {}, varsComplete: true, unavailableVars: new Set() }),
}))

vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: () => ({ status: 'ready', data: { style: 'standard', styleSelected: false } }),
}))

vi.mock('@/components/layout/sidebar-version', () => ({
  default: () => null,
}))

vi.mock('@/lib/use-brand', () => ({
  useBrand: () => ({ name: 'テスト店舗', logoUrl: null }),
}))

vi.mock('@/components/hq/account-menu', () => ({
  SidebarAccountMenu: () => React.createElement('div', { 'data-testid': 'account-menu' }),
}))

vi.mock('@/v8/booking/prepay-badge', () => ({
  default: () => null,
}))

vi.mock('@/lib/menu', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/menu')>()
  return {
    ...actual,
    orderedMenuSections: (...args: Parameters<typeof actual.orderedMenuSections>) => {
      const sections = actual.orderedMenuSections(...args)
      return sections.map((section, idx) =>
        idx === 0
          ? {
              ...section,
              items: [
                ...section.items,
                {
                  id: 'fallback-nav-icon-item',
                  label: '線画メニュー',
                  href: '/fallback-nav-icon-item',
                  icon: 'M4 6h16M4 12h16M4 18h16',
                  required: true,
                },
              ],
            }
          : section,
      )
    },
  }
})

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  const ok = <T,>(data: T) => Promise.resolve({ success: true as const, data })
  return {
    ...actual,
    fetchApi: vi.fn(async () => ({ success: true, data: {} })),
    api: {
      ...actual.api,
      staff: {
        ...actual.api.staff,
        me: vi.fn(async () => ({ success: true as const, data: { role: state.role, permissionViewKeys: ['/chats', '/friends'] } })),
      },
      friends: {
        ...actual.api.friends,
        get: state.friendGet,
        mileage: vi.fn(() => ok({ summary: { programName: 'm', available: 0, pending: 0 }, history: [] })),
        richMenu: vi.fn(() => ok({ id: null, name: null, isDefault: true })),
        upcoming: vi.fn(() => ok({ nextBooking: null, nextAutoDelivery: null })),
        addTag: vi.fn(async () => ({ success: true as const, data: {} })),
        removeTag: vi.fn(async () => ({ success: true as const, data: {} })),
        updateMetadata: vi.fn(async () => ({ success: true as const, data: {} })),
      },
      friendFields: {
        ...actual.api.friendFields,
        list: state.friendFieldsList,
        stats: state.friendFieldsStats,
        forFriend: vi.fn(() => ok({ items: [] })),
      },
      folders: {
        ...actual.api.folders,
        list: state.foldersList,
      },
      tags: {
        ...actual.api.tags,
        list: state.tagsList,
      },
      tagGroups: {
        ...actual.api.tagGroups,
        list: state.tagGroupsList,
      },
      supportMarks: {
        ...actual.api.supportMarks,
        list: state.marksList,
      },
      listStats: {
        ...actual.api.listStats,
        get: state.listStatsGet,
      },
      savedSearches: {
        ...actual.api.savedSearches,
        list: state.savedSearchesList,
      },
      scenarios: {
        ...actual.api.scenarios,
        list: state.scenariosList,
      },
      ecCommerce: {
        ...actual.api.ecCommerce,
        orders: vi.fn(() => ok({ orders: [] })),
      },
      chats: {
        ...actual.api.chats,
        get: vi.fn(() => ok({})),
        update: vi.fn(() => ok({})),
      },
      reminders: {
        ...actual.api.reminders,
        runs: state.remindersRuns,
        get: state.remindersGet,
        registrants: {
          ...actual.api.reminders.registrants,
          list: state.remindersRegistrants,
        },
      },
      commonVars: {
        ...actual.api.commonVars,
        list: state.commonVarsList,
        listExports: state.commonVarsExports,
      },
      affiliates: {
        ...actual.api.affiliates,
        report: state.affiliateReport,
        links: state.affiliateLinks,
        journeys: state.affiliateJourneys,
        accountSettlementPreview: state.affiliateSettlement,
      },
      conversionApprovals: {
        ...actual.api.conversionApprovals,
        list: state.conversionApprovalsList,
      },
      featureSettings: {
        ...actual.api.featureSettings,
        visibility: vi.fn(async () => ({
          success: true as const,
          data: { features: { friend_fields: true, support_marks: true, saved_searches: true } },
        })),
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import { flushListUrlState } from '@/components/shared/list-url-state'
import FolderPickerShell from './folder-picker-shell'
import TemplatePickerView from '@/v8/inbox-chat/template-picker-view'
import FriendInfoSidebar from '@/components/chats/friend-info-sidebar'
import TagsTab from '@/v8/tags/tags-tab'
import FieldsTab from '@/v8/tags/fields-tab'
import MarksTab from '@/v8/tags/marks-tab'
import SearchesTab from '@/v8/tags/searches-tab'
import ReminderDetailV8 from '@/v8/reminders/detail'
import CommonVarsListV8 from '@/v8/common-vars/list'
import AffiliateDrawer from '@/v8/affiliates/drawer'
import Sidebar from '@/components/layout/sidebar'

const read = (path: string) => readFileSync(`src/${path}`, 'utf8')

const sampleTag: Tag = {
  id: 't-dup',
  name: 'VIP',
  color: '#2F6FDE',
  groupId: null,
  friendCount: 3,
  createdAt: '2026-01-13T00:00:00.000Z',
  lineAccountId: 'account-a',
  status: 'active',
  cleanupReasons: ['duplicate_name'],
} as Tag

const sampleField: FriendField = {
  id: 'ff-1',
  lineAccountId: 'account-a',
  fieldKey: 'member_rank',
  name: '会員ランク',
  fieldType: 'text',
  folderId: null,
  displayOrder: 0,
  usageCount: 2,
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
} as FriendField

const sampleMark: SupportMarkListItem = {
  id: 'mk-1',
  name: '要対応',
  color: '#EF4B55',
  isDefault: false,
  autoOnInbound: false,
  displayOrder: 0,
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
  version: 1,
  isInherited: false,
  automationRules: [],
  friendCount: 4,
  usedIn: { broadcasts: 1, scenarios: 0, autoReplies: 0, savedSearches: 0, automations: 0 },
} as SupportMarkListItem

const sampleSearch: SavedSearch = {
  id: 'ss-1',
  name: 'VIP候補',
  scope: 'friends',
  conditions: { all: [], any: [] },
  createdBy: 'staff-1',
  lineAccountId: 'account-a',
  isShared: false,
  displayOrder: 0,
  createdAt: '2026-09-01T00:00:00.000Z',
  matchCount: 5,
  usedIn: [],
  canDelete: true,
} as SavedSearch

beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  window.history.replaceState(null, '', '/tags')
  flushListUrlState()
  state.pathname = '/chats'
  state.searchParams = ''
  state.role = 'owner'
  state.accountId = 'account-a'

  state.friendGet.mockResolvedValue({
    success: true,
    data: {
      id: 'friend-1',
      originalId: 'friend-1',
      displayName: '山田 花子',
      pictureUrl: null,
      isFollowing: true,
      metadata: {},
      realName: '山田 花子',
      systemDisplayName: null,
      refCode: null,
      firstTrackedLinkName: null,
      createdAt: '2025-08-13T15:00:00.000Z',
      formSubmissions: [],
      formSubmissionTotal: 0,
      tags: [{ id: 'tag-a', name: 'VIP', color: '#2F6FDE' }],
    },
  })
  state.tagsList.mockResolvedValue({ success: true, data: [sampleTag] })
  state.tagGroupsList.mockResolvedValue({ success: true, data: [] })
  state.listStatsGet.mockResolvedValue({
    success: true,
    data: {
      tags: { taggedFriends: 3, assignedThisMonth: 1 },
      marks: { unanswered: 2, inProgress: 1, resolved: 0, changedLast7: 3 },
    },
  })
  state.friendFieldsList.mockResolvedValue({ success: true, data: [sampleField] })
  state.friendFieldsStats.mockResolvedValue({
    success: true,
    data: { total: 1, inUse: 1, unused: 0, filledFriends: 2 },
  })
  state.foldersList.mockResolvedValue({ success: true, data: [], unfiledCount: 1 })
  state.marksList.mockResolvedValue({ success: true, data: [sampleMark] })
  state.savedSearchesList.mockResolvedValue({
    success: true,
    items: [sampleSearch],
    summary: { total: 1, usedInBroadcasts: 0, zeroMatches: 0, callsThisMonth: 3 },
  })
  state.scenariosList.mockResolvedValue({ success: true, data: [] })
  state.remindersRuns.mockResolvedValue({
    success: true,
    data: {
      reminder: {
        id: 'reminder-1',
        lineAccountId: 'account-a',
        name: '予約前日のご案内',
        isActive: true,
        lifecycleStatus: 'published',
        stopConditions: null,
        hasPublishedVersion: true,
      },
      summary: {
        sent: 3,
        scheduled: 1,
        stopped: 0,
        errors: 0,
        targetCount: 10,
        nextScheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
        sentThisMonth: 5,
        scheduledNext7Days: 2,
      },
      steps: [
        { id: 'st1', stepNumber: 1, offsetMinutes: -1440, messageType: 'text', messageContent: '明日のご案内です。', sent: 3, openRate: null, errors: 0 },
      ],
      items: [
        {
          id: 'r1',
          friendId: 'f1',
          friendName: '山田 花子',
          stepNumber: 1,
          domainStatus: 'succeeded',
          scheduledAt: new Date(Date.now() - 3_600_000).toISOString(),
          startedAt: new Date(Date.now() - 3_500_000).toISOString(),
          completedAt: new Date(Date.now() - 3_400_000).toISOString(),
          nextRetryAt: null,
          attemptCount: 1,
          lineRequestId: null,
          lastErrorMessage: null,
          canRetry: false,
        },
      ],
      pagination: { total: 1, limit: 100, offset: 0 },
    },
  })
  state.remindersGet.mockResolvedValue({
    success: true,
    data: {
      id: 'reminder-1',
      name: '予約前日のご案内',
      isActive: true,
      triggerType: 'booking',
      deliveryMode: 'time',
      createdAt: '2026-09-01T00:00:00Z',
      updatedAt: '2026-09-28T01:00:00Z',
      steps: [{ id: 'st1', reminderId: 'reminder-1', offsetMinutes: 0, offsetDays: -1, sendAtTime: '18:00', messageType: 'text', messageContent: '', createdAt: '' }],
    },
  })
  state.remindersRegistrants.mockResolvedValue({ success: true, data: [] })
  state.commonVarsList.mockResolvedValue({
    success: true,
    data: [
      {
        id: 'v-company',
        lineAccountId: 'account-a',
        folderId: null,
        name: '会社名',
        varKey: 'company_name',
        type: 'text',
        value: '株式会社NEN',
        usageCount: 3,
        createdAt: '2026-08-01T00:00:00.000Z',
        updatedAt: '2026-08-01T00:00:00.000Z',
        nextSchedule: null,
        pendingScheduleCount: 0,
        validFrom: null,
        validUntil: null,
      },
    ],
  })
  state.commonVarsExports.mockResolvedValue({ success: true, data: [] })
  state.affiliateReport.mockResolvedValue({ success: true, data: null })
  state.affiliateLinks.mockResolvedValue({ success: true, data: [] })
  state.affiliateJourneys.mockResolvedValue({ success: true, data: [], nextCursor: null })
  state.affiliateSettlement.mockResolvedValue({ success: true, data: { affiliates: [] } })
  state.conversionApprovalsList.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('共通部品の実画面配線と禁止スタイル契約', () => {
  it('禁止旧部品・独自スタイル上書きを残さない', () => {
    expect(read('components/auto-replies/inline-action-rows-v8.tsx')).not.toContain('<GripVertical')
    const editForm = read('v8/tag-edit/edit-form.tsx')
    expect(editForm).not.toContain('<SettingCheckbox')
    expect(editForm).not.toContain('h-7 w-12')
    expect(read('v8/tags/list.module.css')).not.toContain('button.menuButton')
    expect(read('v8/tags/fields-tab.tsx')).not.toContain('styles.stateCard')
    expect(read('v8/common-vars/list.tsx')).not.toContain('className={styles.bulkRow}')
    const drawerSrc = read('v8/affiliates/drawer.tsx')
    expect(drawerSrc).not.toContain('className={styles.drawer}')
    const drawerTag = drawerSrc.match(/<Drawer\b[^>]*>/)?.[0] ?? ''
    expect(drawerTag).not.toContain('designWidth=')
    for (const tab of ['fields-tab', 'marks-tab', 'searches-tab']) {
      const source = read(`v8/tags/${tab}.tsx`)
      expect(source).not.toContain('styles.menuButton')
      expect(source).not.toContain('styles.miniBadge')
    }
  })

  it('テンプレート選択画面とフォルダ選択シェルは共通FolderPanelの未分類アイコンを描画する', () => {
    render(
      React.createElement(TemplatePickerView, {
        accountId: 'account-a',
        onClose: vi.fn(),
        channel: 'line',
        canPick: true,
        search: '',
        onSearch: vi.fn(),
        searchInputRef: { current: null },
        side: {
          active: 'all',
          allCount: 1,
          noneCount: 1,
          folders: [],
          status: 'ready',
        },
        onPickSide: vi.fn(),
        status: 'ready',
        emptyText: 'テンプレートがありません',
        frequentNote: false,
        templates: [{ id: 'tpl-1', name: 'あいさつ', content: 'こんにちは' }],
        selectedId: null,
        previewId: null,
        onPreview: vi.fn(),
        onClosePreview: vi.fn(),
        onSelect: vi.fn(),
        canPack: false,
        packMode: false,
        onPackMode: vi.fn(),
        packItems: [],
        remaining: 0,
        loadingMore: false,
        onLoadMore: vi.fn(),
        resolvedPreviews: {},
        check: null,
        onConfirm: vi.fn(),
        confirmDisabled: true,
      }),
    )
    const templateUnfiled = screen.getByRole('button', { name: /未分類/ })
    expect(templateUnfiled.querySelector('svg.lucide-folder-open')).not.toBeNull()
    cleanup()

    render(
      React.createElement(
        FolderPickerShell,
        {
          title: 'フォルダを選ぶ',
          onClose: vi.fn(),
          rows: [
            { id: 'all', label: 'すべて', kind: 'all', count: 2 },
            { id: 'unfiled', label: '未分類', kind: 'unfiled', count: 1 },
          ],
          activeId: 'all',
          onFolder: vi.fn(),
          search: React.createElement('div'),
          footer: React.createElement('div'),
        } as Omit<React.ComponentProps<typeof FolderPickerShell>, 'children'>,
        React.createElement('div', null, '一覧'),
      ),
    )
    const shellUnfiled = screen.getByRole('button', { name: /未分類/ })
    expect(shellUnfiled.querySelector('svg.lucide-folder-open')).not.toBeNull()
    expect(screen.queryByRole('button', { name: /フォルダを追加/ })).toBeNull()
  })

  it('会話右欄のFriendInfoSidebarはタグを共通TagPillで描画する', async () => {
    render(
      React.createElement(FriendInfoSidebar, {
        friendId: 'friend-1',
        chatId: 'chat-1',
        accountId: 'account-a',
        revision: 1,
        chatStatus: { status: 'unread', notes: '' },
        operators: [{ id: 'op-1', name: 'Kenta' }],
        operatorId: 'op-1',
      }),
    )
    const pill = await screen.findByRole('group', { name: 'タグ「VIP」' })
    expect(pill).toBeTruthy()
    expect(pill.textContent).toContain('VIP')
  })

  it('タグ一覧のTagsTabはStatusBadge・RowMenu(size=row)・FolderEditorDialogを接続して描画する', async () => {
    render(
      React.createElement(TagsTab, {
        accountId: 'account-a',
        fixture: { items: [sampleTag], groups: [] },
        canEdit: true,
        narrow: false,
        csvOpen: false,
        onCsvClose: vi.fn(),
      }),
    )
    const table = await screen.findByRole('table')
    const badge = table.querySelector('[data-design-node="xRvDB"]')
    expect(badge).not.toBeNull()
    expect(badge?.textContent).toContain('名前が重なっている')

    const rowMenu = table.querySelector('button[data-row-menu][data-size="row"]')
    expect(rowMenu).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /フォルダを追加/ }))
    await waitFor(() => {
      expect(document.querySelector('[data-folder-name-color]')).not.toBeNull()
    })
  })

  it('情報欄・対応マーク・保存した検索の各タブは共通の空状態・権限の案内と行の操作を描画する', async () => {
    state.friendFieldsList.mockResolvedValueOnce({ success: true, data: [] })
    render(React.createElement(FieldsTab, { accountId: 'account-a', canEdit: true }))
    await waitFor(() => {
      expect(document.querySelector('[data-empty-list="first"]')).not.toBeNull()
      expect(screen.getByText('まだ情報欄がありません')).toBeTruthy()
      expect(screen.getAllByRole('link', { name: '情報欄を作る' }).every(link => link.getAttribute('href') === '/tags/fields/new')).toBe(true)
    })
    cleanup()

    state.friendFieldsList.mockRejectedValueOnce(new ApiError(403, 'forbidden'))
    render(React.createElement(FieldsTab, { accountId: 'account-a', canEdit: true }))
    await waitFor(() => {
      expect(document.querySelector('[data-list-state="forbidden"]')).not.toBeNull()
    })
    cleanup()

    state.friendFieldsList.mockResolvedValueOnce({ success: true, data: [sampleField] })
    render(React.createElement(FieldsTab, { accountId: 'account-a', canEdit: true }))
    const fieldsTable = await screen.findByRole('table')
    expect(fieldsTable.querySelector('button[data-row-menu][data-size="row"]')).not.toBeNull()
    cleanup()

    render(React.createElement(MarksTab, { accountId: 'account-a', canEdit: true }))
    const marksTable = await screen.findByRole('table')
    expect(marksTable.querySelector('button[data-row-menu][data-size="row"]')).not.toBeNull()
    cleanup()

    render(React.createElement(SearchesTab, { accountId: 'account-a', canEdit: true }))
    const searchesTable = await screen.findByRole('table')
    expect(searchesTable.querySelector('button[data-row-menu][data-size="row"]')).not.toBeNull()
  })

  it('通知詳細のReminderDetailV8は表見出しに共通TableHeadRowを描画する', async () => {
    state.pathname = '/reminders/detail'
    state.searchParams = 'id=reminder-1'
    render(React.createElement(ReminderDetailV8))
    await waitFor(() => {
      const head = document.querySelector('[data-shared-part="list-head"][data-presentation="embedded"]')
      expect(head).not.toBeNull()
      expect(head?.textContent).toContain('時刻')
      expect(head?.textContent).toContain('友だち')
    })
  })

  it('共通情報一覧のCommonVarsListV8は行選択時に共通BulkBarを描画する', async () => {
    state.pathname = '/common-vars'
    render(React.createElement(CommonVarsListV8))
    await screen.findByText('会社名')
    const table = screen.getByRole('table')
    const checkboxes = within(table).getAllByRole('checkbox')
    fireEvent.click(checkboxes[checkboxes.length - 1]!)
    const bulkRegion = await screen.findByRole('region', { name: '選択中のまとめ操作' })
    expect(bulkRegion.textContent).toContain('1件を選択中')
  })

  it('紹介者詳細のAffiliateDrawerは共通Drawerをwidth=editorで描画する', async () => {
    state.pathname = '/affiliates'
    render(
      React.createElement(AffiliateDrawer, {
        affiliate: {
          id: 'aff-1',
          name: '紹介者A',
          email: 'aff@example.com',
          commissionRate: 10,
          rewardMode: 'rate',
          isActive: true,
          totalFriends: 5,
          totalConversions: 2,
          totalRevenue: 10000,
          totalReward: 1000,
          confirmedFixedReward: 0,
          createdAt: '2026-08-01T00:00:00.000Z',
        } as never,
        accountId: 'account-a',
        readonly: false,
        startInEdit: false,
        linkBaseUrl: null,
        onClose: vi.fn(),
        onChanged: vi.fn(),
        onStopRequest: vi.fn(),
      }),
    )
    await waitFor(() => {
      const drawer = document.body.querySelector<HTMLElement>('[data-design-part="drawer"][data-width="editor"]')
      expect(drawer).not.toBeNull()
      expect(drawer?.style.getPropertyValue('--drawer-design-width')).toBe('540px')
    })
  })

  it('左メニューのSidebarはNavIconのSVGにv8NavIconの寸法クラスを渡す', async () => {
    state.pathname = '/chats'
    render(React.createElement(Sidebar))
    await waitFor(() => {
      const link = document.querySelector<HTMLAnchorElement>('a[href="/fallback-nav-icon-item"]')
      expect(link).not.toBeNull()
      const svg = link?.querySelector('svg')
      expect(svg).not.toBeNull()
      expect(svg?.getAttribute('class') ?? '').toMatch(/v8NavIcon/)
    })
  })

  it('小さい行のボタンはブラウザ既定の余白を足さない', () => {
    expect(read('components/shared/icon-button.module.css')).toMatch(/\.button\s*\{[^}]*padding: 0;/s)
  })
})
