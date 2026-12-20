// @vitest-environment happy-dom
/*
 * テンプレート一覧の列構成・見本行の遷移・右パネルの実物スマホプレビューを検証する。
 */
import React, { act } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const listTemplates = vi.hoisted(() => vi.fn())
const getTemplate = vi.hoisted(() => vi.fn())
const narrow = vi.hoisted(() => ({ value: false }))
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))

vi.mock('next/link', () => ({
  default: ({ children, href, className, title, onClick, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={typeof href === 'string' ? href : '#'} className={className} title={title} onClick={onClick} {...rest}>{children}</a>
  ),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/templates',
  useSearchParams: () => new URLSearchParams('size=50'),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ accounts: [{ id: 'account-1', name: '本店' }], selectedAccountId: 'account-1', loading: false }),
}))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => role.value,
  canManageRole: (r: string | null | undefined) => r === 'owner' || r === 'admin',
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => narrow.value }))
vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {
    status = 0
  },
  fetchApi: vi.fn(),
  api: {
    templates: { list: listTemplates, get: getTemplate, usages: vi.fn(), delete: vi.fn() },
    friendFields: { list: () => Promise.resolve({ success: true, data: [] }) },
    commonVars: { list: () => Promise.resolve({ success: true, data: [] }) },
    broadcastMessageAssets: { list: async () => ({ success: true, data: [] }), folders: { list: async () => ({ success: true, data: [] }) }, counts: () => Promise.resolve({ success: true, data: { card_message: 0 } }) },
    folders: { list: () => Promise.resolve({ success: true, data: [], unfiledCount: 0 }) },
  },
}))

import TemplatesListV8 from './list'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const base = {
  accountId: 'account-1',
  category: '',
  folderId: null,
  question: null,
  questionStatus: 'published',
  tapCount: 0,
  usageCount: 0,
  monthlySendCount: 0,
  totalSendCount: 0,
  publishedAt: '2026-08-01T00:00:00.000Z',
  createdAt: '2026-08-01T00:00:00.000Z',
  updatedAt: '2026-08-22T00:00:00.000Z',
}
const row = (id: string, messageType: string, messageContent: string, extra: Record<string, unknown> = {}) => ({
  ...base,
  id,
  name: `テンプレート${id}`,
  messageType,
  messageContent,
  ...extra,
})

async function renderList() {
  await act(async () => {
    render(<TemplatesListV8 />)
  })
  await act(async () => {
    await Promise.resolve()
  })
}

beforeEach(() => {
  flushListUrlState()
  document.documentElement.dataset.theme = 'v8'
  window.history.replaceState(null, '', '/templates?size=50')
  narrow.value = false
  role.value = verifiedStaffRole('owner')
  getTemplate.mockResolvedValue({ success: false, error: 'not_found' })
})

afterEach(() => {
  cleanup()
  verifiedStaffRole(null)
  flushListUrlState()
  vi.clearAllMocks()
})

