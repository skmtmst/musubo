// @vitest-environment happy-dom
import React from 'react'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const nav = vi.hoisted(() => ({
  pathname: '/auto-replies',
  query: '',
  push: vi.fn(),
  replace: vi.fn(),
}))

const stableRouter = vi.hoisted(() => ({
  push: (...args: unknown[]) => nav.push(...args),
  replace: (...args: unknown[]) => nav.replace(...args),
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

const mocks = vi.hoisted(() => ({
  fetchApi: vi.fn(),
  autoRepliesList: vi.fn(),
  autoRepliesSummary: vi.fn(),
  templatesList: vi.fn(),
  foldersList: vi.fn(),
  commonVarsList: vi.fn(),
  friendFieldsList: vi.fn(),
  commonVarsExports: vi.fn(),
  scenariosListPage: vi.fn(),
  listStatsGet: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, ...rest }: { children: React.ReactNode; href: string; prefetch?: boolean } & Record<string, unknown>) =>
    React.createElement('a', { href, ...rest }, children),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => stableRouter,
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.query),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => stableAccount,
}))

vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))

vi.mock('@/lib/staff-role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/staff-role')>()
  return { ...actual, useStaffRole: () => 'owner', canManageRole: () => true, useStaffIdentity: () => ({ id: 'staff-1' }) }
})

vi.mock('@/lib/use-feature-access', () => ({
  useFeatureAccess: () => true,
  usePermissionAccess: () => true,
}))

vi.mock('@/lib/use-narrow-viewport', () => ({
  useNarrowViewport: () => false,
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: (...args: unknown[]) => mocks.fetchApi(...args),
    api: {
      ...actual.api,
      autoReplies: {
        ...actual.api.autoReplies,
        list: mocks.autoRepliesList,
        summary: mocks.autoRepliesSummary,
      },
      templates: {
        ...actual.api.templates,
        list: mocks.templatesList,
      },
      folders: {
        ...actual.api.folders,
        list: mocks.foldersList,
      },
      commonVars: {
        ...actual.api.commonVars,
        list: mocks.commonVarsList,
        listExports: mocks.commonVarsExports,
      },
      friendFields: {
        ...actual.api.friendFields,
        list: mocks.friendFieldsList,
      },
      scenarios: {
        ...actual.api.scenarios,
        listPage: mocks.scenariosListPage,
      },
      listStats: {
        ...actual.api.listStats,
        get: mocks.listStatsGet,
      },
    },
  }
})

import { flushListUrlState } from '@/components/shared/list-url-state'
import AutoRepliesListV8 from '@/v8/auto-replies/list'
import RemindersListV8 from '@/v8/reminders/list'
import WebinarListV8 from '@/v8/webinars/list'
import CommonVarsListV8 from '@/v8/common-vars/list'
import ScenariosListV8 from '@/v8/scenarios/list'
import FriendListTable from '../friends/friend-list-table'
import InboxFilterPanel from '../chats/inbox-filter-panel'

const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8')

function assertFollows(first: Element, second: Element, label: string) {
  expect(
    Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING),
    label,
  ).toBe(true)
}

async function chooseListboxOption(trigger: HTMLElement, optionText: RegExp | string) {
  fireEvent.click(trigger)
  const listbox = await screen.findByRole('listbox')
  const options = within(listbox).getAllByRole('option')
  const target = options.find((opt) =>
    typeof optionText === 'string'
      ? opt.textContent?.includes(optionText)
      : optionText.test(opt.textContent ?? ''),
  )
  if (!target) throw new Error(`Option not found: ${String(optionText)}`)
  const btn = within(target).queryByRole('button') ?? target
  fireEvent.click(btn)
}

