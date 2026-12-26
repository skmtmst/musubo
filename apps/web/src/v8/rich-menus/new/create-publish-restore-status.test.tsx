// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HqRichMenuSeed } from '@/lib/hq-rich-menu-create'
import type { RichMenuCreateHost } from '@/lib/rich-menu-create-host'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:9'
})

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'acc-1',
    selectedAccount: { id: 'acc-1', name: '店舗A' },
    loading: false,
  }),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams('step=publish'),
  usePathname: () => '/rich-menus/new',
}))

vi.mock('@/v8/rich-menu-edit/public/schedules/index', () => ({ RichMenuSchedules: () => null }))
vi.mock('@/v8/rich-menu-edit/public/test-apply/index', () => ({ RichMenuTestApply: () => null }))
vi.mock('./create-hydration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./create-hydration')>()
  return {
    ...actual,
    hydrateMenuDraft: (ctx: Parameters<typeof actual.hydrateMenuDraft>[0], g: Group) => {
      if (g.size !== 'large' && g.size !== 'compact') {
        ctx.setGroup(g)
        ctx.setSize(g.size)
        ctx.setPages(g.pages)
        ctx.setActivePageId(g.pages[0]?.id ?? null)
        ctx.setName(g.name)
        ctx.setChatBarText(g.chatBarText)
        ctx.setDefaultOpen(g.defaultOpen)
        ctx.setAudience('all')
        return
      }
      actual.hydrateMenuDraft(ctx, g)
    },
  }
})

import { renderPublishStep } from './create-publish-step'
import type { Group, Page } from './create-types'

function makeAreas(count: number): Page['areas'] {
  return Array.from({ length: count }, (_, i) => ({
    id: `area-${i}`,
    boundsX: 0,
    boundsY: 0,
    boundsWidth: 100,
    boundsHeight: 100,
    actionType: 'message',
    actionValue: `msg-${i}`,
    actionData: { text: `msg-${i}` },
    intent: 'message',
    label: `ボタン${i + 1}`,
    tagIds: [],
    scoreChange: null,
    templateId: null,
    formId: null,
    trackedLinkId: null,
  })) as unknown as Page['areas']
}

function makeGroup(size: unknown, pages: Page[] = []): Group {
  return {
    id: 'g-1',
    accountId: 'acc-1',
    name: 'テストメニュー',
    chatBarText: 'メニュー',
    size: size as Group['size'],
    defaultPageId: 'p-1',
    isDefaultForAll: true,
    status: 'draft',
    targetingCondition: null,
    targetingPriority: 0,
    targetingEnabled: false,
    folderId: null,
    displayOrder: 1,
    version: 1,
    publishingGeneration: 1,
    defaultOpen: true,
    pages,
  } as unknown as Group
}
function publish(status: 'loading' | 'ready' | 'error' | undefined, restoreMenus: { id: string; name: string }[] = [], onRetry = vi.fn()) {
  const pages = [] as unknown as Page[]
  return renderPublishStep({
    accountId: 'acc-1',
    aggregateOnly: false,
    areaActionSummary: () => 'メッセージ送信',
    audience: 'targeted',
    canOperate: true,
    checks: {
      self: { state: 'ok', message: null },
      line: { state: 'ok', message: null },
      device: { state: 'todo', at: null },
      pages: { count: Number.NaN, max: 5, state: 'ok' },
    } as unknown as Parameters<typeof renderPublishStep>[0]['checks'],
    checksError: false,
    checksLoading: false,
    conditionEmpty: false,
    conditionUnsaved: false,
    done: null,
    endEnabled: true,
    goToStep: vi.fn(),
    group: makeGroup('extra_large'),
    host: undefined,
    loadChecks: vi.fn(),
    nowNote: '保存するとLINEに登録され、条件に当てはまる人の画面に出来事のタイミングで順次出ます',
    pages,
    previewAreas: [{ x: 0, y: 0, w: 100, h: 100 }],
    previewImageUrl: 'https://example.test/menu.jpg',
    publishEffectNote: '条件に当てはまる人の画面は、その人に関係する出来事のタイミングで順次切り替わります。すぐ全員に出るわけではありません。',
    publishPlan: { mode: 'now', startsAt: '', endsAt: '2026-12-31T10:00', restoreGroupId: 'g-old' },
    recording: false,
    recordSeen: vi.fn(),
    renderHqPublish: () => React.createElement('div'),
    restoreMenus,
    restoreMenusStatus: status,
    onRetryRestoreMenus: onRetry,
    setActivePageId: vi.fn(),
    setEndEnabled: vi.fn(),
    setSelectedAreaId: vi.fn(),
    size: 'large',
    staffRole: 'owner',
    targetPreview: {
      effective: { value: 10 },
      higherMenus: ['上位メニュー'],
      overlap: { value: -5 },
    } as unknown as Parameters<typeof renderPublishStep>[0]['targetPreview'],
    totalAreaCount: Number.NaN,
    updatePublishPlan: vi.fn(),
    validateWithLine: vi.fn(),
    validating: false,
  })
}

afterEach(() => cleanup())

describe('終わったらどうするの読み込みの状態', () => {
  it('読み込み中は、保存した戻す先を「今は選べません」と言わない', () => {
    render(<>{publish('loading')}</>)
    const value = screen.getByRole('button', { name: '終わったらどうする' }).parentElement?.querySelector('[data-choice-value]')?.textContent ?? ''
    expect(value).toContain('読み込み中')
  })

  it('読めなかった時は失敗と出し、窓の「もう一度読み込む」で読み直す', async () => {
    const onRetry = vi.fn()
    render(<>{publish('error', [], onRetry)}</>)
    const value = screen.getByRole('button', { name: '終わったらどうする' }).parentElement?.querySelector('[data-choice-value]')?.textContent ?? ''
    expect(value).toBe('リッチメニューを読み込めませんでした')
    fireEvent.click(screen.getByRole('button', { name: '終わったらどうする' }))
    const dialogs = await screen.findAllByRole('dialog')
    fireEvent.click(within(dialogs[dialogs.length - 1]).getByRole('button', { name: 'もう一度読み込む' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('読み終えて戻す先が無い時だけ、選び直しを求める', () => {
    render(<>{publish('ready', [{ id: 'g-other', name: '別のメニュー' }])}</>)
    const value = screen.getByRole('button', { name: '終わったらどうする' }).parentElement?.querySelector('[data-choice-value]')?.textContent ?? ''
    expect(value).toBe('リッチメニューは今は選べません')
  })
})

const confirmOf = (dialog: HTMLElement) => within(dialog).getAllByRole('button').filter((button) => /^(選択する|選ぶ)$/.test(button.textContent ?? '')).at(-1) as HTMLButtonElement

it('戻す先を読めない時も、窓に失敗を出したまま「前のメニュー」を選べる', async () => {
  render(<>{publish('error', [{ id: 'g-old', name: '前のアカウントのメニュー' }], vi.fn())}</>)
  fireEvent.click(screen.getByRole('button', { name: '終わったらどうする' }))
  const dialogs = await screen.findAllByRole('dialog')
  const picker = dialogs[dialogs.length - 1]
  expect(within(picker).getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
  expect(within(picker).queryByRole('radio', { name: '前のアカウントのメニュー' })).toBeNull()
  fireEvent.click(within(picker).getByRole('radio', { name: '前のメニュー' }))
  expect(confirmOf(picker).disabled).toBe(false)
})
