// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface StackEntry {
  url: string
  state: unknown
}

/**
 * happy-dom の history は back/forward で URL スタック遷移と popstate 発火を行わないため、
 * モジュール読込時に1回だけ本物のブラウザと同じ履歴スタックを噛ませる
 * （後から indexHistoryEntries が外側から包んでも壊さないよう restore で剥がさない）。
 */
const browserHistory = (() => {
  const rawPush = window.history.pushState.bind(window.history)
  const rawReplace = window.history.replaceState.bind(window.history)
  const stack: StackEntry[] = [{ url: '/hq/templates', state: { __NA: true } }]
  let cursor = 0

  window.history.pushState = function pushState(state: unknown, unused: string, url?: string | URL | null) {
    const nextUrl = url ? String(url) : `${window.location.pathname}${window.location.search}${window.location.hash}`
    stack.splice(cursor + 1)
    stack.push({ url: nextUrl, state })
    cursor = stack.length - 1
    rawPush(state, unused, nextUrl)
  }
  window.history.replaceState = function replaceState(state: unknown, unused: string, url?: string | URL | null) {
    const nextUrl = url ? String(url) : `${window.location.pathname}${window.location.search}${window.location.hash}`
    stack[cursor] = { url: nextUrl, state }
    rawReplace(state, unused, nextUrl)
  }
  const traverse = (delta: number) => {
    const next = cursor + delta
    if (next < 0 || next >= stack.length) return
    cursor = next
    const entry = stack[cursor]!
    rawReplace(entry.state, '', entry.url)
    window.dispatchEvent(new PopStateEvent('popstate', { state: entry.state }))
  }
  window.history.go = function go(delta?: number) {
    if (!delta) return
    traverse(delta)
  }
  window.history.back = function back() {
    traverse(-1)
  }
  window.history.forward = function forward() {
    traverse(1)
  }

  return {
    stack,
    get cursor() {
      return cursor
    },
    reset(initialUrl: string) {
      stack.length = 0
      stack.push({ url: initialUrl, state: { __NA: true } })
      cursor = 0
      window.history.replaceState({ __NA: true }, '', initialUrl)
    },
    back: () => act(() => { window.history.back() }),
    forward: () => act(() => { window.history.forward() }),
  }
})()

const calls = vi.hoisted(() =>
  Object.fromEntries(
    [
      'candidates', 'context', 'list', 'listByKind', 'kindCounts', 'accounts', 'get',
      'create', 'update', 'remove', 'duplicate', 'preflight', 'distribute', 'result',
      'messageReferences', 'folderList', 'deleteImage', 'uploadRichMessageImage',
      'uploadImage', 'listStats', 'versions', 'receivedVersions', 'compareVersions',
      'restoreVersion',
    ].map((key) => [key, vi.fn()]),
  ),
)
const push = vi.hoisted(() => vi.fn())
const selectAccount = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      interpolation: { candidates: calls.candidates },
      lineAccounts: {
        ...actual.api.lineAccounts,
        list: vi.fn(async () => ({
          success: true,
          data: [
            { id: 'a-1', name: '見本 本店', folderId: 'direct' },
            { id: 'a-2', name: '見本 渋谷店', folderId: 'direct' },
          ],
        })),
      },
      lineAccountFolders: {
        ...actual.api.lineAccountFolders,
        list: vi.fn(async () => ({
          success: true,
          data: { folders: [{ id: 'direct', name: '直営店', color: '#2563eb', displayOrder: 0 }] },
        })),
      },
    },
  }
})
vi.mock('@/lib/hq-templates-api', async (original) => ({
  ...(await original<typeof import('@/lib/hq-templates-api')>()),
  TEMPLATE_TYPES: ['tag', 'template', 'rich_menu', 'form', 'scenario'],
  hqTemplatesApi: { ...calls, folders: { list: calls.folderList } },
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/hq/templates',
}))
vi.mock('@/lib/staff-role', () => ({
  useTenantWideAccess: () => true,
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    accounts: [],
    selectedAccountId: null,
    selectedAccount: null,
    setSelectedAccountId: selectAccount,
    loading: false,
  }),
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))
vi.mock('@/components/auto-replies/inline-action-list', () => ({
  useActionOptions: () => ({
    tags: [], scenarios: [], templates: [], forms: [], reminders: [], richMenus: [],
  }),
}))

import HqTemplatesV8 from './console'
import { flushListUrlState, notifyListLocation } from '@/components/shared/list-url-state'
import { useUnsavedHistoryInterception } from '@/lib/unsaved-history'

function InterceptionHost({ children }: { children: React.ReactNode }) {
  useUnsavedHistoryInterception()
  return <>{children}</>
}