function makeAutoReply(index: number) {
  const padded = String(index).padStart(2, '0')
  return {
    id: `ar-${padded}`,
    name: index === 1 ? 'ん末尾ルール' : index === 2 ? 'あ先頭ルール' : `ルール${padded}`,
    keyword: `kw-${padded}`,
    matchType: 'contains',
    keywords: null,
    respondToAll: false,
    isActive: true,
    lifecycleStatus: 'published',
    priority: index,
    hits: { period: index === 3 ? 999 : index, total: index === 3 ? 999 : index },
    responseContent: 'ご案内です',
    responseType: 'text',
    keywordMatchMode: 'any',
    activeFrom: null,
    activeUntil: null,
    responseWeekdays: null,
    responseHolidayRule: null,
    cooldownMinutes: null,
    skipWhenOperatorActive: false,
    oncePerFriend: false,
    messageKinds: null,
    friendConditions: null,
    folderId: null,
    internalMemo: null,
    stoppedAt: null,
    stoppedByStaffId: null,
    stoppedByStaffName: null,
    stopReason: null,
    confirmationRevision: 1,
    receiveSources: ['line'],
    actions: null,
    templateId: null,
    lineAccountId: 'account-a',
    createdAt: `2026-09-${String(Math.min(28, index)).padStart(2, '0')}T00:00:00.000Z`,
    updatedAt: `2026-09-${String(Math.min(28, index)).padStart(2, '0')}T00:00:00.000Z`,
  }
}

beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  verifiedStaffRole('owner')
  forgetSessionSnapshot()
  flushListUrlState()
  nav.pathname = '/auto-replies'
  nav.query = ''
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  mocks.templatesList.mockResolvedValue({ success: true, data: [] })
  mocks.foldersList.mockResolvedValue({ success: true, data: [], unfiledCount: 0 })
  mocks.autoRepliesSummary.mockResolvedValue({ success: true, data: { conflictCount: 0, dispatchStopped: false } })
  mocks.listStatsGet.mockResolvedValue({
    success: true,
    data: { scenarios: { total: 1, active: 1, subscribers: 5, completed: 2 } },
  })
  mocks.commonVarsExports.mockResolvedValue({ success: true, data: [] })
  mocks.commonVarsList.mockResolvedValue({ success: true, data: [] })
  mocks.friendFieldsList.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  forgetStaffIdentity()
  forgetSessionSnapshot()
})

