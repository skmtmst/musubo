// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { VisitStampStoreGroupCard } from '@line-crm/shared'
import { openStampPart } from '@/test-utils/visit-stamp-part'

const fx = vi.hoisted(() => ({ role: 'owner', scope: 'all', cards: vi.fn(), groupCard: vi.fn(), saveStoreRules: vi.fn(), save: vi.fn(), push: vi.fn() }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '本館レストラン' }] }) }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => fx.role, useStaffIdentity: () => ({ accountScope: fx.scope }), canManageRole: (role: string) => role === 'owner' || role === 'admin' }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {} }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: fx.push, replace: vi.fn(), back: vi.fn() }), usePathname: () => '/visit-stamps', useSearchParams: () => new URLSearchParams() }))
vi.mock('@/lib/visit-stamps-api', () => {
  const empty = async () => ({ success: true, data: [] })
  const notify = async () => ({ success: true, data: { version: 0, enabled: false, enabledAt: null, consumesMessages: 1, preview: { normal: '通常の見本', reward: '特典の見本' } } })
  return { visitStampsApi: { notificationSettings: notify, saveNotificationSettings: vi.fn(), cards: fx.cards, groupCard: fx.groupCard, saveStoreRules: fx.saveStoreRules, save: fx.save, storefrontQr: async () => ({ success: true, data: null }), pins: empty, paperRequests: empty, entries: async () => ({ success: true, data: { items: [], total: 0, page: 1, pageSize: 20 } }) }, visitStampMilestoneApi: {} }
})

const rules = { mode: 'amount' as const, amountUnit: 1000, maxPerVisit: 5, maxStackedStamps: 5, stackingOrder: 'bonus_then_multipliers' as const, stampInterval: { mode: 'none' as const }, firstVisitBonus: 0, receiptBonus: 0, multipliers: [], rankMultipliers: [], rewards: [{ id: 'own', stamps: 3, name: '平日ランチのコーヒー 1杯' }] }
const shared = [{ id: 'r1', stamps: 5, name: 'ドリンク 1杯' }, { id: 'r2', stamps: 10, name: 'ランチ 1食' }]
let group: VisitStampStoreGroupCard
beforeEach(() => {
  vi.clearAllMocks()
  fx.role = 'owner'; fx.scope = 'all'
  const { rewards: _own, ...earning } = rules
  group = { id: 'g', name: 'ホテルグループ カード', active: true, version: 4, policy: { minAmountUnit: 500, maxAmountUnit: 2000, allowVisitMode: false, allowStoreRewards: true, maxStampsPerVisit: 10 },
    settings: { ...earning, slotCount: 10, expiryMonths: 6, expiryBasis: 'last_visit', completion: 'repeat', nextCardId: null, rewards: shared }, store: { accountId: 'acc-1', rules, transferMode: 'move', version: 7, joinedAt: '2026-12-27' } }
  fx.cards.mockImplementation(async () => ({ success: true, milestoneEnabled: true, data: [{ id: 'g', name: group.name, active: group.active, version: 4, accountIds: ['acc-1'], rewardRule: 'milestone', shared: true, settings: { ...group.settings, amountUnit: 500 } }] }))
  fx.groupCard.mockImplementation(async () => ({ success: true, data: group }))
  fx.saveStoreRules.mockImplementation(async (_id: string, next: unknown) => ({ success: true, data: { ...group.store, rules: next, version: 8 } }))
})
afterEach(cleanup)
const show = async () => {
  const { default: VisitStamps } = await import('./visit-stamps')
  render(<VisitStamps />)
  await screen.findByRole('button', { name: /グループ共通のカード/ })
}

it('共通の分は1行にまとめ、店が決める行だけを変えられる', async () => {
  await show()
  expect(screen.getByRole('button', { name: /グループ共通のカード/ }).textContent).toContain('ホテルグループ カード・10マス・特典 2つ（統括で決めます）')
  expect(screen.getByRole('button', { name: /この店だけの特典/ }).textContent).toContain('3個で平日ランチのコーヒー 1杯')
  expect(screen.getByRole('button', { name: /たまり方/ }).textContent).toContain('1,000円で1個')
  for (const name of [/カードの見た目/, /有効期限/]) expect(screen.queryByRole('button', { name })).toBeNull()
})

it('共通カードの中身は読むだけで、統括に入れる人にだけ［統括で変える］を出す', async () => {
  await show()
  fireEvent.click(screen.getByRole('button', { name: /グループ共通のカード/ }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText('ランチ 1食')).toBeTruthy()
  expect(within(dialog).queryByText('平日ランチのコーヒー 1杯')).toBeNull()
  fireEvent.click(within(dialog).getByRole('button', { name: '統括で変える' }))
  expect(fx.push).toHaveBeenCalledWith('/hq/visit-stamps/edit?id=g')
  cleanup(); fx.scope = 'accounts'
  await show()
  fireEvent.click(screen.getByRole('button', { name: /グループ共通のカード/ }))
  expect(within(await screen.findByRole('dialog')).queryByRole('button', { name: '統括で変える' })).toBeNull()
})

it('範囲の外は保存せず、範囲の中なら店の決まりだけを店の版で送る', async () => {
  await show()
  await openStampPart('たまり方')
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText('500〜2,000円で決められます')).toBeTruthy()
  expect((within(dialog).getByRole('radio', { name: '来店 1回で 1個' }) as HTMLInputElement).disabled).toBe(true)
  const amount = within(dialog).getByRole('textbox', { name: '何円ごとに 1個' })
  fireEvent.change(amount, { target: { value: '3000' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '保存する' }))
  expect(await within(dialog).findByText('500〜2,000円の間で入れてください')).toBeTruthy()
  expect(fx.saveStoreRules).not.toHaveBeenCalled()
  fireEvent.change(amount, { target: { value: '800' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(fx.saveStoreRules).toHaveBeenCalledWith('acc-1', { ...rules, amountUnit: 800 }, 7))
  expect(fx.save).not.toHaveBeenCalled()
})

it('統括が止めている時は知らせを出し、QRを出させない', async () => {
  group = { ...group, active: false }
  await show()
  expect(screen.getByText('統括がこのカードを止めています。再開するまで、ためることも使うこともできません。')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'QR を出す' })).toBeNull()
})

it('店だけの特典を許していない時は、その行を出さない', async () => {
  group = { ...group, policy: { ...group.policy, allowStoreRewards: false }, store: { ...group.store, rules: { ...rules, rewards: [] } } }
  await show()
  expect(screen.queryByRole('button', { name: /この店だけの特典/ })).toBeNull()
})