describe('テンプレート一覧の列構成と右パネルの実物スマホプレビュー', () => {
  it('表に「LINEでの見え方」の列がなく、テンプレート列に名前と1行の抜粋（title 付き）を表示する', async () => {
    listTemplates.mockResolvedValue({
      success: true,
      data: [
        row('text', 'text', '公開した本文', {
          name: '【見本】コースの予約確認',
          draftMessageContent: '{{name}}さま、{{var.course_name}}のご予約ありがとうございます。',
          hasDraft: true,
        }),
        row('image', 'image', '{"originalContentUrl":"https://example.com/a.jpg","previewImageUrl":"https://example.com/s.jpg"}'),
        row('flex', 'flex', '{"type":"flex","altText":"秋の新メニュー","contents":{"type":"bubble"}}'),
        row('carousel', 'carousel', '[{"title":"A"},{"title":"B"}]'),
        row('broken', 'flex', '{"type":'),
      ],
    })
    await renderList()
    expect(screen.queryByRole('columnheader', { name: 'LINEでの見え方' })).toBeNull()
    expect(screen.queryByRole('columnheader', { name: '種類' })).toBeNull()
    expect(document.querySelector('[data-line-bubble-thumb]')).toBeNull()

    const textRow = document.querySelector('tr[data-row-id="text"]')!
    const textLink = within(textRow as HTMLElement).getByRole('link', { name: '【見本】コースの予約確認' })
    expect(textLink.getAttribute('title')).toBe('【見本】コースの予約確認（種類：テキスト）')
    expect(textLink.getAttribute('aria-description')).toBe('種類：テキスト')
    const excerpt = textRow.querySelector('[data-list-name-description]')!
    expect(excerpt.textContent).toBe('見本 花子さま、おまかせコースのご予約ありがとうございます。')
    expect(excerpt.getAttribute('title')).toBe('見本 花子さま、おまかせコースのご予約ありがとうございます。')

    expect(document.querySelector('tr[data-row-id="image"] [data-list-name-description]')?.textContent).toBe('画像 1枚')
    expect(document.querySelector('tr[data-row-id="flex"] [data-list-name-description]')?.textContent).toBe('カード：秋の新メニュー')
    expect(document.querySelector('tr[data-row-id="broken"] [data-list-name-description]')?.textContent).toBe('カード（内容を読み取れません）')
    expect(screen.getByRole('button', { name: 'テンプレート「テンプレートbroken」の操作' })).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: /^カルーセル/ })) })
    const carouselName = await screen.findByRole('link', { name: 'テンプレートcarousel' })
    const carouselExcerpt = carouselName.closest('tr')!.querySelector('[data-list-name-description]')!
    expect(carouselExcerpt.textContent).toBe('A（2枚）')
    expect(carouselExcerpt.getAttribute('title')).toBe('A（2枚）')
  })

  it('見本の行を押すと右の欄が開いて実物のスマホ枠に差し込み済みの見え方が出て、名前リンクは編集画面を指す', async () => {
    const sampleRow = row('sample-1', 'text', '{{name}}さま、{{var.course_name}}のご予約を承りました。', {
      name: '【見本】コースの予約確認',
    })
    listTemplates.mockResolvedValue({ success: true, data: [sampleRow] })
    getTemplate.mockResolvedValue({
      success: true,
      data: { ...sampleRow, publishedVersion: 1, draftRevision: 1, hasDraft: false, usedBy: { autoReplies: [], automations: [], scenarioSteps: [], reminderSteps: [], richMenuAreas: [], trackedLinks: [], broadcasts: [] } },
    })
    await renderList()

    const tr = document.querySelector('tr[data-row-id="sample-1"]')!
    const nameLink = within(tr as HTMLElement).getByRole('link', { name: '【見本】コースの予約確認' })
    expect(within(tr as HTMLElement).queryByText('見本', { exact: true })).toBeNull()
    const editUrl = new URL(nameLink.getAttribute('href') ?? '', 'https://example.test')
    expect(editUrl.pathname).toBe('/templates/edit')
    expect(editUrl.searchParams.get('id')).toBe('sample-1')

    await act(async () => {
      fireEvent.click(tr)
    })
    const panel = await screen.findByRole('dialog')
    expect(within(panel).getByRole('region', { name: 'LINEでの見え方' })).toBeTruthy()
    expect(panel.querySelector('[data-line-preview-part="device-frame"]')).toBeTruthy()
    expect(panel.querySelector('[data-line-preview-part="talk"]')?.textContent).toContain('見本 花子さま、おまかせコースのご予約を承りました。')
    expect(panel.textContent).not.toContain('{{name}}')
    expect(panel.textContent).not.toContain('{{var.course_name}}')
  })

  it('複数通の公開版から1通の下書きへ減らした行は、右のスマホにも下書きを表示する', async () => {
    const draftRow = row('draft-single', 'text', '古い公開本文', {
      name: '予約のご案内',
      hasDraft: true,
      draftMessageContent: '{{name}}さま、新しい1通の下書きです。',
      messageBubbles: [
        { id: 'pub-1', type: 'text', content: { text: '古い1通目' } },
        { id: 'pub-2', type: 'text', content: { text: '古い2通目' } },
      ],
      draftMessageBubbles: null,
    })
    listTemplates.mockResolvedValue({ success: true, data: [draftRow] })
    getTemplate.mockResolvedValue({
      success: true,
      data: {
        ...draftRow,
        publishedVersion: 1,
        draftRevision: 2,
        usedBy: { autoReplies: [], automations: [], scenarioSteps: [], reminderSteps: [], richMenuAreas: [], trackedLinks: [], broadcasts: [] },
      },
    })
    await renderList()
    await act(async () => {
      fireEvent.click(document.querySelector('tr[data-row-id="draft-single"]')!)
    })
    const panel = await screen.findByRole('dialog')
    const talk = panel.querySelector('[data-line-preview-part="talk"]')?.textContent ?? ''
    expect(talk).toContain('見本 花子さま、新しい1通の下書きです。')
    expect(talk).not.toContain('古い1通目')
  })

  it('閲覧のみの権限では名前リンクが詳細画面を指す', async () => {
    role.value = verifiedStaffRole('staff')
    listTemplates.mockResolvedValue({
      success: true,
      data: [row('sample-ro', 'text', '本文です', { name: '【見本】ごあいさつ' })],
    })
    await renderList()
    const link = screen.getByRole('link', { name: '【見本】ごあいさつ' })
    const detailUrl = new URL(link.getAttribute('href') ?? '', 'https://example.test')
    expect(detailUrl.pathname).toBe('/templates/detail')
    expect(detailUrl.searchParams.get('id')).toBe('sample-ro')
  })

  it('質問とカルーセルの名前リンクはそれぞれの編集画面を指す', async () => {
    listTemplates.mockResolvedValue({
      success: true,
      data: [
        row('car-1', 'carousel', '[{"title":"A"}]', { name: '【見本】商品紹介' }),
        row('q-1', 'flex', '{}', { name: '【見本】好みアンケート', question: { text: '目的は？', tapMode: 'single', choices: [{ label: 'A', behavior: 'none' }] } }),
      ],
    })
    await renderList()
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: /^カルーセル/ })) })
    const carouselLink = await screen.findByRole('link', { name: '【見本】商品紹介' })
    const carouselUrl = new URL(carouselLink.getAttribute('href') ?? '', 'https://example.test')
    expect(carouselUrl.pathname).toBe('/templates/carousel')
    expect(carouselUrl.searchParams.get('id')).toBe('car-1')
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: /^質問/ }))
    })
    const questionUrl = new URL(screen.getByRole('link', { name: '【見本】好みアンケート' }).getAttribute('href') ?? '', 'https://example.test')
    expect(questionUrl.pathname).toBe('/templates/questions/new')
    expect(questionUrl.searchParams.get('id')).toBe('q-1')
  })

  it('閲覧のみの人も専用タブのカルーセルを読めるが、編集へは進めない', async () => {
    role.value = verifiedStaffRole('staff')
    listTemplates.mockResolvedValue({ success: true, data: [row('read-carousel', 'carousel', '[{"title":"読むカード"}]')] })
    await renderList()
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: /^カルーセル/ })) })
    const link = await screen.findByRole('link', { name: 'テンプレートread-carousel' })
    const destination = new URL(link.getAttribute('href') ?? '', 'https://example.test')
    expect(destination.pathname).toBe('/templates/detail')
    expect(destination.searchParams.get('id')).toBe('read-carousel')
    expect(screen.queryByRole('button', { name: 'テンプレートread-carouselの操作' })).toBeNull()
  })

  it('狭い幅でも「LINEでの見え方」の列を出さず、種類の列と名前・抜粋を表示する', async () => {
    narrow.value = true
    listTemplates.mockResolvedValue({ success: true, data: [row('text', 'text', '本文')] })
    await renderList()
    expect(screen.queryByRole('columnheader', { name: 'LINEでの見え方' })).toBeNull()
    expect(screen.getByRole('columnheader', { name: '種類' })).toBeTruthy()
    expect(screen.getByLabelText('種類：テキスト')).toBeTruthy()
    expect(screen.getByText('テンプレートtext')).toBeTruthy()
    expect(document.querySelector('tr[data-row-id="text"] [data-list-name-description]')?.textContent).toBe('本文')
  })
})
