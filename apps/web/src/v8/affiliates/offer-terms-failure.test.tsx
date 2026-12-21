// @vitest-environment happy-dom
/*
 * 監査 WEB207/210：案件の決まり（数える期間・上限・受付の期間）。
 * - 207：読み込みが失敗したら黙らず、読めるまで決まりの欄を触らせない
 * - 210：複製は決まりも写す（読めなければ複製しない）
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

const net = vi.hoisted(() => ({ capStatus: vi.fn(), create: vi.fn(), update: vi.fn(), folders: vi.fn(async (_kind?: string, _accountId?: string) => ({ success: true, data: [
  { id: 'folder-a', kind: 'affiliate_offer', name: '紹介', color: '#16a34a', parentId: null, displayOrder: 0 },
  { id: 'folder-b', kind: 'affiliate_offer', name: '資料', color: '#2563eb', parentId: null, displayOrder: 1 },
], unfiledCount: 0 })), approvalsFull: false }))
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
        list: async () => ({ success: true, data: [{ id: 'of-1', name: '紹介A', folderId: 'folder-a', description: null, rewardAmount: 1000, rewardMiles: 0, lineAccountId: null, tagId: null, scenarioId: null, isActive: true, createdAt: '2026-10-01T00:00:00Z' }] }),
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
      lineAccounts: { ...actual.api.lineAccounts, list: async () => ({ success: true, data: [] }) },
      tags: { ...actual.api.tags, list: async () => ({ success: true, data: [] }) },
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
afterEach(() => { cleanup(); vi.clearAllMocks(); net.approvalsFull = false })

const offer = { id: 'of-1', name: '紹介A', description: null, rewardAmount: 1000, rewardMiles: 0, lineAccountId: null, tagId: null, scenarioId: null, isActive: true }

test('案件の入力の誤りは欄に一度だけ出し、保存せずその欄へ移る', async () => {
  render(<OfferFormModal accounts={[]} tags={[]} scenarios={[]} onClose={() => undefined} onSaved={() => undefined} />)
  const name = screen.getByLabelText(/案件名/) as HTMLInputElement
  const scroll = vi.fn()
  name.scrollIntoView = scroll
  fireEvent.click(screen.getByRole('button', { name: '作成' }))
  await waitFor(() => expect(document.activeElement).toBe(name))
  expect(name.getAttribute('aria-invalid')).toBe('true')
  expect(screen.getAllByText('案件名は必須です')).toHaveLength(1)
  expect(scroll).toHaveBeenCalledWith({ block: 'center' })
  expect(net.create).not.toHaveBeenCalled()

  fireEvent.input(name, { target: { value: '紹介B' } })
  const windowDays = screen.getByLabelText('数える期間（日）') as HTMLInputElement
  fireEvent.change(windowDays, { target: { value: '0' } })
  fireEvent.click(screen.getByRole('button', { name: '作成' }))
  await waitFor(() => expect(document.activeElement).toBe(windowDays))
  expect(windowDays.getAttribute('aria-invalid')).toBe('true')
  expect(name.getAttribute('aria-invalid')).not.toBe('true')
  expect(net.create).not.toHaveBeenCalled()
})

test('207：決まりが読めなかったら知らせ、決まりの欄は触れない', async () => {
  net.capStatus.mockRejectedValue(new Error('down'))
  render(<OfferFormModal initial={offer as never} accounts={[]} tags={[]} scenarios={[]} onClose={() => undefined} onSaved={() => undefined} />)
  await waitFor(() => expect(screen.getByText(/読み込めませんでした。このまま保存しても/)).toBeTruthy())
  expect((screen.getByLabelText('数える期間（日）') as HTMLInputElement).disabled).toBe(true)
})

test('207：読み直して読めたら、決まりの欄を触れる', async () => {
  net.capStatus.mockRejectedValueOnce(new Error('down')).mockResolvedValue({ success: true, data: { version: { windowDays: 14, capTotal: 5, capMonthlyPerAffiliate: null, receptionFrom: null, receptionTo: null } } })
  render(<OfferFormModal initial={offer as never} accounts={[]} tags={[]} scenarios={[]} onClose={() => undefined} onSaved={() => undefined} />)
  await screen.findByText(/読み込めませんでした。このまま保存しても/)
  const again = [...document.querySelectorAll('button')].find((b) => b.textContent === 'もう一度読み込む') as HTMLButtonElement
  await act(async () => { again.click() })
  await waitFor(() => expect((screen.getByLabelText('数える期間（日）') as HTMLInputElement).value).toBe('14'))
  expect((screen.getByLabelText('数える期間（日）') as HTMLInputElement).disabled).toBe(false)
})

test('210：複製は数える期間・上限・受付の期間も写す', async () => {
  net.capStatus.mockResolvedValue({ success: true, data: { version: { windowDays: 14, capTotal: 5, capMonthlyPerAffiliate: 2, receptionFrom: '2026-10-01', receptionTo: '2026-10-31' } } })
  net.create.mockResolvedValue({ success: true, data: {} })
  render(<OffersTab />)
  const menu = await screen.findByRole('button', { name: '紹介Aの操作' })
  await act(async () => { menu.click() })
  const item = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent?.includes('複製')) as HTMLElement
  await act(async () => { item.click() })
  await waitFor(() => expect(net.create).toHaveBeenCalledWith(expect.objectContaining({ name: '紹介A（コピー）', rewardAmount: 1000, rewardMiles: 0, windowDays: 14, capTotal: 5, capMonthlyPerAffiliate: 2, receptionFrom: '2026-10-01', receptionTo: '2026-10-31', isActive: false })))
})

test('209：承認を読み切れなかったときは、平均報酬を言い切らない', async () => {
  net.approvalsFull = true
  net.capStatus.mockResolvedValue({ success: true, data: { version: null } })
  render(<OffersTab />)
  await waitFor(() => expect(screen.getByText('件数が多く、全部は数えられませんでした')).toBeTruthy())
})

test('案件の所属フォルダで絞り、成果のときの動きの絞り込みも保つ', async () => {
  net.capStatus.mockResolvedValue({ success: true, data: { version: null } })
  render(<OffersTab />)
  await screen.findByRole('button', { name: '紹介Aの操作' })
  const folders = await screen.findByRole('navigation', { name: 'フォルダ' })
  expect(net.folders).toHaveBeenCalledWith('affiliate_offer', undefined)
  expect(screen.getByRole('button', { name: 'フォルダを追加' })).toBeTruthy()
  expect(document.querySelector('tr [aria-label="フォルダ：紹介"]')).not.toBeNull()
  expect(screen.getAllByLabelText('よく使う絞り込み').length).toBeGreaterThan(0)
  fireEvent.click(within(folders).getByTitle('資料'))
  await waitFor(() => expect(screen.queryByRole('button', { name: '紹介Aの操作' })).toBeNull())
  fireEvent.click(within(folders).getByTitle('紹介'))
  expect(await screen.findByRole('button', { name: '紹介Aの操作' })).toBeTruthy()
  expect(screen.getAllByLabelText('よく使う絞り込み').length).toBeGreaterThan(0)
})

test('誘導 LINE アカウントは必須の印を付け、選ばずに作ると欄に理由を出して送らない', async () => {
  const accounts = [{ id: 'acc-1', name: '本店' }, { id: 'acc-2', name: '2号店' }] as unknown as React.ComponentProps<typeof OfferFormModal>['accounts']
  render(<OfferFormModal accounts={accounts} tags={[]} scenarios={[]} onClose={() => undefined} onSaved={() => undefined} />)
  const field = [...document.querySelectorAll<HTMLElement>('[data-form-requirement]')].find((el) => el.textContent?.includes('誘導 LINE アカウント'))!
  expect(field.getAttribute('data-form-requirement')).toBe('required')
  expect(within(field).getByText('必須')).toBeTruthy()
  expect(within(field).queryByText(/任意/)).toBeNull()

  fireEvent.input(screen.getByLabelText(/案件名/), { target: { value: '紹介B' } })
  fireEvent.click(screen.getByRole('button', { name: '作成' }))
  await waitFor(() => expect(within(field).getByText('誘導する LINE アカウントを選んでください')).toBeTruthy())
  expect(screen.getAllByText('誘導する LINE アカウントを選んでください')).toHaveLength(1)
  expect(net.create).not.toHaveBeenCalled()
})

test('案件作成時に公開状態を選べ、既定は下書きで作成し、公開中を選ぶと公開で作成する', async () => {
  const accounts = [{ id: 'acc-1', name: '本店' }] as unknown as React.ComponentProps<typeof OfferFormModal>['accounts']
  net.create.mockResolvedValue({ success: true, data: { id: 'of-new' } })
  const onSaved = vi.fn()
  const onClose = vi.fn()
  render(<OfferFormModal accounts={accounts} tags={[]} scenarios={[]} onClose={onClose} onSaved={onSaved} />)

  const draftRadio = screen.getByRole('radio', { name: /下書き/ }) as HTMLInputElement
  const activeRadio = screen.getByRole('radio', { name: /公開中/ }) as HTMLInputElement
  expect(draftRadio.checked).toBe(true)
  expect(activeRadio.checked).toBe(false)

  fireEvent.input(screen.getByLabelText(/案件名/), { target: { value: '下書き案件' } })
  fireEvent.click(screen.getByRole('button', { name: /誘導 LINE アカウント/ }))
  fireEvent.click(await screen.findByRole('radio', { name: '本店' }))
  fireEvent.click(screen.getByRole('button', { name: '選択する' }))
  fireEvent.click(screen.getByRole('button', { name: '作成' }))

  await waitFor(() => expect(net.create).toHaveBeenCalledWith(expect.objectContaining({
    name: '下書き案件',
    lineAccountId: 'acc-1',
    isActive: false,
  })))
  expect(onSaved).toHaveBeenCalledTimes(1)
  expect(onClose).toHaveBeenCalledTimes(1)

  cleanup()
  net.create.mockClear()
  render(<OfferFormModal accounts={accounts} tags={[]} scenarios={[]} onClose={() => undefined} onSaved={() => undefined} />)
  fireEvent.input(screen.getByLabelText(/案件名/), { target: { value: '公開案件' } })
  fireEvent.click(screen.getByRole('button', { name: /誘導 LINE アカウント/ }))
  fireEvent.click(await screen.findByRole('radio', { name: '本店' }))
  fireEvent.click(screen.getByRole('button', { name: '選択する' }))
  fireEvent.click(screen.getByRole('radio', { name: /公開中/ }))
  expect((screen.getByRole('radio', { name: /公開中/ }) as HTMLInputElement).checked).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '作成' }))

  await waitFor(() => expect(net.create).toHaveBeenCalledWith(expect.objectContaining({
    name: '公開案件',
    lineAccountId: 'acc-1',
    isActive: true,
  })))
})

test('案件編集時は元の公開状態を表示し、切り替えて保存できる', async () => {
  const accounts = [{ id: 'acc-1', name: '本店' }] as unknown as React.ComponentProps<typeof OfferFormModal>['accounts']
  net.capStatus.mockResolvedValue({ success: true, data: { version: { windowDays: 30, capTotal: null, capMonthlyPerAffiliate: null, receptionFrom: null, receptionTo: null } } })
  net.update.mockResolvedValue({ success: true, data: { ...offer, lineAccountId: 'acc-1', isActive: false } })
  render(<OfferFormModal initial={{ ...offer, lineAccountId: 'acc-1', isActive: true } as never} accounts={accounts} tags={[]} scenarios={[]} onClose={() => undefined} onSaved={() => undefined} />)

  await waitFor(() => expect((screen.getByRole('radio', { name: /公開中/ }) as HTMLInputElement).checked).toBe(true))
  fireEvent.click(screen.getByRole('radio', { name: /下書き/ }))
  fireEvent.click(screen.getByRole('button', { name: '更新' }))

  await waitFor(() => expect(net.update).toHaveBeenCalledWith('of-1', expect.objectContaining({
    isActive: false,
  })))
})
