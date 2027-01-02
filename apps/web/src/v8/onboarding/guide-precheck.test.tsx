// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GuidePrecheck } from './guide-precheck'

const net = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn() }))
vi.mock('@/lib/api', () => {
  class ApiError extends Error { constructor(public status: number, message: string) { super(message) } }
  return { ApiError, api: { accountSettings: { getSetupPrecheck: net.get, saveSetupPrecheck: net.save } } }
})

beforeEach(() => {
  vi.resetAllMocks()
  net.get.mockResolvedValue({ success: true, data: { version: 0, answers: null } })
  net.save.mockImplementation((_id: string, answers: unknown, version: number) => Promise.resolve({ success: true, data: { version: version + 1, answers } }))
})
afterEach(cleanup)

const group = (title: string) => screen.getByRole('group', { name: new RegExp(title) })
const choose = (title: string, choice: string) => fireEvent.click(within(group(title)).getByRole('radio', { name: choice }))
const saveButton = () => screen.getByRole('button', { name: '保存して次へ' }) as HTMLButtonElement

it('使うものを4つ聞き、全部に答えるまで保存できない', async () => {
  const onSaved = vi.fn()
  render(<GuidePrecheck accountId="a" onClose={() => {}} onSaved={onSaved} />)
  expect(await screen.findByRole('dialog', { name: '事前確認' })).toBeTruthy()
  await waitFor(() => expect(screen.getAllByRole('group')).toHaveLength(4))
  expect(group('質問 1　クーポンを使いますか？')).toBeTruthy()
  expect(group('質問 2　来店ポイント（来店スタンプ）を使いますか？')).toBeTruthy()
  expect(group('質問 3　グルメサイト・予約サイトとつなぎますか？')).toBeTruthy()
  expect(group('質問 4　Googleビジネスとつなぎますか？')).toBeTruthy()
  expect(saveButton().disabled).toBe(true)
  // Pen F7hTH②：本文の先頭に案内1行。押せない理由の補足文は出さず、操作は右寄せ。
  expect(screen.getByText('使うものを教えてください')).toBeTruthy()
  expect(screen.queryByText(/答えると保存できます/)).toBeNull()
  expect(document.querySelector('[data-footer-align="end"]')).toBeTruthy()
  choose('クーポン', '使う')
  choose('来店ポイント', '使わない')
  choose('グルメサイト', 'つなぐ')
  expect(saveButton().disabled).toBe(true)
  choose('Googleビジネス', 'つながない')
  expect(saveButton().disabled).toBe(false)
  fireEvent.click(saveButton())
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ coupons: true, visitStamps: false, bookingSites: true, googleBusiness: false }))
  expect(net.save).toHaveBeenCalledWith('a', { coupons: true, visitStamps: false, bookingSites: true, googleBusiness: false }, 0)
})

it('［キャンセル］では保存せずに閉じる（答えかけなら確かめてから）', async () => {
  const onClose = vi.fn()
  render(<GuidePrecheck accountId="a" onClose={onClose} onSaved={() => {}} />)
  await waitFor(() => expect(screen.getAllByRole('group')).toHaveLength(4))
  choose('クーポン', '使う')
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  // 答えかけのときは、消してよいかを確かめてから閉じる。
  expect(onClose).not.toHaveBeenCalled()
  fireEvent.click(await screen.findByRole('button', { name: '保存せずに閉じる' }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(net.save).not.toHaveBeenCalled()
})

it('前の答えを出して変えられ、ほかの人が先に保存していたら読み直しを促す', async () => {
  const { ApiError } = await import('@/lib/api')
  net.get.mockResolvedValue({ success: true, data: { version: 3, answers: { coupons: true, visitStamps: true, bookingSites: false, googleBusiness: true } } })
  net.save.mockRejectedValueOnce(new (ApiError as unknown as new (status: number, message: string) => Error)(409, 'ほかの人が先に保存しました。最新の答えを読み直してください。'))
  render(<GuidePrecheck accountId="a" confirmLabel="保存する" onClose={() => {}} onSaved={() => {}} />)
  await waitFor(() => expect(screen.getAllByRole('group')).toHaveLength(4))
  expect((within(group('クーポン')).getByRole('radio', { name: '使う' }) as HTMLInputElement).checked).toBe(true)
  expect((within(group('グルメサイト')).getByRole('radio', { name: 'つながない' }) as HTMLInputElement).checked).toBe(true)
  choose('クーポン', '使わない')
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(net.save).toHaveBeenCalledWith('a', { coupons: false, visitStamps: true, bookingSites: false, googleBusiness: true }, 3))
  // ぶつかったら入力を捨てずに共通の帯を出し、最新を読み込むまで保存させない。
  expect(await screen.findByText('ほかの人が先に事前確認の答えを保存しました')).toBeTruthy()
  expect((screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '最新を読み込んで続ける' }))
  await waitFor(() => expect(net.get).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(screen.queryByText('ほかの人が先に事前確認の答えを保存しました')).toBeNull())
})

it('答えを読めなかったら、もう一度読み込める', async () => {
  net.get.mockRejectedValueOnce(new Error('offline'))
  render(<GuidePrecheck accountId="a" onClose={() => {}} onSaved={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: /もう一度/ }))
  await waitFor(() => expect(screen.getAllByRole('group')).toHaveLength(4))
})
