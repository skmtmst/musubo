// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ stores: vi.fn(), read: vi.fn(), save: vi.fn(), create: vi.fn(), stats: vi.fn() }))
const nav = vi.hoisted(() => ({ query: '', push: vi.fn(), replace: vi.fn() }))
vi.mock('@/lib/hq-visit-stamps-api', () => ({ hqVisitStampsApi: api }))
vi.mock('next/navigation', () => ({ useRouter: () => nav, usePathname: () => '/hq/visit-stamps/edit', useSearchParams: () => new URLSearchParams(nav.query) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ accounts: [{ id: 'a', name: '本館' }, { id: 'b', name: 'カフェ' }, { id: 'c', name: 'ビストロ' }] }) }))
import { defaultSettings } from './display'
import { GroupStampEditV8 } from './group-edit'

const ok = <T,>(data: T) => ({ success: true, data })
const rules = { mode: 'amount', amountUnit: 1000, maxPerVisit: 5, rewards: [], multipliers: [], rankMultipliers: [], firstVisitBonus: 0 }
const saved = () => ({ id: 'g', name: 'ホテルのカード', settings: { ...defaultSettings(), slotCount: 10, rewards: [{ id: 'r', name: 'お茶', stamps: 5, accountIds: ['a'] }] },
  policy: { minAmountUnit: 500, maxAmountUnit: 2000, allowVisitMode: true, allowStoreRewards: true, maxStampsPerVisit: 10 }, active: true, version: 4,
  stores: [{ accountId: 'a', rules, transferMode: 'zero', version: 1, joinedAt: '' }] })
beforeEach(() => {
  nav.query = 'id=g'
  api.stores.mockResolvedValue(ok([{ accountId: 'a', state: 'group', cardId: 'g', cardName: 'ホテルのカード', people: 0 }, { accountId: 'b', state: 'own', cardId: 'x', cardName: '店のカード', people: 128 }, { accountId: 'c', state: 'group', cardId: 'h', cardName: '飲食グループ', people: 0 }]))
  api.read.mockImplementation(async () => ok(saved())); api.save.mockImplementation(async () => ok(saved())); api.create.mockImplementation(async () => ok({ ...saved(), id: 'new' })); api.stats.mockResolvedValue(ok([{ accountId: 'a', given: 612, used: 31 }]))
})
afterEach(() => { cleanup(); vi.clearAllMocks() })
const open = async (row: RegExp, title: string) => { fireEvent.click(await screen.findByRole('button', { name: row })); return screen.findByRole('dialog', { name: title }) }
const press = (area: HTMLElement, name: string) => fireEvent.click(within(area).getByRole('button', { name }))

