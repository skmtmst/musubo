// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  hq: {
    list: vi.fn(async () => ({ success: true, data: [] })),
    folders: vi.fn(async () => ({ success: true, data: [] })),
    approvalCandidates: vi.fn(async () => ({ success: true, data: [] })),
    approval: vi.fn(async () => ({ success: true, data: null })),
    testRecipients: vi.fn(async () => ({ success: true, data: { count: 0, recipients: [], token: 'a'.repeat(64) } })),
  },
  accounts: vi.fn(),
  accountFolders: vi.fn(),
  tags: vi.fn(),
  tagGroups: vi.fn(),
  scenarios: vi.fn(),
  folders: vi.fn(),
  presets: vi.fn(),
  params: { value: new URLSearchParams('step=audience') },
}))

vi.mock('@/lib/hq-broadcasts-api', () => ({ hqBroadcastsApi: mocks.hq }))
vi.mock('@/lib/hq-templates-api', async (original) => ({
  ...(await original<typeof import('@/lib/hq-templates-api')>()),
  hqTemplatesApi: { folders: { list: vi.fn(async () => []) }, listByKind: vi.fn(async () => []) },
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: { list: mocks.accounts },
      lineAccountFolders: { list: mocks.accountFolders },
      tags: { list: mocks.tags },
      tagGroups: { list: mocks.tagGroups },
      scenarios: { list: mocks.scenarios },
      folders: { list: mocks.folders },
      segmentPresets: { list: mocks.presets },
      broadcastMessageAssets: { list: vi.fn(async () => ({ success: true, data: [] })) },
    },
  }
})
vi.mock('@/lib/staff-role', () => ({ useTenantWideAccess: () => true, useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => mocks.params.value }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children) }))

import HqBroadcastCreate from './create'
import { groupNamedCandidates } from './create-gap-parts'

beforeEach(() => {
  mocks.params.value = new URLSearchParams('step=audience')
  mocks.accounts.mockResolvedValue({
    success: true,
    data: [
      { id: 'acc-1', name: '銀座店', isActive: true, channelAccessTokenConfigured: true, stats: { friendCount: 120 } },
      { id: 'acc-2', name: '新宿店', isActive: true, channelAccessTokenConfigured: true, stats: { friendCount: 80 } },
    ],
  })
  mocks.accountFolders.mockResolvedValue({ success: true, data: { folders: [], total: 2, unclassifiedCount: 2 } })
  mocks.tags.mockImplementation(async ({ accountId }: { accountId: string }) => ({
    success: true,
    data: accountId === 'acc-1'
      ? [
          { id: 't1', name: 'VIP会員', groupId: 'g-rank' },
          { id: 't2', name: 'LINE経由', groupId: 'g-source' },
          { id: 't3', name: '未整理タグ', groupId: null },
        ]
      : [
          { id: 't4', name: 'VIP会員', groupId: 'g-rank-2' },
        ],
  }))
  mocks.tagGroups.mockImplementation(async (accountId?: string) => ({
    success: true,
    data: accountId === 'acc-1'
      ? [
          { id: 'g-rank', name: '会員ランク', color: '#087a3e' },
          { id: 'g-source', name: '流入経路', color: '#2563eb' },
        ]
      : [
          { id: 'g-rank-2', name: '会員ランク', color: '#087a3e' },
        ],
  }))
  mocks.scenarios.mockImplementation(async ({ accountId }: { accountId: string }) => ({
    success: true,
    data: accountId === 'acc-1'
      ? [
          { id: 's1', name: '友だち追加の案内', folderId: 'sf-welcome' },
          { id: 's2', name: '休眠掘り起こし', folderId: 'sf-follow' },
          { id: 's3', name: '単発シナリオ', folderId: null },
        ]
      : [],
  }))
  mocks.folders.mockImplementation(async (_kind: string, accountId?: string) => ({
    success: true,
    data: accountId === 'acc-1'
      ? [
          { id: 'sf-welcome', name: '初回案内', color: '#059669' },
          { id: 'sf-follow', name: 'フォロー', color: '#2563eb' },
        ]
      : [],
  }))
  mocks.presets.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

async function chooseFirstAccount() {
  fireEvent.click(await screen.findByRole('button', { name: '送るアカウント：選択する' }))
  const dialog = await screen.findByRole('dialog', { name: '送るアカウントを選ぶ' })
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '銀座店' }))
  fireEvent.click(within(dialog).getByRole('button', { name: '選択する（1件）' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '送るアカウントを選ぶ' })).toBeNull())
}

