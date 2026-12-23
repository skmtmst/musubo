// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { VisitStampIssuedCard, VisitStampRewardGroup, VisitStampWallet } from '@line-crm/shared'

const api = vi.hoisted(() => ({ wallet: vi.fn(), issues: vi.fn(), revoke: vi.fn() }))
vi.mock('@/lib/visit-stamps-api', () => ({ visitStampMilestoneApi: api }))
vi.mock('@/components/shared/toast', () => ({ notifyToast: vi.fn() }))
import { MilestoneCurrentCard } from './milestone-current-card'

const groups = (progress: number): VisitStampRewardGroup[] => [5, 10].map((stamps) => ({
  stamps, rewards: [{ id: `r${stamps}`, name: `特典${stamps}`, stamps }], status: stamps <= progress ? 'available' : 'unreached', selectedRewardId: null, redemptionId: null,
}))
const issued = (id: string, ordinal: number, progress: number): VisitStampIssuedCard => ({
  cardId: 'card-1', editionId: 'ed-1', issuedCardId: id, ordinal, progress, slotCount: 10, balance: progress,
  expiresAt: null, issuedAt: '2026-04-01T01:00:00.000Z', status: progress >= 10 ? 'closed' : 'open', revision: 1, rewardGroups: groups(progress),
})
const wallet: VisitStampWallet = {
  cardId: 'card-1', friendId: 'f1', balance: 3, earnedTotal: 13, expiresAt: null, rewardRule: 'milestone', editionId: 'ed-1',
  issuedCardId: 'issued-2', progress: 3, slotCount: 10, ordinal: 2, issuedStatus: 'open', rewardGroups: groups(3), previousCards: [], hasMorePreviousCards: false,
}

beforeEach(() => {
  api.wallet.mockResolvedValue({ success: true, data: { wallet, entries: [] } })
  api.issues.mockResolvedValueOnce({ success: true, data: { items: [issued('issued-2', 2, 3)], nextCursor: 'next' } })
    .mockResolvedValue({ success: true, data: { items: [issued('issued-1', 1, 10)], nextCursor: null } })
  api.revoke.mockResolvedValue({ success: true, data: {} })
})
afterEach(() => { cleanup(); vi.clearAllMocks(); api.issues.mockReset() })

const view = (canManage = true) => render(<MilestoneCurrentCard cardId="card-1" accountId="acc-1" friendId="f1" friendName="山田" canManage={canManage} reloadKey={0} onRevoked={() => {}} />)

it('財布を作らない読み取りと発行したカードを最後まで読み、今のカードと前のカードの使える特典を出す', async () => {
  view()
  expect(await screen.findByText('使える特典 2件')).toBeTruthy()
  expect(api.wallet).toHaveBeenCalledWith('card-1', 'acc-1', 'f1')
  expect(api.issues).toHaveBeenCalledTimes(2)
  expect(api.issues).toHaveBeenLastCalledWith('card-1', 'acc-1', 'f1', 'next')
})

it('失効は「…」から窓を開き、選んだ1枚だけを送る', async () => {
  view()
  await screen.findByText('使える特典 2件')
  fireEvent.click(screen.getByRole('button', { name: /操作/ }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'カードを失効させる' }))
  fireEvent.click(await screen.findByRole('radio', { name: /1枚目のカード/ }))
  fireEvent.click(screen.getByRole('button', { name: '失効させる' }))
  await waitFor(() => expect(api.revoke).toHaveBeenCalledWith('card-1', 'f1', 'acc-1', expect.any(String), 'issued-1'))
})

it('管理できない人には失効の入口を出さない', async () => {
  view(false)
  await screen.findByText('使える特典 2件')
  const menu = screen.queryByRole('button', { name: /操作/ })
  if (menu) fireEvent.click(menu)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(screen.queryByRole('menuitem', { name: 'カードを失効させる' })).toBeNull()
})

it('前のカードが読めないときは数を推し量らず「数を確認できません」と出す', async () => {
  api.issues.mockReset()
  api.issues.mockRejectedValue(new Error('network'))
  view()
  expect(await screen.findByText('数を確認できません')).toBeTruthy()
})