it('店だけのカードがある店は、数を移すか選んでから足し、今の店の決め方は変えない', async () => {
  render(<GroupStampEditV8 />)
  const dialog = await open(/共通にする店/, '共通にする店')
  expect(dialog.textContent).toContain('飲食グループを使用中')
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'カフェ' }))
  const ask = await screen.findByRole('dialog', { name: 'カフェを足しますか' })
  expect(ask.textContent).toContain('いままでの数（128人）')
  press(ask, '足す'); press(dialog, '保存する')
  await waitFor(() => expect(api.save).toHaveBeenCalledWith('g', expect.objectContaining({ expectedVersion: 4, stores: [{ accountId: 'a', transferMode: 'zero' }, { accountId: 'b', transferMode: 'move' }] })))
})
it('使用中の店は、確かめてから外す。全部外すと保存しない', async () => {
  render(<GroupStampEditV8 />)
  const dialog = await open(/共通にする店/, '共通にする店')
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '本館' }))
  const ask = await screen.findByText('本館を外しますか？')
  fireEvent.click(screen.getByRole('button', { name: '外す' }))
  await waitFor(() => expect(ask.isConnected).toBe(false))
  press(dialog, '保存する')
  expect(await within(dialog).findByText('共通にする店を1つ以上選んでください')).toBeTruthy()
  expect(api.save).not.toHaveBeenCalled()
})
it('範囲の左右が逆の時は、理由を出して保存しない', async () => {
  render(<GroupStampEditV8 />)
  const dialog = await open(/店が決めてよい範囲/, '店が決めてよい範囲')
  fireEvent.change(within(dialog).getByLabelText('いちばん安い金額'), { target: { value: '3000' } })
  expect(within(dialog).getByText('左の金額を、右の金額以下にしてください')).toBeTruthy()
  press(dialog, '保存する')
  expect(api.save).not.toHaveBeenCalled()
})
it('断られた理由は窓の中に出し、入れた内容を残す', async () => {
  api.save.mockRejectedValue(Object.assign(new Error('範囲の外になる店があります：本館'), { status: 422, body: { success: false, error: '範囲の外になる店があります：本館' } }))
  render(<GroupStampEditV8 />)
  const dialog = await open(/店が決めてよい範囲/, '店が決めてよい範囲')
  fireEvent.change(within(dialog).getByLabelText('いちばん安い金額'), { target: { value: '1500' } })
  press(dialog, '保存する')
  expect(await within(dialog).findByText('保存できませんでした')).toBeTruthy()
  expect((within(dialog).getByLabelText('いちばん安い金額') as HTMLInputElement).value).toBe('1,500')
})
it('新しいカードは、店を選ぶまで始められず、選ぶと1回だけ作る', async () => {
  nav.query = ''
  render(<GroupStampEditV8 />)
  fireEvent.click(await screen.findByRole('button', { name: /このカードを始める/ }))
  const dialog = await screen.findByRole('dialog', { name: '共通にする店' })
  expect(api.create).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'カフェ' }))
  press(await screen.findByRole('dialog', { name: 'カフェを足しますか' }), '足す'); press(dialog, '保存する')
  fireEvent.click(screen.getByRole('button', { name: /このカードを始める/ }))
  await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/hq/visit-stamps/edit?id=new'))
  expect(api.create).toHaveBeenCalledTimes(1)
})
it('店ごとの数は、月を選んで店と合計を出す', async () => {
  nav.query = 'id=g&tab=stats'
  render(<GroupStampEditV8 />)
  expect(await screen.findAllByText('612個')).toHaveLength(2)
  expect(screen.getByText('1,000円で1個')).toBeTruthy()
  expect(api.stats).toHaveBeenCalledWith('g', expect.stringMatching(/^\d{4}-\d{2}$/))
})
it('ほかの人が先に保存した時はぶつかりの帯を出し、読み直せた時だけ帯を消す', async () => {
  api.save.mockRejectedValue(Object.assign(new Error('カードが更新されました。読み直してください'), { status: 409, body: { success: false, error: 'カードが更新されました。読み直してください' } }))
  render(<GroupStampEditV8 />)
  const dialog = await open(/店が決めてよい範囲/, '店が決めてよい範囲')
  fireEvent.change(within(dialog).getByLabelText('いちばん安い金額'), { target: { value: '1500' } })
  press(dialog, '保存する')
  const reread = await screen.findByRole('button', { name: '最新を読み込んで続ける' })
  api.read.mockRejectedValueOnce(new Error('通信に失敗しました'))
  fireEvent.click(reread)
  expect(await screen.findByText(/^読み直せませんでした/)).toBeTruthy()
  expect(screen.getByText('ほかの人が共通カードを先に保存しました')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '最新を読み込んで続ける' }))
  await waitFor(() => expect(screen.queryByText('ほかの人が共通カードを先に保存しました')).toBeNull())
  await waitFor(() => expect(screen.getByRole('button', { name: /店が決めてよい範囲/ }).textContent).toContain('500〜2,000円'))
  expect(screen.getByRole('button', { name: /店が決めてよい範囲/ }).textContent).not.toContain('1,500')
})