describe('一括配信のシナリオ・タグを選ぶ窓のフォルダ選択', () => {
  it('複数アカウントの同名候補とフォルダ名をまとめる', () => {
    const grouped = groupNamedCandidates(
      [
        [{ name: 'VIP', folderId: 'g1' }, { name: '通常', folderId: null }],
        [{ name: 'VIP', folderId: 'g2' }],
      ],
      [
        [{ id: 'g1', name: 'ランク', color: '#087a3e' }],
        [{ id: 'g2', name: 'ランク', color: null }],
      ],
    )
    expect(grouped.folders).toEqual([{ id: 'ランク', name: 'ランク', color: '#087a3e' }])
    expect(grouped.options).toEqual([
      { name: 'VIP', accounts: 2, folderIds: ['ランク'] },
      { name: '通常', accounts: 1, folderIds: [] },
    ])
  })

  it('どれかのアカウントで星が付いたタグを、まとめたあとも星付きとして残す', () => {
    const grouped = groupNamedCandidates([
      [{ name: 'VIP', starred: false }, { name: '通常', starred: false }],
      [{ name: 'VIP', starred: true }],
    ])
    expect(grouped.options).toEqual([
      { name: 'VIP', accounts: 2, folderIds: [], starred: true },
      { name: '通常', accounts: 1, folderIds: [], starred: false },
    ])
  })

  it('タグを選ぶ窓の「よく使う」で、星の付いたタグだけに絞れる。シナリオの窓には出さない', async () => {
    mocks.tags.mockImplementation(async () => ({
      success: true,
      data: [
        { id: 't1', name: 'VIP会員', groupId: 'g-rank', isStarred: true },
        { id: 't2', name: 'LINE経由', groupId: 'g-source', isStarred: false },
      ],
    }))
    render(<HqBroadcastCreate />)
    await chooseFirstAccount()
    fireEvent.click(screen.getByRole('radio', { name: /タグで絞り込んで配信/ }))
    const openTagButton = await screen.findByRole('button', { name: '含めるタグ：選択する' })
    await waitFor(() => expect((openTagButton as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(openTagButton)
    const dialog = await screen.findByRole('dialog', { name: 'タグを選ぶ' })
    const nav = within(dialog).getByRole('navigation', { name: 'フォルダ' })
    fireEvent.click(within(nav).getByRole('button', { name: /よく使う/ }))
    expect(within(dialog).getByRole('radio', { name: 'VIP会員' })).toBeTruthy()
    expect(within(dialog).queryByRole('radio', { name: 'LINE経由' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))

    fireEvent.click(screen.getByRole('radio', { name: /シナリオ購読中の全員に配信/ }))
    const openScenario = await screen.findByRole('button', { name: 'どのシナリオ：選択する' })
    fireEvent.click(openScenario)
    const scenarioDialog = await screen.findByRole('dialog', { name: 'シナリオを選ぶ' })
    expect(within(within(scenarioDialog).getByRole('navigation', { name: 'フォルダ' })).queryByRole('button', { name: /よく使う/ })).toBeNull()
  })

  it('シナリオを選ぶ窓でフォルダから絞り込んで選べる', async () => {
    render(<HqBroadcastCreate />)
    await chooseFirstAccount()
    fireEvent.click(screen.getByRole('radio', { name: /シナリオ購読中の全員に配信/ }))
    const openButton = await screen.findByRole('button', { name: 'どのシナリオ：選択する' })
    await waitFor(() => expect((openButton as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(openButton)

    const dialog = await screen.findByRole('dialog', { name: 'シナリオを選ぶ' })
    const nav = within(dialog).getByRole('navigation', { name: 'フォルダ' })
    fireEvent.click(within(nav).getByRole('button', { name: /初回案内/ }))
    expect(within(dialog).getByRole('radio', { name: '友だち追加の案内' })).toBeTruthy()
    expect(within(dialog).queryByRole('radio', { name: '休眠掘り起こし' })).toBeNull()
    expect(within(dialog).queryByRole('radio', { name: '単発シナリオ' })).toBeNull()

    fireEvent.click(within(dialog).getByRole('radio', { name: '友だち追加の案内' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '選択する' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'シナリオを選ぶ' })).toBeNull())
    expect(screen.getByText('友だち追加の案内')).toBeTruthy()
  })

  it('含めるタグ・除くタグを選ぶ窓でフォルダから絞り込んで選べる', async () => {
    render(<HqBroadcastCreate />)
    await chooseFirstAccount()
    fireEvent.click(screen.getByRole('radio', { name: /タグで絞り込んで配信/ }))
    const openTagButton = await screen.findByRole('button', { name: '含めるタグ：選択する' })
    await waitFor(() => expect((openTagButton as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(openTagButton)

    const dialog = await screen.findByRole('dialog', { name: 'タグを選ぶ' })
    const nav = within(dialog).getByRole('navigation', { name: 'フォルダ' })
    fireEvent.click(within(nav).getByRole('button', { name: /会員ランク/ }))
    expect(within(dialog).getByRole('radio', { name: 'VIP会員' })).toBeTruthy()
    expect(within(dialog).queryByRole('radio', { name: 'LINE経由' })).toBeNull()

    fireEvent.click(within(dialog).getByRole('radio', { name: 'VIP会員' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '選択する' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'タグを選ぶ' })).toBeNull())
    expect(screen.getByText('VIP会員')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '除くタグ：選択する' }))
    const excludeDialog = await screen.findByRole('dialog', { name: 'タグを選ぶ' })
    const excludeNav = within(excludeDialog).getByRole('navigation', { name: 'フォルダ' })
    fireEvent.click(within(excludeNav).getByRole('button', { name: /流入経路/ }))
    expect(within(excludeDialog).getByRole('radio', { name: 'LINE経由' })).toBeTruthy()
    expect(within(excludeDialog).queryByRole('radio', { name: 'VIP会員' })).toBeNull()
  })

  it('フォルダ取得が失敗しても候補の選択は続けられる', async () => {
    mocks.tagGroups.mockRejectedValue(new Error('offline'))
    render(<HqBroadcastCreate />)
    await chooseFirstAccount()
    fireEvent.click(screen.getByRole('radio', { name: /タグで絞り込んで配信/ }))
    const openTagButton = await screen.findByRole('button', { name: '含めるタグ：選択する' })
    await waitFor(() => expect((openTagButton as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(openTagButton)

    const dialog = await screen.findByRole('dialog', { name: 'タグを選ぶ' })
    expect(within(dialog).getByText('フォルダを読み込めませんでした。すべての候補から選べます。')).toBeTruthy()
    expect(within(dialog).getByRole('radio', { name: 'VIP会員' })).toBeTruthy()
  })
})
