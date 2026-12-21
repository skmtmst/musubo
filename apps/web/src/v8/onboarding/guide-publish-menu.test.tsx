// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/* はじめにやることの中で、リッチメニューを公開してすべての友だちのトークに出す（A02）。 */

const net = vi.hoisted(() => ({ list: vi.fn(), publish: vi.fn(), apply: vi.fn() }))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return { ...actual, api: { richMenuGroups: { list: net.list, publish: net.publish, applyToTag: net.apply, imageUrl: (key: string) => `/img/${key}` } } }
})

import { ApiError } from '@/lib/api'
import { GuidePublishMenu } from './guide-publish-menu'

const menu = (over: Record<string, unknown> = {}) => ({ id: 'm1', accountId: 'a1', name: 'お店のメニュー', size: 'large', status: 'draft', publishingAt: null, isDefaultForAll: false, thumbnailR2Key: 'thumb', ...over })
const handlers = { onLater: vi.fn(), onPublished: vi.fn(), onDone: vi.fn() }
const open = () => render(<GuidePublishMenu accountId="a1" {...handlers} />)

beforeEach(() => {
  vi.clearAllMocks()
  net.list.mockResolvedValue({ success: true, data: [menu()] })
  net.publish.mockResolvedValue({ success: true, data: { pages: [] } })
  net.apply.mockResolvedValue({ success: true, data: { mode: 'set-default', total: 0, chunks: 0 } })
})
afterEach(cleanup)

it('確認の窓に画像と表示先を出し、今の既定のメニューが無い店には入れ替えの行を出さない', async () => {
  open()
  expect(await screen.findByRole('img', { name: 'お店のメニュー' })).toBeTruthy()
  expect(screen.getByRole('dialog', { name: 'リッチメニューを公開しますか？' })).toBeTruthy()
  expect(screen.getByText('すべての友だち（既定のメニュー）')).toBeTruthy()
  expect(screen.queryByText('今のメニュー')).toBeNull()
})

it('今の既定のメニューがある店には、入れ替わるメニューの名前を出す', async () => {
  net.list.mockResolvedValue({ success: true, data: [menu(), menu({ id: 'old', name: '秋のメニュー', status: 'published', isDefaultForAll: true })] })
  open()
  expect(await screen.findByText('「秋のメニュー」と入れ替わります')).toBeTruthy()
})

it('［公開する］でLINEに登録して既定のメニューにし、完了の窓の［次へ］で進む', async () => {
  open()
  fireEvent.click(await screen.findByRole('button', { name: '公開する' }))
  expect(await screen.findByRole('dialog', { name: 'リッチメニューを公開しました' })).toBeTruthy()
  expect(net.publish).toHaveBeenCalledWith('m1', expect.any(String))
  expect(net.apply).toHaveBeenCalledWith('m1', { mode: 'set-default' })
  expect(handlers.onPublished).toHaveBeenCalledTimes(1)
  expect(screen.getByText('すべての友だちのトークに表示されます。')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '次へ' }))
  expect(handlers.onDone).toHaveBeenCalledTimes(1)
  expect(handlers.onLater).not.toHaveBeenCalled()
})

it('公開に失敗したら窓を閉じずに理由を出し、［もう一度試す］でやり直せる', async () => {
  net.publish.mockRejectedValueOnce(new ApiError(502, 'LINE error'))
  open()
  fireEvent.click(await screen.findByRole('button', { name: '公開する' }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('公開できませんでした')
  expect(screen.getByRole('link', { name: 'LINEの接続を確認する' }).getAttribute('href')).toBe('/accounts/detail?id=a1')
  expect(handlers.onPublished).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'もう一度試す' }))
  expect(await screen.findByRole('dialog', { name: 'リッチメニューを公開しました' })).toBeTruthy()
  expect(net.publish).toHaveBeenCalledTimes(2)
})

