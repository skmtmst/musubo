// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import SetupPrecheckAnswersCard from './setup-precheck-answers'

const net = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn() }))
vi.mock('@/lib/api', () => {
  class ApiError extends Error { constructor(public status: number, message: string) { super(message) } }
  return { ApiError, api: { accountSettings: { getSetupPrecheck: net.get, saveSetupPrecheck: net.save } } }
})
const answers = { coupons: true, visitStamps: false, bookingSites: false, googleBusiness: true }
beforeEach(() => {
  vi.resetAllMocks()
  net.get.mockResolvedValue({ success: true, data: { version: 2, answers } })
  net.save.mockImplementation((_id: string, next: unknown, version: number) => Promise.resolve({ success: true, data: { version: version + 1, answers: next } }))
})
afterEach(cleanup)

it('答えた4つを出し、［変える］で同じ窓から変えられる', async () => {
  render(<SetupPrecheckAnswersCard accountId="a" canManage />)
  const card = await screen.findByRole('region', { name: '事前確認の答え' })
  await waitFor(() => expect(within(card).getAllByRole('term')).toHaveLength(4))
  expect(within(card).getAllByRole('definition').map(node => node.textContent)).toEqual(['使う', '使わない', 'つながない', 'つなぐ'])
  fireEvent.click(within(card).getByRole('button', { name: '変更する' }))
  const dialog = await screen.findByRole('dialog', { name: '事前確認' })
  await waitFor(() => expect(within(dialog).getAllByRole('group')).toHaveLength(4))
  fireEvent.click(within(within(dialog).getByRole('group', { name: /来店ポイント/ })).getByRole('radio', { name: '使う' }))
  fireEvent.click(within(dialog).getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(net.save).toHaveBeenCalledWith('a', { ...answers, visitStamps: true }, 2))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '事前確認' })).toBeNull())
  expect(within(card).getAllByRole('definition').map(node => node.textContent)).toEqual(['使う', '使う', 'つながない', 'つなぐ'])
})

it('まだ答えていない店には［答える］を出し、管理できない人には押せない理由を出す', async () => {
  net.get.mockResolvedValue({ success: true, data: { version: 0, answers: null } })
  const view = render(<SetupPrecheckAnswersCard accountId="a" canManage />)
  expect(await screen.findByText('まだ答えていません')).toBeTruthy()
  expect(screen.getByRole('button', { name: '答える' })).toBeTruthy()
  view.rerender(<SetupPrecheckAnswersCard accountId="a" canManage={false} lockedReason="オーナーか管理者に頼んでください" />)
  const locked = screen.getByRole('button', { name: '答える' }) as HTMLButtonElement
  expect(locked.disabled).toBe(true)
  expect(screen.getByText('オーナーか管理者に頼んでください')).toBeTruthy()
})
