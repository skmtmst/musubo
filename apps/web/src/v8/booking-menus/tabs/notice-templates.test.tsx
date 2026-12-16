// @vitest-environment happy-dom
import React, { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
const mocks = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), validate: vi.fn(), list: vi.fn(), folders: vi.fn(), detail: vi.fn() }))
vi.mock('@/lib/api/booking-notice-templates', () => ({ bookingNoticeApi: { get: mocks.get, save: mocks.save, validate: mocks.validate, candidates: mocks.list } }))
vi.mock('@/lib/api', () => ({ api: { templates: { list: mocks.list, get: mocks.detail }, folders: { list: mocks.folders } } }))
vi.mock('@/contexts/account-context', () => ({ useOptionalAccount: () => ({ selectedAccountId: 'a', selectedAccount: { id: 'a', name: '本店' } }) }))
import { BookingNoticeTemplates, useBookingNoticeTemplates } from './notice-templates'
const templates = [
  { id: 'text', name: '文字の案内', accountId: 'a', publishedVersion: 1, messageType: 'text', messageContent: '日時 {{var.reservation_datetime}}', messageBubbles: null, folderId: 'folder' },
  { id: 'card', name: 'カードの案内', accountId: 'a', publishedVersion: 1, messageType: 'flex', messageContent: JSON.stringify({ type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [{ type: 'text', text: 'コース {{var.course_name}}', wrap: true }] } }), messageBubbles: null, folderId: null },
  { id: 'draft', name: '下書き', accountId: 'a', publishedVersion: 0, messageType: 'text', messageContent: '下書き', folderId: null },
  { id: 'other', name: '他店', accountId: 'other', publishedVersion: 1, messageType: 'text', messageContent: '他店', folderId: null },
]
function Harness({ accountId = 'a', canEdit = true }: { accountId?: string; canEdit?: boolean }) {
  const control = useBookingNoticeTemplates(accountId)
  const [busy, setBusy] = useState(false)
  return <><BookingNoticeTemplates control={control} canEdit={canEdit} busy={busy} /><button disabled={!control.dirty || busy} onClick={async () => { setBusy(true); try { await control.save() } catch {} finally { setBusy(false) } }}>保存する</button></>
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.get.mockResolvedValue({ success: true, data: { version: 0, templates: {}, unavailable: [], names: {}, defaultPreviews: { approved: 'ご予約が確定しました。見本です' } } })
  mocks.list.mockResolvedValue({ success: true, data: { templates: templates.filter(row => row.accountId === 'a' && row.publishedVersion > 0), folders: [{ id: 'folder', name: '来店案内' }] } })
  mocks.folders.mockResolvedValue({ success: true, data: [{ id: 'folder', name: '来店案内' }] })
  mocks.detail.mockImplementation(async (id: string) => ({ success: true, data: templates.find(row => row.id === id) }))
  mocks.validate.mockImplementation(async (_account: string, id: string) => ({ success: true, data: templates.find(row => row.id === id) }))
  mocks.save.mockImplementation(async (_account: string, _version: number, selected: unknown) => ({ success: true, data: { version: 1, templates: selected, unavailable: [], names: { approved: '文字の案内' } } }))
})
afterEach(cleanup)
async function open() {
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'テンプレートを選ぶ' })).toHaveLength(9))
  fireEvent.click(screen.getAllByRole('button', { name: 'テンプレートを選ぶ' })[1]!)
  return screen.findByRole('dialog')
}
async function pickText() {
  const dialog = await open()
  fireEvent.click(within(dialog).getByRole('radio', { name: '文字の案内' }))
  fireEvent.click(within(dialog).getByRole('button', { name: 'このテンプレートを使う' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
}
it('共通の窓でフォルダから公開済みを選び、見本の日時で表示して保存する', async () => {
  render(<Harness />)
  const dialog = await open()
  expect(within(dialog).queryByRole('radio', { name: '下書き' })).toBeNull()
  expect(within(dialog).queryByRole('radio', { name: '他店' })).toBeNull()
  const nav = await within(dialog).findByRole('navigation', { name: 'フォルダ' })
  fireEvent.click(within(nav).getByRole('button', { name: /来店案内/ }))
  expect(within(dialog).queryByRole('radio', { name: 'カードの案内' })).toBeNull()
  fireEvent.click(within(dialog).getByRole('radio', { name: '文字の案内' }))
  fireEvent.click(within(dialog).getByRole('button', { name: 'このテンプレートを使う' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByText(/日時 10月2日 18:00/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(mocks.save).toHaveBeenCalledWith('a', 0, { approved: 'text' }))
})
it('カードを選ぶと文字列JSONとしてではなくカードの見本が出る', async () => {
  render(<Harness />)
  const dialog = await open()
  fireEvent.click(within(dialog).getByRole('radio', { name: 'カードの案内' }))
  fireEvent.click(within(dialog).getByRole('button', { name: 'このテンプレートを使う' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByText(/コース おまかせコース/)).toBeTruthy()
})
it('閲覧のみの変更操作は灰色と理由付きで、保存は呼ばない', async () => {
  render(<Harness canEdit={false} />)
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'テンプレートを選ぶ' })).toHaveLength(9))
  const buttons = screen.getAllByRole('button', { name: 'テンプレートを選ぶ' })
  expect(buttons[0]?.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(buttons[0]!)
  expect(screen.queryByRole('dialog')).toBeNull(); expect(mocks.validate).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled()
})
it('保存失敗でも入力を残し、同じ設定を再保存できる', async () => {
  render(<Harness />); await pickText()
  mocks.save.mockRejectedValueOnce(new Error('通信が切れました'))
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await screen.findByText(/通信が切れました 入力は残っています/)
  expect(screen.getByRole('button', { name: '文字の案内' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2))
})
it('選択時の検査失敗は下書きへ入れず、窓を残す', async () => {
  mocks.validate.mockRejectedValue(new Error('カルーセルは10枚までです'))
  render(<Harness />); const dialog = await open()
  fireEvent.click(within(dialog).getByRole('radio', { name: '文字の案内' }))
  fireEvent.click(within(dialog).getByRole('button', { name: 'このテンプレートを使う' }))
  await screen.findByText(/カルーセルは10枚までです/)
  expect(screen.getByRole('dialog')).toBeTruthy(); expect(mocks.save).not.toHaveBeenCalled()
})
it('使えないテンプレートには種類の行で警告を出し、見本も既定文に戻す', async () => {
  mocks.get.mockResolvedValue({ success: true, data: { version: 1, templates: { approved: 'text' }, unavailable: ['approved'], names: {}, defaultPreviews: { approved: 'ご予約が確定しました。見本です' } } })
  render(<Harness />)
  await screen.findByText(/選んだテンプレートが使えないので、いつもの文面で送っています/)
  expect(screen.getByText('ご予約が確定しました。見本です')).toBeTruthy()
})

it('飲食店には承認済み来店フォローを優先する説明を表示する', async () => {
  mocks.get.mockResolvedValue({ success: true, data: { version: 0, templates: {}, unavailable: [], names: {}, usesApprovedRestaurantFollowup: true } })
  render(<Harness />)
  await screen.findByText('来店フォローは承認済みのシナリオ・リマインダの本文で送ります')
  expect(screen.getByText('イベント予約の取り消し')).toBeTruthy()
})

it('保存の欄エラーを該当のお知らせへ返し、選択を残して再保存できる', async () => {
  render(<Harness />); await pickText()
  mocks.save.mockRejectedValueOnce({ status: 422, fields: { 'templates.approved': '公開中の案内を選び直してください' } })
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await screen.findByText('公開中の案内を選び直してください')
  expect(screen.getAllByRole('button', { name: 'テンプレートを選ぶ' })[1]!.getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByRole('button', { name: '文字の案内' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(screen.queryByText('公開中の案内を選び直してください')).toBeNull())
})

it('技術的な保存エラーをそのまま表示せず、選択を残して案内する', async () => {
  render(<Harness />); await pickText()
  mocks.save.mockRejectedValueOnce(new Error('API error: 500'))
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await screen.findByText(/お知らせの保存に失敗しました/)
  expect(screen.queryByText(/API error: 500/)).toBeNull()
  expect(screen.getByRole('button', { name: '文字の案内' })).toBeTruthy()
})