it('LINEへの登録の後で既定にできなかったときは、やり直しで登録を繰り返さない', async () => {
  net.apply.mockRejectedValueOnce(new ApiError(502, 'LINE error'))
  open()
  fireEvent.click(await screen.findByRole('button', { name: '公開する' }))
  expect((await screen.findByRole('alert')).textContent).toContain('すべての友だちのトークに出せませんでした')
  fireEvent.click(screen.getByRole('button', { name: 'もう一度試す' }))
  await waitFor(() => expect(handlers.onPublished).toHaveBeenCalledTimes(1))
  expect(net.publish).toHaveBeenCalledTimes(1)
  expect(net.apply).toHaveBeenCalledTimes(2)
})

it('権限が無いときは接続の確認ではなく、権限の理由を出す', async () => {
  net.publish.mockRejectedValueOnce(new ApiError(403, 'forbidden'))
  open()
  fireEvent.click(await screen.findByRole('button', { name: '公開する' }))
  expect((await screen.findByRole('alert')).textContent).toContain('権限がありません')
  expect(screen.queryByRole('link', { name: 'LINEの接続を確認する' })).toBeNull()
})

it('下書きが2つ以上ある店は、公開するメニューを選べる', async () => {
  net.list.mockResolvedValue({ success: true, data: [menu(), menu({ id: 'm2', name: 'シンプルなメニュー' })] })
  open()
  expect(await screen.findByLabelText('公開するメニュー')).toBeTruthy()
})

it('［あとで］は公開せず、既定のメニューの印も付けずに閉じる', async () => {
  open()
  fireEvent.click(await screen.findByRole('button', { name: 'あとで' }))
  expect(handlers.onLater).toHaveBeenCalledTimes(1)
  expect(net.publish).not.toHaveBeenCalled()
  expect(net.apply).not.toHaveBeenCalled()
})

it('既定のメニューの印は、LINEへの登録が済んでから付ける', async () => {
  const order: string[] = []
  net.publish.mockImplementation(async () => { order.push('publish'); return { success: true, data: { pages: [] } } })
  net.apply.mockImplementation(async () => { order.push('default'); return { success: true, data: { mode: 'set-default', total: 0, chunks: 0 } } })
  open()
  fireEvent.click(await screen.findByRole('button', { name: '公開する' }))
  await screen.findByRole('dialog', { name: 'リッチメニューを公開しました' })
  expect(order).toEqual(['publish', 'default'])
})

it('ボタンの先のページが未公開なら、その理由とページを開くボタンを出し、接続の確認は出さない', async () => {
  const reason = 'ボタンの先のページ「アクセス」がまだ公開されていません。中身を入れて公開してから、もう一度公開してください。'
  net.publish.mockRejectedValueOnce(new ApiError(409, reason, 'RICH_MENU_FORM_NOT_READY', { formId: 'f-access', formName: 'アクセス' }))
  open()
  fireEvent.click(await screen.findByRole('button', { name: '公開する' }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain(reason)
  const link = screen.getByRole('link', { name: 'アクセスのページを開く' })
  expect(link.getAttribute('href')).toBe('/form-submissions/edit?id=f-access&returnAccount=a1')
  expect(screen.queryByRole('link', { name: 'LINEの接続を確認する' })).toBeNull()
  expect(screen.getByRole('button', { name: 'もう一度試す' })).toBeTruthy()
})

it('実機の確認が無いときも、LINEの接続の確認は出さない', async () => {
  net.publish.mockRejectedValueOnce(new ApiError(409, 'まだ実機で見た確認がありません。スマートフォンのLINEでメニューを見て「実機で見た」を押してから、もう一度公開してください。'))
  open()
  fireEvent.click(await screen.findByRole('button', { name: '公開する' }))
  expect((await screen.findByRole('alert')).textContent).toContain('実機で見た確認がありません')
  expect(screen.queryByRole('link', { name: 'LINEの接続を確認する' })).toBeNull()
  expect(screen.queryByRole('link', { name: /のページを開く$/ })).toBeNull()
})