const message = {
  schemaVersion: 1,
  template: {
    id: 'hq-authored-message',
    name: '予約前日のご案内',
    category: 'general',
    messageType: 'text',
    messageContent: '{{name}}さん、明日のご予約です',
    carouselActionsJson: null,
    carouselTapLimitMode: 'none',
    carouselTapLimitText: null,
    questionJson: null,
    questionStatus: 'draft',
  },
  media: [],
}
const detail = () => ({
  template: {
    id: 't-1',
    name: '予約前日のご案内',
    description: '',
    template_type: 'template',
    folder_id: 'f-1',
    revision: 3,
    updated_at: '2026-08-21T09:02:00Z',
  },
  definition: message,
})
const listRow = {
  ...detail().template,
  kind: 'message',
  content_summary: '本文',
  distributed_account_count: 2,
  distributed_account_names: ['見本 本店', '見本 渋谷店'],
  distributed_account_more: 0,
}

beforeEach(() => {
  Object.values(calls).forEach((mock) => mock.mockReset())
  window.sessionStorage.clear()
  calls.candidates.mockImplementation(
    async (request: import('@line-crm/shared').InterpolationCandidatesRequest) => ({
      success: true,
      data: {
        ...request,
        targetAccountIds: request.targetAccountIds ?? [request.accountId],
        candidates: [],
        capabilities: { dateOffset: false, daysUntil: false },
      },
    }),
  )
  calls.context.mockResolvedValue({ tenantId: 'tenant-a', actorId: 'owner' })
  calls.list.mockResolvedValue([listRow])
  calls.listByKind.mockResolvedValue([listRow])
  calls.kindCounts.mockResolvedValue({
    message: 1, carousel: 0, rich_message: 0, question: 0, coupon: 0, research: 0,
  })
  calls.accounts.mockResolvedValue([
    { id: 'a-1', name: '見本 本店' },
    { id: 'a-2', name: '見本 渋谷店' },
  ])
  calls.folderList.mockResolvedValue([{ id: 'f-1', name: '予約', revision: 1 }])
  calls.messageReferences.mockResolvedValue([])
  calls.listStats.mockResolvedValue({ thisMonthSentCount: 0, outdatedTemplateCount: 0 })
  calls.versions.mockResolvedValue([])
  calls.receivedVersions.mockResolvedValue([])
  calls.get.mockResolvedValue(detail())
})

afterEach(() => {
  cleanup()
  flushListUrlState()
  vi.clearAllMocks()
})

