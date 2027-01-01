// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'

const state = vi.hoisted(() => ({
  account: 'account-a' as string | null,
  role: 'owner' as string | null,
  pathname: '/templates',
  search: '',
  push: vi.fn(),
  replace: vi.fn(),
  templateFolders: vi.fn(),
  assetFolders: vi.fn(),
  templatesList: vi.fn(),
  assetsList: vi.fn(),
  examples: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, ...rest }: { children: React.ReactNode; href: string; prefetch?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: state.push,
    replace: state.replace,
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(state.search),
  usePathname: () => state.pathname,
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: state.account,
    selectedAccount: { id: state.account ?? 'account-a', name: '渋谷本店', liffId: 'liff-1' },
    accounts: [
      { id: 'account-a', name: '渋谷本店', liffId: 'liff-1' },
      { id: 'account-b', name: '新宿店', liffId: 'liff-2' },
    ],
    loading: false,
  }),
}))

vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: () => ({ status: 'ready', data: { style: 'restaurant', styleSelected: true, version: 1 }, stale: false, reload: vi.fn() }),
}))

vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))

vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => {
  const actual = await importOriginal()
  return { ...actual, useStaffRole: () => state.role }
})

vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ status: 'ready', enabled: () => true }),
}))
vi.mock('@/lib/use-insert-token-names', () => ({
  useInsertTokenNames: () => ({}),
}))
vi.mock('@/components/auto-replies/inline-action-list', async (importOriginal: () => Promise<Record<string, unknown>>) => ({
  ...(await importOriginal()),
  useActionOptions: () => ({
    tags: [],
    fields: [],
    marks: [],
    scenarios: [],
    vars: [],
    templates: [],
    reminders: [],
    events: [],
    notificationRules: [],
  }),
}))
vi.mock('@/components/shared/use-tap-action-sources', () => ({
  useTapActionSources: () => ({ form: [], booking: [], visit_stamp: [] }),
}))
vi.mock('./examples', async (importOriginal: () => Promise<typeof import('./examples')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    loadTemplateExamples: (...args: unknown[]) => state.examples(...args),
  }
})

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      templates: {
        ...actual.api.templates,
        list: state.templatesList,
      },
      broadcastMessageAssets: {
        ...actual.api.broadcastMessageAssets,
        list: state.assetsList,
        folders: {
          ...actual.api.broadcastMessageAssets.folders,
          list: state.assetFolders,
        },
      },
      folders: {
        ...actual.api.folders,
        list: state.templateFolders,
      },
      tags: { ...actual.api.tags, list: async () => ({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: async () => ({ success: true, data: [] }) },
      friendFields: { list: async () => ({ success: true, data: [] }) },
      commonVars: { list: async () => ({ success: true, data: [] }) },
    },
  }
})

import TemplatesListV8 from './list'
import CouponsListV8 from '../coupons/list'
import TemplateEditV8 from '../template-edit/edit'
import CarouselV8 from './carousel'
import QuestionNewV8 from './question-new'
import CouponEditPage from '@/app/coupons/edit/page'

function setLocation(url: string) {
  const parsed = new URL(url, 'http://localhost')
  state.pathname = parsed.pathname
  state.search = parsed.search.replace(/^\?/, '')
  window.history.replaceState(null, '', url)
}

beforeEach(() => {
  document.documentElement.setAttribute('data-theme', 'v8')
  state.account = 'account-a'
  state.role = verifiedStaffRole('owner')
  state.push.mockReset()
  state.replace.mockReset()
  state.templatesList.mockReset().mockResolvedValue({ success: true, data: [] })
  state.assetsList.mockReset().mockResolvedValue({ success: true, data: [] })
  state.templateFolders.mockReset().mockImplementation(async (_kind: string, accountId?: string) => ({
    success: true,
    data: accountId === 'account-b'
      ? [{ id: 'tpl-b-1', kind: 'template', name: '予約案内', itemCount: 0 }]
      : [{ id: 'tpl-fol-1', kind: 'template', name: '予約案内', itemCount: 0 }],
  }))
  state.assetFolders.mockReset().mockImplementation(async (accountId?: string) => ({
    success: true,
    data: accountId === 'account-b'
      ? [{ id: 'asset-b-1', name: '予約案内' }]
      : [{ id: 'asset-fol-9', name: '予約案内' }],
  }))
  state.examples.mockReset().mockResolvedValue([
    { id: 'ex-welcome', name: '予約確認の見本', body: 'ご予約ありがとうございます。', source: 'common' },
  ])
  setLocation('/templates')
})

afterEach(() => {
  cleanup()
  forgetStaffIdentity()
  document.documentElement.removeAttribute('data-theme')
  window.history.replaceState(null, '', '/')
})

