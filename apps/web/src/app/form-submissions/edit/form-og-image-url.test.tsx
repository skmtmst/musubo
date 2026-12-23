import { querySupplementaryPageAction } from '@/test-utils/page-action'
// @vitest-environment happy-dom
/*
 * カードの画像URLが https だけを受け付けるかの試験（FORM-18 / #1061）。
 *
 * 欄には「https で始まるURLだけ使えます」と書いてあるのに、
 * http:// のURLが保存できて残っていた。見る筋書き:
 *   1. http:// を入れると、その場で理由が出る（入力は消さない）。
 *   2. そのまま「下書きを保存」を押しても送らず、理由を出す。
 *   3. https:// に直すと保存でき、trim したURLが送られる。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiForm } from '@/lib/api'

const navigation = vi.hoisted(() => ({
  pathname: '/form-submissions/edit',
  query: 'id=form-1&tab=design',
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  refresh: vi.fn(),
}))

vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => navigation,
  usePathname: () => navigation.pathname,
  useSearchParams: () => new URLSearchParams(navigation.query),
  useParams: () => ({}),
}))

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    accounts: [{ id: 'acc-1', name: 'テスト店' }],
    selectedAccountId: 'acc-1',
    selectedAccount: { id: 'acc-1', name: 'テスト店' },
    loading: false,
    error: '',
    selectAccount: () => {},
    reloadAccounts: async () => {},
    canManage: true,
    role: 'admin',
  }),
}))

const formsGet = vi.hoisted(() => vi.fn())
const formsUpdate = vi.hoisted(() => vi.fn())
const emptyList = vi.hoisted(() => async () => ({ success: true, data: [] as never[] }))

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    // ページは参照一覧を素の fetchApi で取る。通信が要ると試験が環境へ
    // 依存するので、ここで空の一覧を返す。
    fetchApi: vi.fn(async () => ({ success: true, data: [] })),
    api: {
      ...actual.api,
      // 「予約を入れる」欄のメニュー・担当読み。予約を使わない店では空。
      // 素通しすると実通信で試験が環境へ依存するので、ここで空を返す。
      bookingApi: {
        ...actual.bookingApi,
        listMenus: async () => ({ menus: [] }),
        listMenuStaff: async () => ({ staff: [] }),
      },
      forms: {
        ...actual.api.forms,
        get: formsGet,
        update: formsUpdate,
        publish: vi.fn(async () => ({ success: true, data: { id: 'v1' } })),
        submitCount: vi.fn(async () => ({ success: true, data: { count: 0 } })),
      },
      tags: { list: emptyList },
      friendFields: { list: emptyList },
      scenarios: { ...actual.api.scenarios, list: emptyList },
      reminders: { ...actual.api.reminders, list: emptyList },
      templates: { ...actual.api.templates, list: emptyList },
      formsShared: {
        options: vi.fn(async () => ({
          success: true,
          data: { userAttributes: [], tags: [], triggerScenarios: [], formRefs: [] },
        })),
      },
      publicFormSettings: { get: vi.fn(async () => ({ success: false })) },
      accounts: { list: emptyList },
      auth: { check: vi.fn(async () => ({ success: true })) },
    },
  }
})

// api.ts は読み込み時に NEXT_PUBLIC_API_URL を要求する。ページの
// import より先に立てておく（vi.hoisted は import より先に評価される）。
vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

import { emptyLayout } from '@line-crm/shared'
import EditFormPage from './page'
import { OG_IMAGE_URL_ERROR } from './form-validate'

const fixtureLayout = (() => {
  const layout = emptyLayout()
  layout.sections[0].name = 'ページ1'
  layout.sections[0].blocks = [
    { id: 'b1', kind: 'heading', text: 'アンケート' },
    { id: 'b2', kind: 'input', type: 'text', name: 'memo', label: 'ひとこと', required: false },
    { id: 'b3', kind: 'button', label: '送信する', url: '' },
  ] as never
  return layout
})()

const apiFormData = {
  id: 'form-1',
  lineAccountId: 'acc-1',
  name: '読み込んだフォーム名',
  description: '',
  isActive: 0,
  onSubmitTagId: null,
  layout: fixtureLayout,
  ogTitle: null,
  ogDescription: null,
  ogImageUrl: null,
  contentRevision: 1,
  publicSlug: 'form-1',
  urlKey: null,
  expiresAt: null,
  maxSubmissions: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.history.replaceState(null, '', '/form-submissions/edit?id=form-1&tab=design')
  navigation.query = 'id=form-1&tab=design'
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  formsGet.mockReset()
  formsUpdate.mockReset()
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
})

async function show(over: Partial<ApiForm> = {}) {
  formsGet.mockResolvedValue({ success: true, data: { ...apiFormData, ...over } })
  await act(async () => { root.render(<EditFormPage />) })
  await act(async () => {
    for (let step = 0; step < 10; step += 1) await Promise.resolve()
  })
  const linkAppearance = ([...host.querySelectorAll('button')].find((button) => button.textContent?.includes('リンクの見え方：')) ?? querySupplementaryPageAction('リンクの見え方：'))!
  await act(async () => linkAppearance.click())
}

/** 画像の枠。URL を手で入れる欄は無く、保存済みの値は画像として出る。 */
function ogFrame(): HTMLElement {
  const frame = document.body.querySelector<HTMLElement>('#fe-og-image')
  expect(frame, 'カードの画像の枠がある').toBeTruthy()
  return frame!
}

