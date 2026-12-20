// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GuideMenuPicker } from './guide-menu-picker'

const net = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), styleSave: vi.fn() }))
vi.mock('@/lib/api', () => {
  class ApiError extends Error { code?: string; constructor(public status: number, message: string) { super(message) } }
  return { ApiError, api: { accountSettings: { getSetupPrecheck: net.get, saveSetupPrecheck: net.save } } }
})
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: { save: net.styleSave } }))
vi.mock('@/hooks/use-account-style', () => ({ accountStyleUpdated: vi.fn() }))

const answers = (coupons: boolean, visitStamps: boolean) => ({ coupons, visitStamps, bookingSites: false, googleBusiness: false })
const open = () => render(<GuideMenuPicker accountId="a" version={3} step={8} total={9} onCreate={vi.fn()} onLater={vi.fn()} onClose={vi.fn()} onSaved={vi.fn()} onReload={vi.fn()} />)
const presets = (container: HTMLElement) => [...container.ownerDocument.querySelectorAll('[data-guide-menu-preset]')].map(node => node.getAttribute('data-guide-menu-preset'))

beforeEach(() => {
  vi.resetAllMocks()
  net.styleSave.mockResolvedValue({ success: true })
  net.save.mockImplementation((_id: string, next: unknown, version: number) => Promise.resolve({ success: true, data: { version: version + 1, answers: next } }))
})
afterEach(cleanup)

it('まだ答えていない店には、答えの札を出さず元の5つの形を出す', async () => {
  net.get.mockResolvedValue({ success: true, data: { version: 0, answers: null } })
  const view = open()
  await waitFor(() => expect(net.get).toHaveBeenCalledWith('a'))
  expect(presets(view.container)).toEqual(['natural', 'modern', 'gentle', 'night', 'line'])
  expect(view.container.ownerDocument.querySelector('[data-guide-menu-answers]')).toBeNull()
  expect(screen.getByText(/クーポン・ショップカードのボタンを使う場合/)).toBeTruthy()
})

it('答えが読めなくても、元の5つの形から選べる', async () => {
  net.get.mockRejectedValue(new Error('offline'))
  const view = open()
  await waitFor(() => expect(net.get).toHaveBeenCalled())
  expect(presets(view.container)).toEqual(['natural', 'modern', 'gentle', 'night', 'line'])
})

it('クーポンを使わない店には、クーポンのボタンが無い形と答えの札を出し、選ぶとその形で下書きを作る', async () => {
  net.get.mockResolvedValue({ success: true, data: { version: 1, answers: answers(false, true) } })
  const view = open()
  await waitFor(() => expect(presets(view.container)).toEqual(['natural-no-coupon', 'modern-no-coupon', 'gentle-no-coupon', 'night-no-coupon', 'line-no-coupon']))
  const strip = view.container.ownerDocument.querySelector('[data-guide-menu-answers]') as HTMLElement
  expect(strip.textContent).toContain('クーポン 使わない')
  expect(strip.textContent).toContain('来店ポイント 使う')
  expect((within(screen.getByRole('article', { name: 'モダン' })).getByRole('presentation', { hidden: true }) as HTMLImageElement).getAttribute('src')).toBe('/onboarding/restaurant-menu/modern-no-coupon.png')
  expect(screen.getByText('ショップカードのボタンを使う場合は、運用開始前に来店スタンプの設定を済ませてください')).toBeTruthy()
  fireEvent.click(within(screen.getByRole('article', { name: 'モダン' })).getByRole('button', { name: 'これにする' }))
  await waitFor(() => expect(net.styleSave).toHaveBeenCalledTimes(1))
  expect(net.styleSave.mock.calls[0][1].answers.restaurantMenuPreset).toEqual({ mode: 'configured', value: 'modern-no-coupon' })
})

it('両方使わない店には注意書きを出さず、ナチュラルと夜は残りのボタンだけの形にする', async () => {
  net.get.mockResolvedValue({ success: true, data: { version: 1, answers: answers(false, false) } })
  const view = open()
  await waitFor(() => expect(presets(view.container)).toEqual(['natural-plain', 'modern-no-coupon', 'gentle-no-coupon', 'night-plain', 'line-no-coupon']))
  expect(screen.queryByText(/運用開始前に/)).toBeNull()
})

it('［変更する］で事前確認を開き、保存するとこの窓に戻って形が変わる', async () => {
  net.get.mockResolvedValue({ success: true, data: { version: 1, answers: answers(true, true) } })
  const view = open()
  await waitFor(() => expect(view.container.ownerDocument.querySelector('[data-guide-menu-answers]')).not.toBeNull())
  fireEvent.click(screen.getByRole('button', { name: '変更する' }))
  const precheck = await screen.findByRole('dialog', { name: '事前確認' })
  const question = await within(precheck).findByRole('group', { name: /クーポンを使いますか/ })
  fireEvent.click(within(question).getByRole('radio', { name: '使わない' }))
  fireEvent.click(within(precheck).getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(presets(view.container)).toEqual(['natural-no-coupon', 'modern-no-coupon', 'gentle-no-coupon', 'night-no-coupon', 'line-no-coupon']))
  expect(screen.queryByRole('dialog', { name: '事前確認' })).toBeNull()
  expect(screen.getByRole('dialog', { name: /リッチメニューを選ぶ/ })).toBeTruthy()
})
