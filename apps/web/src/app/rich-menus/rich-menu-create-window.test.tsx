// @vitest-environment happy-dom
/*
 * リッチメニューを作る・直す手順は、一覧とは別の画面（1ページ）で出す。窓（一覧の上に開く role="dialog"）にしない。
 * - /rich-menus/new は作る画面だけ。一覧を下に置かない
 * - 作る型の1ページ：板の頭に段の印、右の列に見え方（①は「公開前に見ておくところ」も）、ページの一番下に下の帯
 * - 下の帯は［キャンセル］（行き先は一覧）・［下書きを保存］・［次へ］
 * - /rich-menus/edit?id=…&step=… も同じ1ページで直す。詳細も一覧も下に置かない
 * - step が無ければ詳細だけを出す
 * - 閲覧のみの人には、作る画面の形のまま閲覧のみの帯を出す（一覧へ差し替えない）
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StaffMember } from '@line-crm/shared'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const seen = vi.hoisted(() => ({ search: '', detail: [] as Array<Record<string, unknown>> }))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(seen.search),
  usePathname: () => window.location.pathname,
}))
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '見本 店舗' }, accounts: [{ id: 'acc-1', name: '見本 店舗' }], loading: false }),
}))
/* 下に置かれていないことを見るための目印。一覧・詳細の中身は、それぞれの試験が見る。 */
vi.mock('@/v8/rich-menus/list', () => ({ default: () => <div data-testid="list">一覧</div> }))
vi.mock('@/v8/rich-menu-edit/detail', () => ({
  default: (props: Record<string, unknown>) => { seen.detail.push(props); return <div data-testid="detail">詳細</div> },
}))

import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import NewRichMenuPage from './new/page'
import RichMenuEditPage from './edit/page'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const GROUP = {
  id: 'rmg-x', accountId: 'acc-1', name: '見本 メニュー', chatBarText: 'メニュー', size: 'large',
  isDefaultForAll: false, status: 'draft', targetingPriority: 1, targetingEnabled: false, targetingCondition: null,
  folderId: null, displayOrder: 1, version: 1, publishingGeneration: 0, defaultPageId: 'p-top',
  pages: [{
    id: 'p-top', orderIndex: 0, name: 'トップ', aliasId: 'a-top', lineRichmenuId: null, imageR2Key: null, imageContentType: null,
    areas: [{
      id: 'a-1', boundsX: 0, boundsY: 0, boundsWidth: 2500, boundsHeight: 1686, actionType: 'uri', actionData: { uri: 'https://example.com/' },
      intent: 'url', label: '予約する', tagIds: [], scoreChange: null, templateId: null, formId: null, trackedLinkId: null,
    }],
  }],
}

let host: HTMLDivElement
let root: Root

function stubFetch() {
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    const { pathname } = new URL(String(url), 'http://localhost')
    const data = pathname === '/api/rich-menu-groups/rmg-x' ? GROUP
      : pathname === '/api/rich-menu-groups' ? { items: [], total: 0, page: 1, limit: 200 }
        : []
    return { ok: true, status: 200, json: async () => ({ success: true, data }) }
  }))
}