async function clickSave() {
  const close = ([...document.body.querySelectorAll('button')].find((button) => button.textContent?.trim() === '閉じる') ?? querySupplementaryPageAction('閉じる'))!
  await act(async () => close.click())
  const button = ([...host.querySelectorAll('button')].find((b) => b.textContent === '下書きを保存' && !b.disabled) ?? querySupplementaryPageAction('下書きを保存'))
  expect(button, '「下書きを保存」がある').toBeTruthy()
  await act(async () => {
    button!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    for (let step = 0; step < 10; step += 1) await Promise.resolve()
  })
}

describe('カードの画像URLは https だけ（FORM-18）', () => {
  it('URL を手で入れる口は無い', async () => {
    await show()
    expect(document.body.querySelector('input#fe-og-image')).toBeNull()
    expect([...document.body.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'URL で入れる')).toBe(false)
  })

  it('保存済みが http:// のときは理由が出て、画像はそのまま残る', async () => {
    await show({ ogImageUrl: 'http://example.com/og.png' })
    expect(ogFrame().querySelector('img')?.getAttribute('src')).toBe('http://example.com/og.png')
    expect(document.body.textContent).toContain(OG_IMAGE_URL_ERROR)
  })

  it('http:// のままでは保存を送らず、理由を出す', async () => {
    await show({ ogImageUrl: 'http://example.com/og.png' })
    await clickSave()
    expect(formsUpdate).not.toHaveBeenCalled()
    // 値は消えない。画像を選び直してもう一度保存できる。
    const linkAppearance = ([...host.querySelectorAll('button')].find((button) => button.textContent?.includes('リンクの見え方：')) ?? querySupplementaryPageAction('リンクの見え方：'))!
    await act(async () => linkAppearance.click())
    expect(document.body.textContent).toContain(OG_IMAGE_URL_ERROR)
    expect(ogFrame().querySelector('img')?.getAttribute('src')).toBe('http://example.com/og.png')
  })

  it('https:// の画像は理由を出さない', async () => {
    await show({ ogImageUrl: 'https://cdn.example.com/og.png' })
    expect(ogFrame().querySelector('img')?.getAttribute('src')).toBe('https://cdn.example.com/og.png')
    expect(document.body.textContent).not.toContain(OG_IMAGE_URL_ERROR)
  })

  it('画像を消すと「設定しない」として保存できる', async () => {
    formsUpdate.mockResolvedValue({ success: true, data: { contentRevision: 2 } })
    await show({ ogImageUrl: 'https://cdn.example.com/og.png' })
    const remove = [...ogFrame().querySelectorAll('button')].find((button) => button.textContent === '削除する')!
    await act(async () => remove.click())
    await clickSave()
    expect(formsUpdate).toHaveBeenCalledTimes(1)
    expect(formsUpdate.mock.calls[0][2]).toMatchObject({ ogImageUrl: null })
  })
})
