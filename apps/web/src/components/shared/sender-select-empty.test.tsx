// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'

/** 送り手を1人も登録していない店では、送り手の行（選ぶ欄・表示する名前）を出さない。 */
const list = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api/helpers/gap1', () => ({ lineSenderApi: { list } }))
const { default: SenderSelect } = await import('./sender-select')

beforeEach(() => { list.mockReset() })
afterEach(() => cleanup())

it('送り手が0人・保存した送り手なし・読み込み成功のときは、何も出さない（空の箱も残さない）', async () => {
  list.mockResolvedValue({ success: true, data: [] })
  const { container } = render(<SenderSelect accountId="account" value="" onChange={vi.fn()} />)
  await waitFor(() => expect(list).toHaveBeenCalledWith('account'))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(container.innerHTML).toBe('')
  expect(screen.queryByText(/お客さまに表示する名前/)).toBeNull()
})

it('使える送り手がいない店（止めた送り手だけ）も何も出さない', async () => {
  list.mockResolvedValue({ success: true, data: [{ id: 'paused', name: '止めた送り手', status: 'paused', visibility: 'all' }] })
  const { container } = render(<SenderSelect accountId="account" value="" onChange={vi.fn()} />)
  await waitFor(() => expect(list).toHaveBeenCalled())
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(container.innerHTML).toBe('')
})

it('送り手がいる店は、選ぶ欄と「お客さまに表示する名前」を出す', async () => {
  list.mockResolvedValue({ success: true, data: [{ id: 's1', name: '本店の担当', status: 'active', visibility: 'all' }] })
  render(<SenderSelect accountId="account" value="" onChange={vi.fn()} />)
  expect((await screen.findByLabelText('お客さまに表示する送り手')).textContent).toBe('店の名前')
  expect(screen.getByLabelText('送り手を選ぶ')).toBeTruthy()
})

it('読み込みに失敗したら、送り手が0人でも知らせと名前の行を出す', async () => {
  list.mockResolvedValue({ success: false, error: 'x' })
  render(<SenderSelect accountId="account" value="" onChange={vi.fn()} />)
  expect(await screen.findByText('送り手を読み込めませんでした。店の名前で送信します。')).toBeTruthy()
  expect(screen.getByLabelText('お客さまに表示する送り手').textContent).toBe('店の名前')
})

it('保存した送り手が使えないときは、送り手が0人でも知らせを出し、選んだ送り手を残す', async () => {
  list.mockResolvedValue({ success: true, data: [] })
  const change = vi.fn()
  render(<SenderSelect accountId="account" value="old" onChange={change} preservedSender={{ id: 'old', name: '前の担当' }} unavailableNote="この送り手は今は使えません。" />)
  expect(await screen.findByText('この送り手は今は使えません。')).toBeTruthy()
  expect(screen.getByLabelText('お客さまに表示する送り手').textContent).toBe('前の担当')
  expect(change).not.toHaveBeenCalled()
})

it('消えた送り手は、送り手が0人の店でも店の名前へ戻す', async () => {
  list.mockResolvedValue({ success: true, data: [] })
  const change = vi.fn()
  render(<SenderSelect accountId="account" value="deleted" onChange={change} />)
  await waitFor(() => expect(change).toHaveBeenCalledWith(''))
})

it('見出しは欄を出す時だけ出す（見出しだけを残さない）', async () => {
  list.mockResolvedValueOnce({ success: true, data: [] })
  const empty = render(<SenderSelect heading="送る名前" layout="field" accountId="account" value="" onChange={vi.fn()} />)
  await waitFor(() => expect(list).toHaveBeenCalled())
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(empty.container.innerHTML).toBe('')
  cleanup()
  list.mockResolvedValueOnce({ success: true, data: [{ id: 's1', name: '本店の担当', status: 'active', visibility: 'all' }] })
  render(<SenderSelect heading="送る名前" layout="field" accountId="account" value="" onChange={vi.fn()} />)
  expect(await screen.findByRole('heading', { name: '送る名前' })).toBeTruthy()
})