describe('統括のテンプレートのブラウザ戻る・進む履歴遷移', () => {
  it('一覧（検索・フォルダ絞り込み中）→［テンプレートを作る］→ ブラウザの戻るで元の条件のまま一覧へ戻る', async () => {
    browserHistory.reset('/hq/templates?q=%E4%BA%88%E7%B4%84&folderFilter=f-1')
    notifyListLocation()

    render(<HqTemplatesV8 type="template" />)
    const createButtons = await screen.findAllByRole('button', { name: /テンプレートを作る/ })
    expect(browserHistory.stack.length).toBe(1)

    fireEvent.click(createButtons[0]!)
    expect(await screen.findByLabelText('テンプレート名')).toBeTruthy()
    expect(new URLSearchParams(window.location.search).get('mode')).toBe('create')
    expect(browserHistory.stack.length).toBe(2)

    browserHistory.back()

    await waitFor(() => {
      expect(screen.queryByLabelText('テンプレート名')).toBeNull()
    })
    expect((await screen.findAllByRole('button', { name: /テンプレートを作る/ })).length).toBeGreaterThan(0)
    const paramsAfterBack = new URLSearchParams(window.location.search)
    expect(paramsAfterBack.get('mode')).toBeNull()
    expect(paramsAfterBack.get('q')).toBe('予約')
    expect(paramsAfterBack.get('folderFilter')).toBe('f-1')
  })

  it('一覧 → プレビューから詳細 →［編集する］→ ブラウザの戻るで編集→詳細→一覧へ戻り、進むで詳細へ進む', async () => {
    browserHistory.reset('/hq/templates')
    notifyListLocation()

    render(<HqTemplatesV8 type="template" />)
    // 行クリックでプレビューDrawerを開き、［詳細を見る］から詳細画面へ遷移
    await screen.findByRole('link', { name: '予約前日のご案内' })
    fireEvent.click(screen.getByText('2 アカウント'))
    fireEvent.click(await screen.findByRole('button', { name: '詳細を見る' }))

    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get('item')).toBe('t-1')
      expect(new URLSearchParams(window.location.search).get('mode')).toBe('detail')
    })
    const editButton = await screen.findByRole('button', { name: '編集する' })

    fireEvent.click(editButton)
    expect(await screen.findByLabelText('テンプレート名')).toBeTruthy()
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get('mode')).toBe('edit')
    })

    // 1回目の戻る：編集 → 詳細
    browserHistory.back()
    await waitFor(() => {
      expect(document.querySelector('[data-page-template="detail"]')).not.toBeNull()
    })
    expect(screen.queryByLabelText('テンプレート名')).toBeNull()
    expect(new URLSearchParams(window.location.search).get('mode')).toBe('detail')

    // 2回目の戻る：詳細 → 一覧（プレビューDrawer位置 ?row=t-1 も一覧側で復元される）
    browserHistory.back()
    await waitFor(() => {
      expect(document.querySelector('[data-page-template="list"]')).not.toBeNull()
    })
    expect(document.querySelector('[data-page-template="detail"]')).toBeNull()
    expect((await screen.findAllByRole('button', { name: /テンプレートを作る/ })).length).toBeGreaterThan(0)
    expect(new URLSearchParams(window.location.search).get('item')).toBeNull()

    // 進む：一覧 → 詳細
    browserHistory.forward()
    await waitFor(() => {
      expect(document.querySelector('[data-page-template="detail"]')).not.toBeNull()
    })
    expect(new URLSearchParams(window.location.search).get('item')).toBe('t-1')
    expect(new URLSearchParams(window.location.search).get('mode')).toBe('detail')
  })

  it('一覧の名前クリック → 編集 → ブラウザの戻るでも一覧へ戻る', async () => {
    browserHistory.reset('/hq/templates')
    notifyListLocation()

    render(<HqTemplatesV8 type="template" />)
    fireEvent.click(await screen.findByRole('link', { name: '予約前日のご案内' }))

    expect(await screen.findByLabelText('テンプレート名')).toBeTruthy()
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get('item')).toBe('t-1')
      expect(new URLSearchParams(window.location.search).get('mode')).toBe('edit')
    })
    expect(browserHistory.stack.length).toBe(2)

    browserHistory.back()
    await waitFor(() => {
      expect(screen.queryByLabelText('テンプレート名')).toBeNull()
    })
    expect((await screen.findAllByRole('button', { name: /テンプレートを作る/ })).length).toBeGreaterThan(0)
    expect(new URLSearchParams(window.location.search).get('item')).toBeNull()
  })

  it('作る画面で未保存の入力がある時にブラウザの戻るを押すと離脱確認が出て入力は消えず、確定すると一覧へ戻る', async () => {
    browserHistory.reset('/hq/templates')
    notifyListLocation()

    render(
      <InterceptionHost>
        <HqTemplatesV8 type="template" />
      </InterceptionHost>,
    )

    fireEvent.click((await screen.findAllByRole('button', { name: /テンプレートを作る/ }))[0]!)
    const nameInput = (await screen.findByLabelText('テンプレート名')) as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: '書きかけのテンプレート' } })
    expect(nameInput.value).toBe('書きかけのテンプレート')

    // 未保存のままブラウザの戻る → 離脱確認ダイアログ（role="dialog"）が出て、入力値は保持される
    browserHistory.back()
    const leaveDialog = await screen.findByRole('dialog', { name: '保存していない変更があります' })
    expect(leaveDialog).toBeTruthy()
    expect((screen.getByLabelText('テンプレート名') as HTMLInputElement).value).toBe('書きかけのテンプレート')

    // 「編集を続ける」で作成画面にとどまる
    fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '保存していない変更があります' })).toBeNull()
    })
    expect((screen.getByLabelText('テンプレート名') as HTMLInputElement).value).toBe('書きかけのテンプレート')

    // もう一度ブラウザの戻る → 「保存せずに移る」を確定すると一覧へ戻る
    browserHistory.back()
    await screen.findByRole('dialog', { name: '保存していない変更があります' })
    fireEvent.click(screen.getByRole('button', { name: '保存せずに移る' }))
    await waitFor(() => {
      expect(screen.queryByLabelText('テンプレート名')).toBeNull()
    })
    expect((await screen.findAllByRole('button', { name: /テンプレートを作る/ })).length).toBeGreaterThan(0)
  })

  it('URL直開き（?mode=create）では余計な pushState を積まない', async () => {
    browserHistory.reset('/hq/templates?mode=create')
    notifyListLocation()

    render(<HqTemplatesV8 type="template" />)
    expect(await screen.findByLabelText('テンプレート名')).toBeTruthy()
    expect(browserHistory.stack.length).toBe(1)
  })
})