describe('一覧フィルターバーと並び順・表示件数の実画面配線契約', () => {
  it('自動応答一覧はツールバー順序を保ち、並び順と表示件数の選択が一覧表示へ反映される', async () => {
    window.history.replaceState(null, '', '/auto-replies')
    const rules = Array.from({ length: 25 }, (_, i) => makeAutoReply(i + 1))
    rules[24].isActive = false
    mocks.autoRepliesList.mockResolvedValue({ success: true, data: rules })

    render(React.createElement(AutoRepliesListV8))
    const table = await screen.findByRole('table')
    await waitFor(() => expect(table.querySelectorAll('tbody tr')).toHaveLength(20))

    // ツールバー順：検索 → よく使う絞り込み → 並び順（SortSelect）→ 表示件数
    const toolbar = document.querySelector<HTMLElement>('[data-template-region="toolbar"]')!
    expect(toolbar).not.toBeNull()
    const search = within(toolbar).getByRole('searchbox')
    const filterChip = within(toolbar).getByRole('button', { name: 'よく使う絞り込み' })
    const sortWrap = toolbar.querySelector<HTMLElement>('[data-sort-select]')!
    const perPageWrap = toolbar.querySelector<HTMLElement>('[data-per-page-select]')!
    expect(sortWrap).not.toBeNull()
    expect(perPageWrap).not.toBeNull()
    assertFollows(search, filterChip, '自動応答: 検索 → 絞り込み')
    assertFollows(filterChip, sortWrap, '自動応答: 絞り込み → 並び順')
    assertFollows(sortWrap, perPageWrap, '自動応答: 並び順 → 表示件数')

    fireEvent.click(filterChip)
    fireEvent.click(within(screen.getByRole('menu', { name: 'よく使う絞り込み' })).getByRole('menuitem', { name: '停止中のみ', exact: true }))
    await waitFor(() => expect(screen.getByRole('table').querySelectorAll('tbody tr')).toHaveLength(1))
    expect(screen.getByRole('table').querySelector('tbody tr')?.textContent).toContain('ルール25')
    fireEvent.click(filterChip)
    fireEvent.click(within(screen.getByRole('menu', { name: 'よく使う絞り込み' })).getByRole('menuitem', { name: '停止中のみ', exact: true }))
    await waitFor(() => expect(screen.getByRole('table').querySelectorAll('tbody tr')).toHaveLength(20))

    // 初期(評価順 priority 昇順): 1行目は priority=1 の「ん末尾ルール」
    const firstRowName = () => table.querySelector('tbody tr')?.textContent ?? ''
    expect(firstRowName()).toContain('ん末尾ルール')

    // 並び順を「ヒットが多い順」へ変更 → hits=999 の「ルール03」が先頭になる
    const sortBtn = within(sortWrap).getByRole('button')
    await chooseListboxOption(sortBtn, 'ヒットが多い順')
    await waitFor(() => expect(firstRowName()).toContain('ルール03'))

    // 並び順を「名前順」へ変更 → 「あ先頭ルール」が先頭になる
    await chooseListboxOption(sortBtn, '名前順')
    await waitFor(() => expect(firstRowName()).toContain('あ先頭ルール'))

    // 表示件数を 50 件へ変更 → 20行から全25行へ増える
    const perPageBtn = within(perPageWrap).getByRole('button', { name: '1ページに出す件数' })
    await chooseListboxOption(perPageBtn, /50/)
    await waitFor(() => expect(table.querySelectorAll('tbody tr')).toHaveLength(25))
  })

  it('リマインダ一覧は「検索 → よく使う絞り込み → 並び順 → 表示件数」で並び、メニューの状態と選択変更がAPI要求へ反映される', async () => {
    window.history.replaceState(null, '', '/reminders')
    nav.pathname = '/reminders'
    const requestedUrls: string[] = []
    mocks.fetchApi.mockImplementation(async (url: string) => {
      requestedUrls.push(url)
      return {
        success: true,
        data: {
          items: [
            {
              id: 'rem-1', name: '予約前日のご案内', description: null, isActive: true,
              triggerType: 'booking', deliveryMode: 'time', folderId: null, stepCount: 1,
              createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z',
            },
          ],
          total: 1,
          limit: 20,
          offset: 0,
        },
      }
    })

    render(React.createElement(RemindersListV8))
    await screen.findByText('予約前日のご案内')

    const search = screen.getByRole('searchbox')
    const filter = screen.getByRole('button', { name: 'よく使う絞り込み' })
    const sortBtn = screen.getByRole('button', { name: /並び/ })
    const pageSizeBtn = screen.getByRole('button', { name: /件数|20件/ })

    assertFollows(search, filter, 'リマインダ: 検索 → 絞り込み')
    assertFollows(filter, sortBtn, 'リマインダ: 絞り込み → 並び順')
    assertFollows(sortBtn, pageSizeBtn, 'リマインダ: 並び順 → 表示件数')

    fireEvent.click(filter)
    const menu = screen.getByRole('menu', { name: 'よく使う絞り込み' })
    fireEvent.click(within(menu).getByRole('menuitem', { name: '有効', exact: true }))
    await waitFor(() => expect(requestedUrls.some((u) => new URL(u, 'http://localhost').searchParams.get('status') === 'active')).toBe(true))

    await chooseListboxOption(sortBtn, '名前順')
    await waitFor(() => expect(requestedUrls.some((u) => u.includes('sort=name'))).toBe(true))

    await chooseListboxOption(pageSizeBtn, /50/)
    await waitFor(() => expect(requestedUrls.some((u) => u.includes('limit=50'))).toBe(true))
  })

  it('ウェビナー一覧は「検索 → 絞り込み → 並び順 → 表示件数」で並び、よく使う絞り込みとAPI反映を備える', async () => {
    window.history.replaceState(null, '', '/webinars')
    nav.pathname = '/webinars'
    const requestedUrls: string[] = []
    const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      requestedUrls.push(url.toString())
      if (url.pathname.endsWith('/overview')) return json({ data: { state: 'partial', registrationMode: 'people', metrics: {} } })
      if (url.pathname.includes('/folders')) return json({ success: true, data: [] })
      if (url.pathname.endsWith('/api/webinars')) {
        return json({
          data: {
            items: [{
              id: 'w-1', accountId: 'account-a', title: 'スタートセミナー', slug: 'start', status: 'active',
              videoPrefix: 'v', durationSeconds: 600, schedule: [], cta: null, tagOnAttend: null, tagOnCtaClick: null,
              folderId: null, folderName: null, registrationCount: 10, viewerCount: 8,
              publicationState: 'always', publicationStartsAt: null, publicationEndsAt: null,
              createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z',
            }],
            total: 1,
            limit: 20,
            sort: [],
          },
        })
      }
      return json({ data: null })
    })

    render(React.createElement(WebinarListV8))
    await screen.findByText('スタートセミナー')

    const toolbar = document.querySelector<HTMLElement>('[data-template-region="toolbar"]')!
    const search = within(toolbar).getByRole('searchbox')
    const sortBtn = within(toolbar).getByRole('button', { name: /並び|更新順/ })
    const savedBtn = within(toolbar).getByRole('button', { name: /よく使う絞り込み/ })
    const pageSizeBtn = within(toolbar).getByRole('button', { name: /件数|20件/ })

    assertFollows(search, savedBtn, 'ウェビナー: 検索 → よく使う絞り込み')
    assertFollows(savedBtn, sortBtn, 'ウェビナー: よく使う絞り込み → 並び順')
    assertFollows(sortBtn, pageSizeBtn, 'ウェビナー: 並び順 → 表示件数')

    await chooseListboxOption(pageSizeBtn, /50/)
    await waitFor(() => expect(requestedUrls.some((u) => u.includes('limit=50'))).toBe(true))
  })

  it('共通情報一覧は「検索 → よく使う絞り込み → 並び順 → 表示件数」で並び、メニューの状態と並び順変更が一覧に反映される', async () => {
    window.history.replaceState(null, '', '/contents/vars')
    nav.pathname = '/contents/vars'
    mocks.commonVarsList.mockResolvedValue({
      success: true,
      data: [
        {
          id: 'v-1', lineAccountId: 'account-a', folderId: null, name: 'ん末尾情報', varKey: 'z_var',
          type: 'text', value: 'A', usageCount: 99,
          createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-10-02T00:00:00.000Z',
          nextSchedule: null, pendingScheduleCount: 0, validFrom: null, validUntil: null,
        },
        {
          id: 'v-2', lineAccountId: 'account-a', folderId: null, name: 'あ先頭情報', varKey: 'a_var',
          type: 'text', value: 'B', usageCount: 0,
          createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z',
          nextSchedule: null, pendingScheduleCount: 0, validFrom: null, validUntil: null,
        },
      ],
    })

    render(React.createElement(CommonVarsListV8))
    const table = await screen.findByRole('table')
    await screen.findByText('ん末尾情報')
    expect(table.querySelector('tbody tr')?.textContent).toContain('ん末尾情報')

    const search = screen.getByRole('searchbox')
    const filter = screen.getByRole('button', { name: 'よく使う絞り込み' })
    const sortBtn = screen.getByRole('button', { name: /並び/ })
    const pageSizeBtn = screen.getByRole('button', { name: '1ページに出す件数' })

    assertFollows(search, filter, '共通情報: 検索 → よく使う絞り込み')
    assertFollows(filter, sortBtn, '共通情報: よく使う絞り込み → 並び順')
    assertFollows(sortBtn, pageSizeBtn, '共通情報: 並び順 → 表示件数')

    fireEvent.click(filter)
    fireEvent.click(within(screen.getByRole('menu', { name: 'よく使う絞り込み' })).getByRole('menuitem', { name: '使われていない', exact: true }))
    await waitFor(() => expect(table.querySelectorAll('tbody tr')).toHaveLength(1))
    expect(table.querySelector('tbody tr')?.textContent).toContain('あ先頭情報')
    fireEvent.click(filter)
    fireEvent.click(within(screen.getByRole('menu', { name: 'よく使う絞り込み' })).getByRole('menuitem', { name: 'すべて外す', exact: true }))
    await waitFor(() => expect(table.querySelectorAll('tbody tr')).toHaveLength(2))

    await chooseListboxOption(sortBtn, /名前順|名前/)
    await waitFor(() => expect(table.querySelector('tbody tr')?.textContent).toContain('あ先頭情報'))
  })

  it('シナリオ一覧はよく使う絞り込みと1ページ表示件数を備え、友だち一覧はPageSizeSelectで件数変更を通知する', async () => {
    window.history.replaceState(null, '', '/scenarios')
    nav.pathname = '/scenarios'
    mocks.scenariosListPage.mockResolvedValue({
      success: true,
      data: {
        items: [{
          id: 'sc-1', name: '初回フォロー', contentRevision: 1, description: null, triggerType: 'friend_add',
          triggerTagId: null, isActive: true, deliveryMode: 'relative', allowConcurrent: true, displayOrder: 0,
          folderId: null, lineAccountId: 'account-a', subscriberCount: 5, completedCount: 2, stepCount: 1,
          createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z',
        }],
        total: 1,
        limit: 20,
        offset: 0,
      },
    })

    render(React.createElement(ScenariosListV8))
    await screen.findByText('初回フォロー')
    expect(screen.getByRole('button', { name: /よく使う絞り込み/ })).toBeTruthy()
    const scPerPage = screen.getByRole('button', { name: /件数|20件/ })
    await chooseListboxOption(scPerPage, /50/)
    await waitFor(() =>
      expect(mocks.scenariosListPage).toHaveBeenCalledWith(expect.objectContaining({ limit: 50 }), expect.anything()),
    )
    cleanup()

    const onPageSizeChange = vi.fn()
    render(
      React.createElement(FriendListTable, {
        friends: [
          {
            id: 'f-1', displayName: '山田 花子', realName: null, pictureUrl: null,
            isFollowing: true, tags: [], createdAt: '2026-09-01T00:00:00.000Z',
          } as never,
        ],
        total: 30,
        page: 1,
        pageCount: 2,
        pageSize: 20,
        pageSizeOptions: [20, 50, 100],
        onPageChange: vi.fn(),
        onPageSizeChange,
      }),
    )
    const friendPageSize = screen.getByRole('button', { name: /件数|20件/ })
    await chooseListboxOption(friendPageSize, /50/)
    expect(onPageSizeChange).toHaveBeenCalledWith(50)
  })

  it('チャットの担当者絞り込みは絞り込みパネル内だけに配置し、一覧上に重複させない', () => {
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    render(
      React.createElement(InboxFilterPanel, {
        open: true,
        value: { status: 'all', assignee: 'all', channel: 'all', unreadOnly: false },
        operators: [{ id: 'op-1', name: '佐藤' }],
        anchorRef: { current: anchor },
        onChange: vi.fn(),
        onReset: vi.fn(),
        onClose: vi.fn(),
      }),
    )
    expect(screen.getByRole('button', { name: '担当者で絞り込む' })).toBeTruthy()
    expect(read('../../v8/inbox-chat/inbox-list-view.tsx')).not.toContain('aria-label="担当者で絞り込む"')
    expect(read('../chats/inbox-filter-panel.tsx')).not.toContain('>担当者</span>')
    anchor.remove()
  })

  it('一覧画面に禁止された旧セレクト・旧絞り込み見出し・押せない保存検索札を残さない', () => {
    for (const rel of ['../../v8/reminders/list.tsx', '../../v8/auto-replies/list.tsx', '../../app/webinars/page.tsx']) {
      const source = read(rel)
      expect(source).not.toMatch(/<Select[^)]*aria-label="並び順"/)
      expect(source).not.toMatch(/<Select[^)]*aria-label="表示件数"/)
    }
    for (const rel of ['../../v8/scenarios/list.tsx', '../../app/webinars/page.tsx', '../../app/templates/page.tsx']) {
      const source = read(rel)
      expect(source).not.toContain('>よく使う<')
      expect(source).not.toContain('>保存した条件<')
      expect(source).not.toMatch(/<span[^>]*>保存した検索<\/span>/)
    }
    expect(read('../../app/mileage/page.tsx')).not.toMatch(/rounded-full[^`]*rank\.rankName/)
  })
})
