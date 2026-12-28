// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AccountEmailAttachment } from '@line-crm/shared'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, api } from '@/lib/api'
import StoreEmailFiles from './store-email-files'

const file = (over: Partial<AccountEmailAttachment> = {}): AccountEmailAttachment => ({ id: 'f1', filename: '写真.jpg', contentType: 'image/jpeg', size: 2048, access: 'view', kept: false, ...over })
const show = (files: AccountEmailAttachment[], over: Partial<Parameters<typeof StoreEmailFiles>[0]> = {}) => {
  const onSave = vi.fn().mockResolvedValue(undefined)
  render(<StoreEmailFiles accountId="A" files={files} disabled={false} canConnect onDownload={onSave} {...over} />)
  return onSave
}
const revoke = vi.fn()
beforeEach(() => { URL.createObjectURL = vi.fn(() => 'blob:photo'); URL.revokeObjectURL = revoke; revoke.mockClear() })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('写真は押すとその場で見られ、閉じると取り寄せた中身を捨てる', async () => {
  const view = vi.spyOn(api.accountEmail, 'viewAttachment').mockResolvedValue(new Blob(['x']))
  show([file()])
  fireEvent.click(screen.getByRole('button', { name: '写真.jpg を見る' }))
  expect(await screen.findByRole('img', { name: '写真.jpg' })).toBeTruthy()
  expect(view.mock.calls[0]!.slice(0, 2)).toEqual(['A', 'f1'])
  fireEvent.click(screen.getAllByRole('button', { name: '閉じる' }).at(-1)!)
  await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:photo'))
})
it('ほかのファイルは保存し、転送の店の添付は押せる物を出さない', async () => {
  const onSave = show([file({ id: 'x', filename: '名簿.xlsx', contentType: 'application/x', access: 'save' }), file({ id: 'y', filename: '転送.pdf', access: 'shop_mail' })])
  fireEvent.click(screen.getByRole('button', { name: '名簿.xlsx を保存する' }))
  await waitFor(() => expect(onSave).toHaveBeenCalledWith('x', '名簿.xlsx'))
  expect(screen.queryByRole('button', { name: /転送/ })).toBeNull()
  expect(screen.getByText(/お店のメールで見てください/)).toBeTruthy()
})
it.each([
  ['FILE_GONE', 404, /見つかりません/, 'もう一度取り寄せる'],
  ['LOGIN_FAILED', 409, /入れませんでした/, 'つなぎ直す'],
  ['NOT_FETCHED', 503, /取り寄せられませんでした/, 'もう一度取り寄せる'],
  ['FILE_UNSAFE', 422, /安全を確かめられない/, null],
] as const)('見られない時は理由と次にできる事を出す：%s', async (code, status, text, next) => {
  vi.spyOn(api.accountEmail, 'viewAttachment').mockRejectedValue(new ApiError(status, 'x', code))
  show([file()])
  fireEvent.click(screen.getByRole('button', { name: '写真.jpg を見る' }))
  expect(await screen.findByText(text)).toBeTruthy()
  for (const label of ['もう一度取り寄せる', 'つなぎ直す']) expect(screen.queryByText(label) !== null, label).toBe(label === next)
  expect(screen.queryByRole('button', { name: '保存する' })).toBeNull()
})
it('閲覧のみの人は押せない', () => {
  show([file()], { lockedReason: '閲覧のみのため、操作できません。' })
  expect((screen.getByRole('button', { name: '写真.jpg を見る' }) as HTMLButtonElement).disabled).toBe(true)
})
