// @vitest-environment happy-dom
import React, { act } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { readUiSource } from '../../scripts/test-ui-source.mjs'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const listTemplates = vi.hoisted(() => vi.fn())
const getTemplate = vi.hoisted(() => vi.fn())
const push = vi.hoisted(() => vi.fn())
const narrowViewport = vi.hoisted(() => ({ value: false }))
const staffRole = vi.hoisted(() => ({ value: 'owner' as string | null }))

vi.mock('next/link', () => ({
  default: ({ children, href, className, title, onClick, prefetch: _prefetch, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean }) =>
    React.createElement('a', { href: typeof href === 'string' ? href : '#', className, title, onClick, ...rest }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/templates',
  useSearchParams: () => new URLSearchParams('size=50'),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ accounts: [{ id: 'account-1', name: '本店' }], selectedAccountId: 'account-1', loading: false }),
}))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => staffRole.value,
  canManageRole: (r: string | null | undefined) => r === 'owner' || r === 'admin',
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => narrowViewport.value }))
vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {
    status = 0
  },
  fetchApi: vi.fn(),
  api: {
    templates: { list: listTemplates, get: getTemplate, usages: vi.fn(), delete: vi.fn() },
    friendFields: { list: () => Promise.resolve({ success: true, data: [] }) },
    commonVars: { list: () => Promise.resolve({ success: true, data: [] }) },
    broadcastMessageAssets: { counts: () => Promise.resolve({ success: true, data: {} }) },
    folders: { list: () => Promise.resolve({ success: true, data: [], unfiledCount: 0 }) },
  },
}))

import TemplatesListV8 from '../v8/templates/list'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  flushListUrlState()
  document.documentElement.dataset.theme = 'v8'
  window.history.replaceState(null, '', '/templates?size=50')
  narrowViewport.value = false
  staffRole.value = verifiedStaffRole('owner')
  getTemplate.mockResolvedValue({ success: false, error: 'not_found' })
})

afterEach(() => {
  cleanup()
  verifiedStaffRole(null)
  flushListUrlState()
  vi.clearAllMocks()
})

