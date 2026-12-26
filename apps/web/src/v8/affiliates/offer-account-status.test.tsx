// @vitest-environment happy-dom
/*
 * 案件の窓の「誘導 LINE アカウント」は、アカウントの一覧を読めなかった時に、選ぶ窓で失敗と出して確定させず、
 * 「もう一度読み込む」で読み直せる。保存した値は、読み込み中・失敗の時に「今は選べません」と言わない。
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

const net = vi.hoisted(() => ({ accounts: vi.fn(), tags: vi.fn(async () => ({ success: true, data: [] as unknown[] })), capStatus: vi.fn(), create: vi.fn(), update: vi.fn(), folders: vi.fn(async (_kind?: string, _accountId?: string) => ({ success: true, data: [
  { id: 'folder-a', kind: 'affiliate_offer', name: '紹介', color: '#16a34a', parentId: null, displayOrder: 0 },
  { id: 'folder-b', kind: 'affiliate_offer', name: '資料', color: '#2563eb', parentId: null, displayOrder: 1 },
], unfiledCount: 0 })), approvalsFull: false, offerTag: null as string | null }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      affiliateOffers: {
        ...actual.api.affiliateOffers,
        capStatus: (...args: unknown[]) => net.capStatus(...args),
        create: (...args: unknown[]) => net.create(...args),
        update: (...args: unknown[]) => net.update(...args),
        list: async () => ({ success: true, data: [{ id: 'of-1', name: '紹介A', folderId: 'folder-a', description: null, rewardAmount: 1000, rewardMiles: 0, lineAccountId: net.offerTag ? 'acc-1' : null, tagId: net.offerTag, scenarioId: null, isActive: true, createdAt: '2026-10-01T00:00:00Z' }] }),
      },
      folders: { ...actual.api.folders, list: (kind?: string, accountId?: string) => net.folders(kind, accountId) },
      affiliates: { ...actual.api.affiliates, allReport: async () => ({ success: true, data: [] }) },
      conversionApprovals: {
        ...actual.api.conversionApprovals,
        list: async () => ({
          success: true,
          data: net.approvalsFull
            ? Array.from({ length: 200 }, (_, i) => ({ eventId: `e${i}`, affiliateId: 'af', offerId: 'of-1', friendId: `f${i}`, value: 100, status: 'approved', createdAt: new Date().toISOString() }))
            : [],
        }),
      },
      lineAccounts: { ...actual.api.lineAccounts, list: (...args: unknown[]) => net.accounts(...args) },
      tags: { ...actual.api.tags, list: () => net.tags() },
      scenarios: { ...actual.api.scenarios, list: async () => ({ success: true, data: [] }) },
    },
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/affiliates',
}))
vi.mock('@/components/shared/toast', () => ({ ...(() => { const notifyToast = vi.fn(); return { notifyToast, notifySaved: notifyToast } })() }))

import OfferFormModal from './offer-form'
import OffersTab from './offers'
afterEach(() => { cleanup(); vi.clearAllMocks(); net.approvalsFull = false; net.offerTag = null })

const saved = { id: 'of-1', name: '紹介A', description: null, rewardAmount: 1000, rewardMiles: 0, lineAccountId: 'acc-1', tagId: null, scenarioId: null, isActive: true } as unknown as React.ComponentProps<typeof OfferFormModal>['initial']

test('一覧を読めない時は、選ぶ窓で失敗と出して確定させず、もう一度読み込むと候補が出る', async () => {
  net.accounts.mockResolvedValueOnce({ success: false, error: 'offline' })
  net.accounts.mockResolvedValue({ success: true, data: [{ id: 'acc-1', name: '本店' }] })
  render(<OffersTab />)
  fireEvent.click((await screen.findAllByRole('button', { name: /案件を作る/ }))[0])
  fireEvent.click(await screen.findByRole('button', { name: /誘導 LINE アカウント/ }))
  const picker = await screen.findByRole('dialog', { name: /LINE アカウント/ })
  await waitFor(() => expect(picker.textContent).toContain('LINE アカウントを読み込めませんでした'))
  expect((within(picker).getByRole('button', { name: '選択する' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(within(picker).getByRole('button', { name: 'もう一度読み込む' }))
  await waitFor(() => expect(within(picker).getByRole('radio', { name: '本店' })).toBeTruthy())
})

test('タグの一覧だけ通信で落ちても、取れたアカウントは選べる', async () => {
  net.tags.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  net.accounts.mockResolvedValue({ success: true, data: [{ id: 'acc-1', name: '本店' }] })
  render(<OffersTab />)
  fireEvent.click((await screen.findAllByRole('button', { name: /案件を作る/ }))[0])
  fireEvent.click(await screen.findByRole('button', { name: /誘導 LINE アカウント/ }))
  const picker = await screen.findByRole('dialog', { name: /LINE アカウント/ })
  await waitFor(() => expect(within(picker).getByRole('radio', { name: '本店' })).toBeTruthy())
  expect(picker.textContent).not.toContain('LINE アカウントを読み込めませんでした')
})

test('保存したアカウントは、読み込み中・失敗の時に「今は選べません」と言わない', () => {
  net.capStatus.mockReturnValue(new Promise(() => {}))
  const { unmount } = render(<OfferFormModal initial={saved} accounts={[]} accountsStatus="loading" tags={[]} scenarios={[]} onClose={() => undefined} onSaved={() => undefined} />)
  expect(document.body.textContent).not.toMatch(/今は選べません|現在は選べません/)
  unmount()
  render(<OfferFormModal initial={saved} accounts={[]} accountsStatus="error" tags={[]} scenarios={[]} onClose={() => undefined} onSaved={() => undefined} />)
  expect(document.body.textContent).toContain('LINE アカウントを読み込めませんでした')
  expect(document.body.textContent).not.toMatch(/今は選べません|現在は選べません/)
})

test('読み終えて保存したアカウントが無い時だけ、選び直しを求める', () => {
  net.capStatus.mockReturnValue(new Promise(() => {}))
  render(<OfferFormModal initial={saved} accounts={[{ id: 'acc-2', name: '別店' } as never]} accountsStatus="ready" tags={[]} scenarios={[]} onClose={() => undefined} onSaved={() => undefined} />)
  expect(document.body.textContent).toContain('LINE アカウントは今は選べません')
})

test('独立: タグが読み込み中でも取得済みのアカウントを選べる', async () => {
  net.tags.mockReturnValueOnce(new Promise(() => {}))
  net.accounts.mockResolvedValue({ success: true, data: [{ id: 'acc-1', name: '本店' }] })
  render(<OffersTab />)
  fireEvent.click((await screen.findAllByRole('button', { name: /案件を作る/ }))[0])
  fireEvent.click(await screen.findByRole('button', { name: /誘導 LINE アカウント/ }))
  const picker = await screen.findByRole('dialog', { name: /LINE アカウント/ })
  expect(await within(picker).findByRole('radio', { name: '本店' })).toBeTruthy()
})

test('もう一度読み込んだ後に前の読み込みのタグが届いても、そのタグで選んだタグを判断しない', async () => {
  let finishOld: (value: unknown) => void = () => undefined
  net.offerTag = 't-new'
  net.tags.mockReset()
  net.tags.mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve }))
  net.tags.mockResolvedValue({ success: true, data: [{ id: 't-new', name: '新しいタグ', lineAccountId: 'acc-1', status: 'active' }] })
  net.accounts.mockReset()
  net.accounts.mockResolvedValueOnce({ success: false, error: 'offline' })
  net.accounts.mockResolvedValue({ success: true, data: [{ id: 'acc-1', name: '本店' }] })
  render(<OffersTab />)
  fireEvent.click(await screen.findByRole('button', { name: '紹介Aの操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '編集する' }))
  fireEvent.click(await screen.findByRole('button', { name: /誘導 LINE アカウント/ }))
  const picker = await screen.findByRole('dialog', { name: /LINE アカウント/ })
  fireEvent.click(await within(picker).findByRole('button', { name: 'もう一度読み込む' }))
  await within(picker).findByRole('radio', { name: '本店' })
  fireEvent.click(within(picker).getByRole('button', { name: 'キャンセル' }))
  await waitFor(() => expect(document.body.textContent).toContain('新しいタグ'))
  await act(async () => { finishOld({ success: true, data: [{ id: 't-old', name: '古いタグ', lineAccountId: 'acc-1', status: 'active' }] }) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  expect(document.body.textContent).toContain('新しいタグ')
  expect(document.body.textContent).not.toContain('このアカウントでは使えません')
})
