// @vitest-environment happy-dom
/*
 * R23横展開: 友だち追加URL作成の候補は、いま選んでいるアカウントのものだけ。
 * 本物のReactで動かして見る。
 * - タグ・シナリオ・テンプレート・タグフォルダの取得に選択accountが付く
 * - アカウントを切り替えたら、前の候補にしかない選択を外して知らせる
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, waitFor, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  tagsList: vi.fn(),
  scenariosList: vi.fn(),
  poolsList: vi.fn(),
  templatesList: vi.fn(),
  tagGroupsList: vi.fn(),
  genresList: vi.fn(),
  createRoute: vi.fn(),
}))

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcastMessageAssets: { ...actual.api.broadcastMessageAssets, list: async () => ({ success: true, data: [] }) },
      tags: { ...actual.api.tags, list: api.tagsList },
      scenarios: { ...actual.api.scenarios, list: api.scenariosList },
      pools: { ...actual.api.pools, list: api.poolsList },
      templates: { ...actual.api.templates, list: api.templatesList },
      tagGroups: { ...actual.api.tagGroups, list: api.tagGroupsList },
      entryRouteGenres: { ...actual.api.entryRouteGenres, list: api.genresList },
      entryRoutes: { ...actual.api.entryRoutes, create: api.createRoute },
    },
  }
})

vi.mock('@/lib/pools-availability', () => ({
  isPoolsFeatureAvailable: () => Promise.resolve(false),
}))

vi.mock('@/lib/qr-image', () => ({
  qrToDataURL: () => Promise.resolve(''),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...rest }, children),
}))

vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
}))

/** アカウント選択を外から変えられるよう、module変数で持つ。 */
const fixture = vi.hoisted(() => ({ accountId: 'account-1' as string | null }))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: fixture.accountId,
    selectedAccount: fixture.accountId ? { id: fixture.accountId, name: '検証店' } : null,
    loading: false,
  }),
}))

import NewInflowLinkPage from './page'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

const TAGS: Record<string, Array<{ id: string; name: string }>> = {
  'account-1': [{ id: 'tag-a1', name: '会員' }],
  'account-2': [{ id: 'tag-b2', name: '予約' }],
}
const SCENARIOS: Record<string, Array<{ id: string; name: string }>> = {
  'account-1': [{ id: 'sc-a1', name: '案内A' }],
  'account-2': [{ id: 'sc-b2', name: '案内B' }],
}
const TEMPLATES: Record<string, Array<{ id: string; name: string }>> = {
  'account-1': [{ id: 'tpl-a1', name: '挨拶A' }],
  'account-2': [{ id: 'tpl-b2', name: '挨拶B' }],
}

function stubCandidates() {
  api.tagsList.mockImplementation(async (params?: { accountId?: string }) => ({
    success: true as const,
    data: (params?.accountId ? (TAGS[params.accountId] ?? []) : []),
  }))
  api.scenariosList.mockImplementation(async (params?: { accountId?: string }) => ({
    success: true as const,
    data: (params?.accountId ? (SCENARIOS[params.accountId] ?? []) : []),
  }))
  api.templatesList.mockImplementation(async (_category?: string, accountId?: string) => ({
    success: true as const,
    data: (accountId ? (TEMPLATES[accountId] ?? []) : []),
  }))
  api.poolsList.mockResolvedValue({ success: true as const, data: [] })
  api.tagGroupsList.mockResolvedValue({ success: true as const, data: [] })
  api.genresList.mockResolvedValue({ success: true as const, data: [] })
}

async function settle(milliseconds = 50) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, milliseconds))
  })
}

