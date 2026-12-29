// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { VisitStampIssuedCard, VisitStampRewardGroup, VisitStampWallet } from '@line-crm/shared'

const api = vi.hoisted(() => ({ wallet: vi.fn(), issues: vi.fn(), revoke: vi.fn(), operation: vi.fn(), resume: vi.fn() }))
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

const pending = () => Object.assign(new Error('処理中です'), { code: 'operation_pending', data: { operationId: 'op-1' } })

it('別の操作が進んでいると断られたら、名前入りの処理中の帯と［続ける］を出し、押すと同じ操作を進めて読み込む', async () => {
  api.wallet.mockRejectedValueOnce(pending())
  api.operation.mockResolvedValue({ success: true, data: { id: 'op-1', status: 'pending', total: 3, applied: 1 } })
  api.resume.mockResolvedValue({ success: true, data: { id: 'op-1', status: 'completed', total: 3, applied: 3 } })
  view()
  expect(await screen.findByText('処理中：山田さんの操作（1 / 3）。［続ける］で進めます')).toBeTruthy()
  expect(api.operation).toHaveBeenCalledWith('card-1', 'acc-1', 'f1', 'op-1')
  fireEvent.click(screen.getByRole('button', { name: '続ける' }))
  await waitFor(() => expect(api.resume).toHaveBeenCalledWith('card-1', 'acc-1', 'f1', 'op-1'))
  expect(await screen.findByText('使える特典 2件')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '続ける' })).toBeNull()
})

const heldOf = (operationId: string, cardId = 'card-1', friendId = 'f1') => ({ key: { operationId, cardId, accountId: 'acc-1', friendId }, friendName: '山田', what: '手入力の押印' })

it('手入力の押印で控えた操作（組がこのカードと同じ）は、表の下に処理中の帯を出す', async () => {
  api.operation.mockResolvedValue({ success: true, data: { id: 'op-2', status: 'pending', total: 2, applied: 0 } })
  render(<MilestoneCurrentCard cardId="card-1" accountId="acc-1" friendId="f1" friendName="山田" canManage reloadKey={0} held={heldOf('op-2')} onRevoked={() => {}} />)
  expect(await screen.findByText('処理中：山田さんの手入力の押印（0 / 2）。［続ける］で進めます')).toBeTruthy()
  expect(api.operation).toHaveBeenCalledWith('card-1', 'acc-1', 'f1', 'op-2')
})

it('組のカードが違う控え（旧カードの操作）は、このカードの ID で読まず続けない', async () => {
  render(<MilestoneCurrentCard cardId="card-1" accountId="acc-1" friendId="f1" friendName="山田" canManage reloadKey={0} held={heldOf('op-legacy', 'legacy-card-1')} onRevoked={() => {}} />)
  expect(await screen.findByText('使える特典 2件')).toBeTruthy()
  expect(api.operation).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: '続ける' })).toBeNull()
})

it('遅れて届いた状態は、表示している人が替わった後は出さない', async () => {
  let answer: (value: unknown) => void = () => {}
  api.operation.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
  const { rerender } = render(<MilestoneCurrentCard cardId="card-1" accountId="acc-1" friendId="f1" friendName="山田" canManage reloadKey={0} held={heldOf('op-slow')} onRevoked={() => {}} />)
  await waitFor(() => expect(api.operation).toHaveBeenCalledWith('card-1', 'acc-1', 'f1', 'op-slow'))
  rerender(<MilestoneCurrentCard cardId="card-1" accountId="acc-1" friendId="f2" friendName="佐藤" canManage reloadKey={0} held={heldOf('op-slow')} onRevoked={() => {}} />)
  await act(async () => { answer({ success: true, data: { id: 'op-slow', status: 'pending', total: 3, applied: 1 } }) })
  expect(screen.queryByText(/処理中：/)).toBeNull()
})

it('再読み込みの後に届いた古い状態は、同じ人のままでも出さない', async () => {
  let answer: (value: unknown) => void = () => {}
  api.operation.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
  const { rerender } = render(<MilestoneCurrentCard cardId="card-1" accountId="acc-1" friendId="f1" friendName="山田" canManage reloadKey={0} held={heldOf('op-old')} onRevoked={() => {}} />)
  await waitFor(() => expect(api.operation).toHaveBeenCalledWith('card-1', 'acc-1', 'f1', 'op-old'))
  rerender(<MilestoneCurrentCard cardId="card-1" accountId="acc-1" friendId="f1" friendName="山田" canManage reloadKey={1} held={null} onRevoked={() => {}} />)
  expect(await screen.findByText('使える特典 2件')).toBeTruthy()
  await act(async () => { answer({ success: true, data: { id: 'op-old', status: 'pending', total: 3, applied: 1 } }) })
  expect(screen.queryByText(/処理中：/)).toBeNull()
})

it('［続ける］は同じ描画中に2回押しても送信は1回', async () => {
  api.operation.mockResolvedValue({ success: true, data: { id: 'op-3', status: 'pending', total: 2, applied: 0 } })
  api.resume.mockImplementation(() => new Promise(() => {}))
  render(<MilestoneCurrentCard cardId="card-1" accountId="acc-1" friendId="f1" friendName="山田" canManage reloadKey={0} held={heldOf('op-3')} onRevoked={() => {}} />)
  const button = await screen.findByRole('button', { name: '続ける' })
  act(() => { button.click(); button.click() })
  expect(api.resume).toHaveBeenCalledTimes(1)
})

it('pendingOperationId は operation_pending と操作IDがそろった時だけ返す', async () => {
  const { pendingOperationId } = await import('./milestone-current-card')
  expect(pendingOperationId(pending())).toBe('op-1')
  expect(pendingOperationId(Object.assign(new Error('x'), { code: 'closure_overlap', data: { operationId: 'op-1' } }))).toBeNull()
  expect(pendingOperationId(Object.assign(new Error('x'), { code: 'operation_pending' }))).toBeNull()
})

it('まだカードを持たない友だちは前のカードをなしと表示し発行履歴を読まない', async () => {
  api.wallet.mockResolvedValue({ success: true, data: { wallet: { ...wallet, issuedCardId: undefined, ordinal: undefined, progress: 0 } } })
  api.issues.mockReset()
  api.issues.mockRejectedValue(Object.assign(new Error('カードが見つかりません'), { status: 404 }))
  view()
  expect(await screen.findByText('なし')).toBeTruthy()
  expect(api.issues).not.toHaveBeenCalled()
})