async function settle() {
  for (let i = 0; i < 12; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

async function open(path: string, node: React.ReactNode) {
  window.history.replaceState(null, '', path)
  seen.search = path.split('?')[1] ?? ''
  await act(async () => { root.render(node) })
  await settle()
}

/** 窓にせず、一覧・詳細を下に置かず、作る型の1ページで出していること。 */
function expectOnePage() {
  expect(document.querySelector('[role="dialog"]'), '窓で出さない').toBeNull()
  expect(document.querySelector('[data-create-dialog]'), '窓の型を使わない').toBeNull()
  expect(document.querySelector('[data-testid="list"]'), '一覧を下に置かない').toBeNull()
  expect(document.querySelector('[data-testid="detail"]'), '詳細を下に置かない').toBeNull()
  const frames = host.querySelectorAll('[data-page-template="create"]')
  expect(frames, '作る型の1ページ').toHaveLength(1)
  const frame = frames[0] as HTMLElement
  expect(frame.querySelector('[data-template-region="heading"] [data-template-region="steps"] nav[aria-label="リッチメニューを作る手順"]'), '段の印は板の頭').not.toBeNull()
  const preview = frame.querySelector('[data-template-region="preview"]') as HTMLElement | null
  expect(preview, '右の列').not.toBeNull()
  const footer = frame.querySelector('[data-template-region="footer"]') as HTMLElement | null
  expect(footer, 'ページの一番下の帯').not.toBeNull()
  return { frame, preview: preview!, footer: footer! }
}

function currentStep(frame: HTMLElement) {
  return frame.querySelector('nav[aria-label="リッチメニューを作る手順"] [aria-current="step"]')?.textContent ?? ''
}

beforeEach(() => {
  forgetStaffIdentity()
  rememberStaffIdentity({ id: 'owner-1', role: 'owner' } as StaffMember)
  document.documentElement.dataset.theme = 'v8'
  seen.detail.length = 0
  stubFetch()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  forgetStaffIdentity()
  delete document.documentElement.dataset.theme
  window.history.replaceState(null, '', '/rich-menus')
  seen.search = ''
  vi.unstubAllGlobals()
})

describe('リッチメニューを作る・直す手順は別の画面（1ページ）で出す', () => {
  it('/rich-menus/new は作る画面だけを1ページで出し、下の帯は［キャンセル］［下書きを保存］［次へ］', async () => {
    await open('/rich-menus/new', <NewRichMenuPage />)
    const { frame, preview, footer } = expectOnePage()
    expect(currentStep(frame)).toContain('形と画像')
    expect(frame.querySelector('#rm-name'), '入力欄はページの中').not.toBeNull()
    expect(within(preview).getByText('公開前に見ておくところ')).toBeTruthy()
    expect(within(footer).getByRole('link', { name: 'キャンセル' }).getAttribute('href')).toBe('/rich-menus')
    expect(within(footer).getByRole('button', { name: '下書きを保存' })).toBeTruthy()
    expect(within(footer).getByRole('button', { name: /^次へ：ボタンの動き/ })).toBeTruthy()
  })

  it('/rich-menus/edit?id=…&step=… は、同じ1ページで指定の段から直す', async () => {
    await open('/rich-menus/edit?id=rmg-x&step=buttons', <RichMenuEditPage />)
    const { frame, footer } = expectOnePage()
    expect(currentStep(frame)).toContain('ボタンの動き')
    expect(within(footer).getByRole('link', { name: 'キャンセル' }).getAttribute('href')).toBe('/rich-menus')
    expect(seen.detail, '詳細を描かない').toHaveLength(0)
  })

  it('step が無ければ詳細だけを出す（作る画面は出さない）', async () => {
    await open('/rich-menus/edit?id=rmg-x', <RichMenuEditPage />)
    expect(host.querySelector('[data-testid="detail"]')).not.toBeNull()
    expect(host.querySelector('[data-page-template="create"]')).toBeNull()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(seen.detail.at(-1)).toEqual({ groupId: 'rmg-x' })
  })

  it('閲覧のみの人には、作る画面の形のまま閲覧のみの帯を出す（一覧へ差し替えない）', async () => {
    forgetStaffIdentity()
    rememberStaffIdentity({ id: 'viewer-1', role: 'owner', readOnly: true } as StaffMember)
    await open('/rich-menus/new', <NewRichMenuPage />)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.querySelector('[data-testid="list"]')).toBeNull()
    const frame = host.querySelector('[data-page-template="create"]') as HTMLElement | null
    expect(frame).not.toBeNull()
    expect(frame!.textContent).toContain('閲覧のみ')
    expect(frame!.querySelector('#rm-name'), '閲覧のみでは入力欄を出さない').toBeNull()
  })
})