async function addAction(kind: string, name: string) {
  fireEvent.click(screen.getByRole('button', { name: '行うことを足す' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: kind }))
  const dialog = await screen.findByRole('dialog', { name: kind + '対象を選ぶ' })
  fireEvent.click(within(dialog).getByText(name))
  fireEvent.click(within(dialog).getByRole('button', { name: '選択する', exact: true }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
}
beforeEach(() => {
  vi.clearAllMocks()
  fixture.accountId = 'account-1'
  stubCandidates()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
})

describe('R23横展開 友だち追加URL作成の候補は選択accountで絞る', () => {
  it('候補の取得に選択accountが付く', async () => {
    await act(async () => { root.render(React.createElement(NewInflowLinkPage)) })
    await settle()
    expect(api.tagsList).toHaveBeenCalledWith({ accountId: 'account-1' })
    expect(api.scenariosList).toHaveBeenCalledWith({ accountId: 'account-1' })
    expect(api.templatesList).toHaveBeenCalledWith(undefined, 'account-1')
    expect(api.tagGroupsList).toHaveBeenCalledWith('account-1')
  })

  it('切り替えたら前の候補にしかない選択を外さずに残し、選び直すまで発行しない', async () => {
    await act(async () => { root.render(React.createElement(NewInflowLinkPage)) })
    await settle(100)
    // account-1 の候補を選ぶ（決める印で候補を開いてから選ぶ）
    await addAction('タグを付ける', '会員')
    await addAction('シナリオ配信を始める', '案内A')
    await addAction('メッセージを送る', '挨拶A')
    expect(host.textContent).toContain('会員')
    fireEvent.change(document.getElementById('ir-name')!, { target: { value: '春の案内' } })
    fixture.accountId = 'account-2'
    await act(async () => { root.render(React.createElement(NewInflowLinkPage)) })
    await waitFor(() => expect(host.textContent).toContain('選んでいた候補のうち3件は、今のアカウントにありません。選び直してください。'))
    expect(host.textContent).not.toContain('外しました')
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await settle()
    expect(api.createRoute).not.toHaveBeenCalled()
  })

  it('切替先の候補が0件で読み終えた時は、行の題も欄も「今は選べません」と出し、未設定や読み込み中と言わない', async () => {
    await act(async () => { root.render(React.createElement(NewInflowLinkPage)) })
    await settle(100)
    await addAction('タグを付ける', '会員')
    TAGS['account-3'] = []
    fixture.accountId = 'account-3'
    await act(async () => { root.render(React.createElement(NewInflowLinkPage)) })
    await waitFor(() => expect(host.textContent).toContain('今のアカウントにありません'))
    expect(host.textContent).toContain('タグを付ける今は選べません')
    expect(host.textContent).not.toContain('タグを付ける未設定')
    expect(host.textContent).not.toContain('読み込み中…')
  })

  it('切り替えて戻す途中で戻り先を読んでいる間は、前のアカウントの候補で「今は選べません」と赤くしない', async () => {
    await act(async () => { root.render(React.createElement(NewInflowLinkPage)) })
    await settle(100)
    await addAction('タグを付ける', '会員')
    fixture.accountId = 'account-2'
    await act(async () => { root.render(React.createElement(NewInflowLinkPage)) })
    await waitFor(() => expect(host.textContent).toContain('今のアカウントにありません'))
    api.tagsList.mockImplementation(() => new Promise(() => {}))
    fixture.accountId = 'account-1'
    await act(async () => { root.render(React.createElement(NewInflowLinkPage)) })
    await settle()
    expect(host.textContent).not.toContain('今は選べません')
    expect(host.querySelector('[aria-invalid="true"]')).toBeNull()
  })

  it('切り替えた先でほかの口だけが失敗しても、読めたタグは名前で出し「今は選べません」と言わない', async () => {
    await act(async () => { root.render(React.createElement(NewInflowLinkPage)) })
    await settle(100)
    await addAction('タグを付ける', '会員')
    TAGS['account-4'] = [{ id: 'tag-a1', name: '会員' }]
    api.genresList.mockResolvedValue({ success: false as const, error: 'offline' })
    fixture.accountId = 'account-4'
    await act(async () => { root.render(React.createElement(NewInflowLinkPage)) })
    await settle(100)
    expect(api.tagsList).toHaveBeenLastCalledWith({ accountId: 'account-4' })
    expect(host.textContent).not.toContain('今は選べません')
    expect(host.textContent).toContain('会員')
  })

  it('ほかの口の返事が来なくても、届いたタグはその場で選べる', async () => {
    api.genresList.mockImplementation(() => new Promise(() => {}))
    await act(async () => { root.render(React.createElement(NewInflowLinkPage)) })
    await settle(100)
    await addAction('タグを付ける', '会員')
    expect(host.textContent).toContain('会員')
  })

  it('ほかの口の返事が来なくても、届いたフォルダはその場で選べる', async () => {
    api.scenariosList.mockImplementation(() => new Promise(() => {}))
    api.genresList.mockResolvedValue({ success: true as const, data: [{ id: 'genre-1', name: '店頭チラシ' }] })
    await act(async () => { root.render(React.createElement(NewInflowLinkPage)) })
    await settle(100)
    fireEvent.click(screen.getByRole('button', { name: 'フォルダ' }))
    expect(await screen.findByText('店頭チラシ')).toBeTruthy()
  })

  it('外すものがなければ知らせは出ない', async () => {
    await act(async () => { root.render(React.createElement(NewInflowLinkPage)) })
    await settle()
    expect(host.textContent).not.toContain('今のアカウントにありません')
  })
})