/*
 * ★管理画面 監査の直し（m18c：スマホの一覧・はみ出し・隠れる×）。
 * 外部の監査（2026-09-27・検証環境）が指した4件の見張り。
 * 見た目の一致は司令塔の撮影で確かめるので、ここでは「部品・並び・
 * 重なり順」の約束だけを見る。直しを戻すと赤くなる。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const read = (path: string) => readFileSync(join(HERE, path), 'utf8')

const TEMPLATES = readUiSource(join(HERE, '../v8/templates/list.tsx'), 'utf8')
const TEMPLATES_CSS = read('../v8/templates/list.module.css')
const CONVERSIONS = read('../v8/conversions/list.tsx')
const HEALTH_TAB = read('../v8/nen-health/health.tsx')
const HEALTH_CSS = read('../v8/nen-health/health.module.css')
const SHARED_CARD = read('../components/shared/mobile-table-cards.tsx')
const SIDEBAR_CSS = read('../components/layout/sidebar.module.css')

function zIndexOf(css: string, selector: string): number {
  const block = css.slice(css.indexOf(selector))
  const match = block.match(/z-index:\s*(\d+)/)
  if (!match) throw new Error(`z-index not found for ${selector}`)
  return Number(match[1])
}

describe('1: 共通の表に「スマホではカード」の形がある', () => {
  it('共有部品は767px以下だけ出す（md:hidden）', () => {
    expect(SHARED_CARD).toContain('md:hidden')
  })

  it('1行目は名前（2行まで）＋状態の札、2行目は要点、3行目は主な数字＋操作', () => {
    expect(SHARED_CARD).toContain('line-clamp-2')
    // class の中だけ見る（説明の注に語が出てもよい）。
    expect(SHARED_CARD).not.toMatch(/className="[^"]*truncate/)
    expect(SHARED_CARD).not.toMatch(/className="[^"]*break-all/)
  })
})

describe('2: テンプレート・成果地点の一覧はこの形になる', () => {
  it('テンプレート一覧は狭いV8の板でも名前と操作を残す', () => {
    expect(TEMPLATES).toContain('useNarrowViewport()')
    expect(TEMPLATES).toMatch(/<DataTable\b[^>]*presentation="template-list"/)
    expect(TEMPLATES).toMatch(/<DataTable\b[^>]*columnSizing="content"/)
    expect(TEMPLATES).toContain('{!narrow && <Th className={styles.headCell}>使っている所</Th>}')
    // 名前欄の max-w-0 を残したCSS畳み込みは名前が消える原因。戻したら赤くなる。
    expect(TEMPLATES).not.toContain('data-template-list')
    expect(TEMPLATES_CSS).not.toContain('[data-template-list]')
  })

  it('テンプレートの表と詳細パネルは名前・種別・本文・使用数・編集・操作を持つ', async () => {
    const sample = {
      id: 'tpl-1',
      accountId: 'account-1',
      name: '予約リマインド',
      category: '',
      folderId: null,
      messageType: 'text',
      messageContent: '公開済みの古い本文です。',
      draftMessageContent: '{{name}}さま、予約前日のご案内です。',
      hasDraft: true,
      question: null,
      questionStatus: 'published',
      tapCount: 0,
      usageCount: 3,
      monthlySendCount: 12,
      totalSendCount: 40,
      publishedAt: '2026-08-01T00:00:00.000Z',
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-22T00:00:00.000Z',
    }
    listTemplates.mockResolvedValue({ success: true, data: [sample] })
    getTemplate.mockResolvedValue({
      success: true,
      data: {
        ...sample,
        publishedVersion: 1,
        draftRevision: 2,
        usedBy: {
          autoReplies: [],
          automations: [],
          scenarioSteps: [],
          reminderSteps: [],
          richMenuAreas: [],
          trackedLinks: [],
          broadcasts: [],
        },
      },
    })

    const renderList = async () => {
      await act(async () => {
        render(React.createElement(TemplatesListV8))
      })
      await act(async () => {
        await Promise.resolve()
      })
    }

    // 広い幅：表の名前・種別・本文・使用数・編集リンク・操作ボタンと、行クリックでの詳細パネル開閉を確認する。
    await renderList()
    const row = document.querySelector('tr[data-row-id="tpl-1"]') as HTMLElement
    expect(row).toBeTruthy()
    const nameLink = within(row).getByRole('link', { name: '予約リマインド' })
    const editUrl = new URL(nameLink.getAttribute('href') ?? '', 'https://example.test')
    expect(editUrl.pathname).toBe('/templates/edit')
    expect(editUrl.searchParams.get('id')).toBe('tpl-1')
    expect(nameLink.getAttribute('title')).toBe('予約リマインド（種類：テキスト）')
    expect(nameLink.getAttribute('aria-description')).toBe('種類：テキスト')
    const excerpt = row.querySelector('[data-list-name-description]')
    expect(excerpt?.textContent).toBe('見本 花子さま、予約前日のご案内です。')
    expect(within(row).getByRole('link', { name: '3か所' })).toBeTruthy()
    expect(within(row).getByRole('button', { name: 'テンプレート「予約リマインド」の操作' })).toBeTruthy()

    await act(async () => {
      fireEvent.click(row)
    })
    const panel = await screen.findByRole('dialog')
    expect(within(panel).getByRole('heading', { level: 2 }).textContent).toBe('予約リマインド')
    expect(within(panel).getByRole('region', { name: 'LINEでの見え方' })).toBeTruthy()
    expect(panel.querySelector('[data-line-preview-part="device-frame"]')).toBeTruthy()
    const talk = panel.querySelector('[data-line-preview-part="talk"]')?.textContent ?? ''
    expect(talk).toContain('見本 花子さま、予約前日のご案内です。')
    expect(talk).not.toContain('公開済みの古い本文です。')
    expect(within(panel).getByText('3か所')).toBeTruthy()
    expect(within(panel).getByRole('button', { name: '詳細を見る' })).toBeTruthy()
    expect(within(panel).getByRole('button', { name: '詳細のその他操作' })).toBeTruthy()
    const editBtn = within(panel).getByRole('button', { name: '編集する' })
    await act(async () => {
      fireEvent.click(editBtn)
    })
    expect(push).toHaveBeenCalledWith(expect.stringMatching(/^\/templates\/edit\?id=tpl-1/))

    // 同じ行をもう一度押すと詳細パネルを閉じる（開閉トグル）。
    await act(async () => {
      fireEvent.click(row)
    })
    expect(screen.queryByRole('dialog')).toBeNull()

    // 狭い幅：種類の列が独立して出て、名前・本文・操作が残ることも確かめる。
    cleanup()
    narrowViewport.value = true
    await renderList()
    expect(screen.getByRole('columnheader', { name: '種類' })).toBeTruthy()
    const narrowRow = document.querySelector('tr[data-row-id="tpl-1"]') as HTMLElement
    expect(within(narrowRow).getByRole('link', { name: '予約リマインド' })).toBeTruthy()
    expect(within(narrowRow).getByLabelText('種類：テキスト')).toBeTruthy()
    expect(narrowRow.querySelector('[data-list-name-description]')?.textContent).toBe('見本 花子さま、予約前日のご案内です。')
    expect(within(narrowRow).getByRole('button', { name: 'テンプレート「予約リマインド」の操作' })).toBeTruthy()
  })

  it('成果地点の現役一覧は共通の表と省略した全文を使う', () => {
    expect(CONVERSIONS).toContain('<DataTable columnLayout={{')
    expect(CONVERSIONS).toContain('title={point.name}')
    expect(CONVERSIONS).toContain('title={usageLabel(point)}')
    expect(CONVERSIONS).toContain('<ListPage')
  })
})

describe('3: 健康日記は390pxではみ出さない', () => {
  it('V8の狭い板では補足の列を見出しと行の両方で畳む', () => {
    expect(HEALTH_CSS).toContain('@container v8-page (max-width: 1099px)')
    expect(HEALTH_CSS).toMatch(/> th.colStool,[\s\S]*?> td.colStool \{\s*display: none/)
  })

  it('V8の一覧は日付・ペット・変化・主な記録を保持する', () => {
    expect(HEALTH_TAB).toContain('row.lastLoggedLabel')
    expect(HEALTH_TAB).toContain('row.count30d')
    expect(HEALTH_TAB).toContain('30日のまとめ')
  })

  it('V8の名前と補足は省略表示し、全文も読める', () => {
    expect(HEALTH_CSS).toMatch(/\.cell \{[^}]*overflow: hidden;[^}]*text-overflow: ellipsis/)
    expect(HEALTH_TAB).toContain('title={row.pet.callName || name}')
  })
})

describe('4: テンプレート詳細の×は固定の上の帯に隠れない', () => {
  it('詳細面の重なり順は固定のモバイル帯より上（共通の最上層の器にそろえる）', () => {
    const headerZ = zIndexOf(SIDEBAR_CSS, '.mobileHeader')
    expect(headerZ).toBe(50)
    expect(TEMPLATES).toContain('<DetailPanel')
    expect(read('../components/shared/detail-panel.module.css')).toContain('z-index: var(--tpl-detail-panel-z, 70)')
    expect(TEMPLATES).not.toContain('bg-black/30 z-30')
    expect(TEMPLATES).not.toContain('border-hairline z-40 overflow-y-auto')
    expect(70).toBeGreaterThan(headerZ)
  })
})
