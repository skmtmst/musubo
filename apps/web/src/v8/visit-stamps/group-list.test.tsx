// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ list: vi.fn(), read: vi.fn(), save: vi.fn() }))
vi.mock('@/lib/hq-visit-stamps-api', () => ({ hqVisitStampsApi: api }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/hq/visit-stamps', useSearchParams: () => new URLSearchParams() }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ accounts: [{ id: 'a', name: '本館' }, { id: 'b', name: 'カフェ' }] }) }))
import { GroupStampListV8 } from './group-list'

const card = { id: 'g', name: 'ホテルのカード', active: true, accountIds: ['a', 'b'], people: 1512, given: 249, used: 8 }
const detail = { id: 'g', name: card.name, settings: { slotCount: 10 }, policy: { minAmountUnit: 500 }, active: true, version: 3, stores: [{ accountId: 'a', transferMode: 'move', rules: {}, version: 1, joinedAt: '' }] }
beforeEach(() => { api.list.mockResolvedValue({ success: true, data: [card] }); api.read.mockResolvedValue({ success: true, data: detail }); api.save.mockResolvedValue({ success: true, data: detail }) })
afterEach(() => { cleanup(); vi.clearAllMocks() })
async function openStop() {
  render(<GroupStampListV8 />)
  fireEvent.click(await screen.findByRole('button', { name: /ホテルのカード.*操作|操作/ }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'カードを止める' }))
  return screen.findByRole('alertdialog').catch(() => screen.findByRole('dialog'))
}

it('カードの店・人数・今月の数を出す', async () => {
  render(<GroupStampListV8 />)
  expect(await screen.findByText('本館・カフェ')).toBeTruthy()
  for (const text of ['1,512人', '249個', '8件']) expect(screen.getByText(text)).toBeTruthy()
})
it('状態の列は、止めたカードがある時だけ出す', async () => {
  const view = render(<GroupStampListV8 />)
  await screen.findByText('本館・カフェ')
  expect(screen.queryByRole('columnheader', { name: '状態' })).toBeNull()
  view.unmount()
  api.list.mockResolvedValue({ success: true, data: [card, { ...card, id: 'h', name: '止めたカード', active: false }] })
  render(<GroupStampListV8 />)
  expect(await screen.findByRole('columnheader', { name: '状態' })).toBeTruthy()
  expect(screen.getAllByText('停止中')).toHaveLength(1)
})
it('まだ無い時は、作るボタンを1つだけ出す', async () => {
  api.list.mockResolvedValue({ success: true, data: [] })
  render(<GroupStampListV8 />)
  await screen.findByText('共通のカードはまだありません')
  expect(screen.getAllByText('共通カードを作る')).toHaveLength(1)
})
it('止める時は、今の中身と版をそのまま送り、使うかだけを変える', async () => {
  const dialog = await openStop()
  expect(dialog.textContent).toContain('使用中の2店で')
  fireEvent.click(within(dialog).getByRole('button', { name: '止める' }))
  await waitFor(() => expect(api.save).toHaveBeenCalledWith('g', { name: card.name, settings: detail.settings, policy: detail.policy, active: false, expectedVersion: 3, stores: [{ accountId: 'a', transferMode: 'move' }] }))
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2))
})
it('止められなかった時は、窓を閉じずに理由を出す', async () => {
  api.save.mockRejectedValue(new Error('down'))
  const dialog = await openStop()
  fireEvent.click(within(dialog).getByRole('button', { name: '止める' }))
  await waitFor(() => expect(dialog.textContent).toContain('もう一度お試しください'))
  expect(api.list).toHaveBeenCalledTimes(1)
})