describe('店の一覧で選んだフォルダの作成画面への引き継ぎ（全種類）', () => {
  it('テンプレート一覧でフォルダを選んでいるとき、作るボタン・種類を選ぶ窓・見本から作るのすべてにフォルダを引き継ぐ', async () => {
    setLocation('/templates?folder=tpl-fol-1')
    render(<TemplatesListV8 />)

    await waitFor(() => expect(state.templateFolders).toHaveBeenCalled())
    const createLinks = await screen.findAllByRole('link', { name: /メッセージを作る/ })
    expect(createLinks[0].getAttribute('href')).toContain('folder=tpl-fol-1')
    expect(createLinks[0].getAttribute('href')).toContain(encodeURIComponent('予約案内'))

    fireEvent.click(screen.getByRole('button', { name: '種類を選んで作る' }))
    const dialog = await screen.findByRole('dialog', { name: 'どの種類を作りますか' })

    for (const [title, expectedBase] of [
      ['メッセージ', '/templates/edit?'],
      ['カルーセル', '/templates/carousel?'],
      ['リッチメッセージ', '/templates/edit?kind=rich_message'],
      ['リッチビデオ', '/templates/edit?kind=rich_video'],
      ['質問', '/templates/questions/new?'],
      ['リサーチ', '/templates/edit?kind=research'],
    ] as const) {
      state.push.mockReset()
      fireEvent.click(within(dialog).getByText(title).closest('button, a') as HTMLElement)
      if (state.push.mock.calls.length > 0) {
        const pushed = String(state.push.mock.calls[0][0])
        expect(pushed).toContain(expectedBase)
        expect(pushed).toContain('folder=tpl-fol-1')
      }
      if (!screen.queryByRole('dialog', { name: 'どの種類を作りますか' })) {
        fireEvent.click(screen.getByRole('button', { name: '種類を選んで作る' }))
        await screen.findByRole('dialog', { name: 'どの種類を作りますか' })
      }
    }

    const reopened = screen.getByRole('dialog', { name: 'どの種類を作りますか' })
    state.push.mockReset()
    fireEvent.click(within(reopened).getByRole('button', { name: /見本を選ぶ/ }))
    const exampleDialog = await screen.findByRole('dialog', { name: '見本を選ぶ' })
    fireEvent.click(await within(exampleDialog).findByRole('radio', { name: /予約確認の見本/ }))
    fireEvent.click(within(exampleDialog).getByRole('button', { name: 'この見本で作る' }))
    expect(String(state.push.mock.calls[0][0])).toContain('example=ex-welcome')
    expect(String(state.push.mock.calls[0][0])).toContain('folder=tpl-fol-1')
  })

  it('リッチメッセージ・カルーセル・リサーチ・クーポンの一覧でも選択中のフォルダを作る画面のリンクへ引き継ぐ', async () => {
    for (const [tabUrl, kindLabel, expectedFolderParam] of [
      ['/templates?tab=rich_message', 'リッチメッセージを作る', 'folder=asset-fol-9'],
      ['/templates?tab=card_message', 'カルーセルを作る', 'folder=tpl-fol-1'],
      ['/templates?tab=research', 'リサーチを作る', 'folder=asset-fol-9'],
    ] as const) {
      setLocation(tabUrl)
      const view = render(<TemplatesListV8 />)
      const folderButton = await screen.findByRole('button', { name: /予約案内/ })
      fireEvent.click(folderButton)
      const links = screen.getAllByRole('link', { name: new RegExp(kindLabel) })
      expect(links[0].getAttribute('href')).toContain(expectedFolderParam)
      view.unmount()
    }

    setLocation('/coupons')
    render(<CouponsListV8 />)
    fireEvent.click(await screen.findByRole('button', { name: /予約案内/ }))
    const couponLinks = screen.getAllByRole('link', { name: /クーポンを作る/ })
    expect(couponLinks[0].getAttribute('href')).toContain('folder=asset-fol-9')
  })

  it.each([
    ['メッセージ', '/templates/edit?folder=tpl-fol-1&folderName=%E4%BA%88%E7%B4%84%E6%A1%88%E5%86%85', () => <TemplateEditV8 />],
    ['見本から作る', '/templates/edit?example=ex-welcome&folder=tpl-fol-1&folderName=%E4%BA%88%E7%B4%84%E6%A1%88%E5%86%85', () => <TemplateEditV8 />],
    ['リッチビデオ', '/templates/edit?kind=rich_video&folder=tpl-fol-1&folderName=%E4%BA%88%E7%B4%84%E6%A1%88%E5%86%85', () => <TemplateEditV8 />],
    ['リッチメッセージ（種類またぎ同名解決）', '/templates/edit?kind=rich_message&folder=tpl-fol-1&folderName=%E4%BA%88%E7%B4%84%E6%A1%88%E5%86%85', () => <TemplateEditV8 />],
    ['リサーチ（種類またぎ同名解決）', '/templates/edit?kind=research&folder=tpl-fol-1&folderName=%E4%BA%88%E7%B4%84%E6%A1%88%E5%86%85', () => <TemplateEditV8 />],
    ['カルーセル', '/templates/carousel?folder=tpl-fol-1&folderName=%E4%BA%88%E7%B4%84%E6%A1%88%E5%86%85', () => <CarouselV8 />],
    ['質問', '/templates/questions/new?folder=tpl-fol-1&folderName=%E4%BA%88%E7%B4%84%E6%A1%88%E5%86%85', () => <QuestionNewV8 />],
    ['クーポン', '/coupons/edit?folder=asset-fol-9&folderName=%E4%BA%88%E7%B4%84%E6%A1%88%E5%86%85', () => <CouponEditPage />],
  ] as const)('%sの作成画面で引き継いだフォルダが初期選択され、アカウントを切り替えると未分類へ戻る', async (label, url, renderPage) => {
    setLocation(url)
    const view = render(renderPage())

    await waitFor(() => {
      const folderBtn = screen.getByRole('button', { name: 'フォルダ' }) as HTMLButtonElement
      expect(folderBtn.disabled).toBe(false)
      expect(folderBtn.textContent).toContain('予約案内')
    })

    if (label === '見本から作る') {
      await waitFor(() => expect((screen.getByLabelText('テンプレート名') as HTMLInputElement).value).toBe('予約確認の見本'))
    }

    // 店を別アカウントに切り替えると、前の店のフォルダ選択を持ち越さない
    state.account = 'account-b'
    await act(async () => {
      view.rerender(renderPage())
    })

    await waitFor(() => {
      const folderBtn = screen.getByRole('button', { name: 'フォルダ' }) as HTMLButtonElement
      expect(folderBtn.disabled).toBe(false)
      expect(folderBtn.textContent).toContain('未分類')
    })
  })
})
