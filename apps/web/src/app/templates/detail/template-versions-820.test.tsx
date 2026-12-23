// @vitest-environment happy-dom
import { rememberStaffIdentity, forgetStaffIdentity } from '@/lib/staff-identity-state'
import type { StaffMember } from '@line-crm/shared'
/*
 * #820: 詳細の「使われている場所」と「版の履歴」。
 * 空・読み込み中・失敗・正常を描画で確かめる。
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const templateGet = vi.hoisted(() => vi.fn())
const templateVersions = vi.hoisted(() => vi.fn())
const templateRevert = vi.hoisted(() => vi.fn())
const searchParams = vi.hoisted(() => ({ value: new URLSearchParams() }))

const USED_BY = {
  autoReplies: [
    { id: 'ar-1', keyword: '予約', matchType: 'exact', lineAccountId: 'account-a', templateVersion: 3 },
  ],
  automations: [],
  scenarioSteps: [
    { scenarioId: 'sc-1', scenarioName: '初回来店のお礼', stepId: 'ss-1', stepOrder: 1, templateVersion: 3 },
  ],
  reminderSteps: [],
  richMenuAreas: [],
  trackedLinks: [],
  broadcasts: [
    { broadcastId: 'bc-1', title: '秋の会員向け案内', status: 'scheduled', scheduledAt: null, templateVersionNumber: 3 },
    { broadcastId: 'bc-2', title: '8月の案内', status: 'sent', scheduledAt: null, templateVersionNumber: 2 },
  ],
}

const VERSIONS = [
  { versionNumber: 3, status: 'in_use', messageType: 'text', messageContent: 'いまの本文', effectiveFrom: null, createdAt: '2026-09-10T11:02:00+09:00' },
  { versionNumber: 2, status: 'past', messageType: 'text', messageContent: '前の本文', effectiveFrom: null, createdAt: '2026-08-01T10:00:00+09:00' },
]

vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {},
  api: {
    templates: {
      list: async () => ({ success: true, data: [] }),
      get: templateGet,
      delete: vi.fn(() => Promise.resolve({ success: true, data: null })),
      versions: templateVersions,
      revert: templateRevert,
    },
    folders: { list: async () => ({ success: true, data: [] }) },
  },
}))

vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({
    push: () => {}, replace: () => {}, refresh: () => {},
    back: () => {}, forward: () => {}, prefetch: () => {},
  }),
  useSearchParams: () => searchParams.value,
  usePathname: () => '/templates',
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...rest }, children),
}))

import TemplateDetailPage from './page'
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', accounts: [{ id: 'account-b', name: '別アカウント' }], loading: false }) }))

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function stubAll(usedBy = USED_BY, versions = VERSIONS) {
  templateGet.mockImplementation(() => Promise.resolve({
    success: true,
    data: {
      id: 'tpl-1', accountId: 'account-b', name: '案内', category: 'general', messageType: 'text',
      messageContent: 'いまの本文', folderId: null, question: null,
      questionStatus: 'draft', usedBy, createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-10T00:00:00.000Z', hasDraft: false,
      publishedVersion: 3, publishedAt: '2026-09-10T00:00:00.000Z', draftRevision: 0,
    },
  }))
  templateVersions.mockImplementation(() => Promise.resolve({ success: true, data: versions }))
  templateRevert.mockImplementation(() => Promise.resolve({
    success: true, data: { id: 'tpl-1', publishedVersion: 4, hasDraft: false },
  }))
}

beforeEach(() => {
  forgetStaffIdentity(); rememberStaffIdentity({ role: 'owner' } as StaffMember);
  searchParams.value = new URLSearchParams('id=tpl-1')
  templateGet.mockReset()
  templateVersions.mockReset()
  templateRevert.mockReset()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (key === 'lh_staff_role' ? 'owner' : null),
    setItem: () => {},
    removeItem: () => {},
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function renderDetail() {
  render(<TemplateDetailPage />)
  await act(async () => { await Promise.resolve() })
  await act(async () => { await Promise.resolve() })
  await screen.findByRole('heading', { name: '使っている所' })
}

describe('使われている場所', () => {
  test('削除の窓には実際の対象アカウントと環境を出す', async () => {
    stubAll({ ...USED_BY, autoReplies: [], scenarioSteps: [], broadcasts: [] })
    await renderDetail()
    fireEvent.click(screen.getByRole('button', { name: 'そのほかの操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '削除する' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('別アカウント')
    expect(dialog.textContent).toContain('環境')
  })
  test('詳細の対象を行き来した後は古い削除の確定を受け付けない', async () => {
    stubAll({ ...USED_BY, autoReplies: [], scenarioSteps: [], broadcasts: [] })
    const { api } = await import('@/lib/api')
    vi.mocked(api.templates.delete).mockClear()
    const view = render(<TemplateDetailPage />)
    await screen.findByRole('heading', { name: '使っている所' })
    fireEvent.click(screen.getByRole('button', { name: 'そのほかの操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '削除する' }))
    const button = within(await screen.findByRole('alertdialog')).getByRole('button', { name: '削除する' })
    const key = Object.keys(button).find(name => name.startsWith('__reactProps$'))!
    const oldClick = (button as unknown as Record<string, { onClick: () => void }>)[key].onClick
    searchParams.value = new URLSearchParams('id=tpl-2'); await act(async () => { view.rerender(<TemplateDetailPage />) })
    searchParams.value = new URLSearchParams('id=tpl-1'); await act(async () => { view.rerender(<TemplateDetailPage />) })
    await act(async () => { oldClick() })
    expect(api.templates.delete).not.toHaveBeenCalled()
  })
  test('一斉配信の行に版と状態が出る', async () => {
    stubAll()
    await renderDetail()
    const usage = within(screen.getByRole('region', { name: '使っている所' }))
    expect(usage.getByText('秋の会員向け案内')).toBeTruthy()
    expect(usage.getByText('予約中')).toBeTruthy()
    expect(usage.getByText('8月の案内')).toBeTruthy()
    expect(usage.getByText('送信済み')).toBeTruthy()
    expect(usage.getAllByText('版3で固定').length).toBeGreaterThan(0)
    expect(usage.getByText('版2で固定')).toBeTruthy()
    expect(usage.getByText(/版を決めた/)).toBeTruthy()
    expect(screen.getByText('戻すと、その版を下書きとして作り直します。公開するまで使っている所は変わりません。')).toBeTruthy()
  })
  test('予約済みの配信があると削除の理由が出る', async () => {
    stubAll()
    await renderDetail()
    fireEvent.click(screen.getByRole('button', { name: 'そのほかの操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '削除する' }))
    const dialog = await screen.findByRole('dialog', { name: '「案内」はまだ削除できません' })
    expect(within(dialog).getByText(/先に別のテンプレートへ差し替えてください/)).toBeTruthy()
    expect(within(dialog).getByText('秋の会員向け案内')).toBeTruthy()
    expect((await import('@/lib/api')).api.templates.delete).not.toHaveBeenCalled()
  })
  test('使っている版が無い行は最新の版と分かり、未取得の数は0にしない', async () => {
    stubAll({ ...USED_BY, autoReplies: [{ id: 'ar-9', keyword: '営業時間', matchType: 'exact', lineAccountId: 'account-a', templateVersion: null }], scenarioSteps: [], broadcasts: [] })
    await renderDetail()
    expect(screen.getByText('営業時間')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: '使っている所' })).getByText('いまの版')).toBeTruthy()
    expect(screen.getAllByText('—').length).toBeGreaterThan(0)
  })
})
describe('版の履歴', () => {
  test('欄に版が並び、選んで比べられる', async () => {
    stubAll()
    await renderDetail()
    const history = within(screen.getByRole('region', { name: '版の履歴' }))
    await history.findByText('いま使っている版')
    expect(history.getByText('前の版')).toBeTruthy()
    fireEvent.click(history.getByRole('button', { name: '比べる' }))
    expect(history.getByText('比べる（版2 → いま使っている版3）')).toBeTruthy()
    expect(history.getByText('－ 前の本文')).toBeTruthy()
    expect(history.getByText('＋ いまの本文')).toBeTruthy()
  })
  test('版が無いときは無い旨だけ出す', async () => {
    stubAll(USED_BY, [])
    await renderDetail()
    expect(await within(screen.getByRole('region', { name: '版の履歴' })).findByText('版はまだありません。')).toBeTruthy()
  })
  test('読み込めなかったときは失敗を示し、もう一度読める', async () => {
    stubAll()
    templateVersions.mockImplementationOnce(() => Promise.resolve({ success: false, error: 'ng' }))
    await renderDetail()
    const history = within(screen.getByRole('region', { name: '版の履歴' }))
    await history.findByText('版の履歴を読み込めませんでした。もう一度お試しください。')
    fireEvent.click(history.getByRole('button', { name: 'もう一度読み込む' }))
    await history.findByText('いま使っている版')
    expect(templateVersions).toHaveBeenCalledTimes(2)
  })
  test('この版に戻すの確認から口を叩く', async () => {
    stubAll()
    await renderDetail()
    const history = within(screen.getByRole('region', { name: '版の履歴' }))
    await history.findByText('いま使っている版')
    fireEvent.click(history.getByRole('button', { name: 'この版に戻す' }))
    const dialog = await screen.findByRole('dialog', { name: '版2の内容で下書きを作り直しますか？' })
    expect(templateRevert).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'この版に戻す' }))
    await vi.waitFor(() => expect(templateRevert).toHaveBeenCalledWith('tpl-1', { versionNumber: 2, expectedVersion: 3 }))
  })
})
