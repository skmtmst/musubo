// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EVENT_DEFAULT_DRAFT } from '@/components/events/event-draft-shared'

const listTags = vi.hoisted(() => vi.fn())
const updateEvent = vi.hoisted(() => vi.fn())
const createEvent = vi.hoisted(() => vi.fn())

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccount: { id: 'acc-1', name: '見本の店', liffId: 'liff-1' },
    accounts: [{ id: 'acc-1', name: '見本の店', country: null, isActive: true }],
  }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/v8/booking-payments/public/menu-payment/index', () => ({
  MenuPaymentCard: () => null,
  PaymentConflictError: class extends Error {},
  useMenuPayment: () => ({ dirty: false, save: vi.fn() }),
}))
vi.mock('./makeup-rule-section', () => ({ MakeupRuleSection: () => null }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: { ...actual.api, tags: { ...actual.api.tags, list: listTags } },
    eventsApi: {
      ...actual.eventsApi,
      getEvent: vi.fn().mockResolvedValue({ ...EVENT_DEFAULT_DRAFT, id: 'ev-1', name: '体験レッスン', version: 2, visible_tag_id: 'tag-vip' }),
      listSlots: vi.fn().mockResolvedValue({ items: [] }),
      updateEvent,
      createEvent,
    },
  }
})

import EventForm from './edit-form'

beforeEach(() => {
  listTags.mockReset()
  updateEvent.mockReset().mockResolvedValue({ ...EVENT_DEFAULT_DRAFT, id: 'ev-1', name: '体験レッスン', version: 3 })
  createEvent.mockReset().mockResolvedValue({ id: 'ev-new' })
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(cleanup)

async function openPublishTab() {
  render(<EventForm accountId="acc-1" eventId="ev-1" />)
  await screen.findByLabelText('イベント名')
  fireEvent.click(screen.getByRole('tab', { name: '3. 公開設定' }))
  await screen.findByLabelText('公開対象')
}

it('タグの一覧を読めなかった時は、公開対象に「読み込めませんでした」と出し、選んでいたタグを外さない', async () => {
  listTags.mockRejectedValue(new Error('network'))
  await openPublishTab()
  expect(await screen.findByText('タグを読み込めませんでした')).toBeTruthy()
  expect(screen.queryByText('タグは今は選べません')).toBeNull()
  expect(screen.queryByText(/外しました/)).toBeNull()
})

it('タグの一覧が返事で失敗を返した時も「読み込めませんでした」と出す', async () => {
  listTags.mockResolvedValue({ success: false, error: 'boom' })
  await openPublishTab()
  expect(await screen.findByText('タグを読み込めませんでした')).toBeTruthy()
  expect(screen.queryByText('タグは今は選べません')).toBeNull()
})

it('タグの一覧を読んでいる間は「読み込み中…」と出し、今は選べないとは言わない', async () => {
  listTags.mockReturnValue(new Promise(() => {}))
  await openPublishTab()
  expect(await screen.findByText('読み込み中…')).toBeTruthy()
  expect(screen.queryByText(/今は選べません/)).toBeNull()
})

it('タグの一覧が読めて選んでいたタグがある時は、その名前が出る', async () => {
  listTags.mockResolvedValue({ success: true, data: [{ id: 'tag-vip', name: '常連' }] })
  await openPublishTab()
  expect(await screen.findByText('常連 を持つ人だけ')).toBeTruthy()
})

it('別のアカウントへ切り替えてタグを読めなかった時、前のアカウントのタグを候補に残さず、選んでいたタグも外さない', async () => {
  listTags.mockImplementation(async (params?: { accountId?: string }) => params?.accountId === 'acc-1'
    ? { success: true, data: [{ id: 'tag-vip', name: '常連' }, { id: 'tag-old', name: '前の店のタグ' }] }
    : { success: false, error: 'boom' })
  const view = render(<EventForm accountId="acc-1" eventId="ev-1" />)
  await screen.findByLabelText('イベント名')
  fireEvent.click(screen.getByRole('tab', { name: '3. 公開設定' }))
  expect(await screen.findByText('常連 を持つ人だけ')).toBeTruthy()
  view.rerender(<EventForm accountId="acc-2" eventId="ev-1" />)
  expect(await screen.findByText('タグを読み込めませんでした')).toBeTruthy()
  fireEvent.click(document.querySelector<HTMLElement>('#ev-visible-tag, button[aria-label^="公開対象："]')!)
  expect(screen.queryByText('前の店のタグ を持つ人だけ')).toBeNull()
  expect(screen.queryByText(/外しました/)).toBeNull()
})

function pressSave(name = '公開設定を保存する') {
  fireEvent.click(screen.getByRole('button', { name }))
}

function chooseVisible(name: string) {
  fireEvent.click(document.querySelector<HTMLElement>('#ev-visible-tag, button[aria-label^="公開対象："]')!)
  const dialog = screen.getAllByRole('dialog').at(-1)!
  fireEvent.click(within(dialog).getByRole('radio', { name: new RegExp(name) }))
  fireEvent.click(within(dialog).getByRole('button', { name: '選択する' }))
}

it('タグを最後まで読めて保存した公開対象が無い時は、外さずに選び直しを求め、選び直すまで保存しない', async () => {
  listTags.mockResolvedValue({ success: true, data: [{ id: 'tag-other', name: '新規' }] })
  await openPublishTab()
  expect(await screen.findByText('タグは今は選べません')).toBeTruthy()
  expect(screen.queryByText(/外しました/)).toBeNull()
  pressSave()
  expect((await screen.findByRole('alert')).textContent).toContain('公開対象のタグが今のアカウントにありません。選び直してください。')
  expect(updateEvent).not.toHaveBeenCalled()
})

it('無くなった公開対象を「友だち全員」へ選び替えた時だけ、全員に公開する形で保存する', async () => {
  listTags.mockResolvedValue({ success: true, data: [{ id: 'tag-other', name: '新規' }] })
  await openPublishTab()
  await screen.findByText('タグは今は選べません')
  chooseVisible('友だち全員')
  pressSave()
  await waitFor(() => expect(updateEvent).toHaveBeenCalledTimes(1))
  expect(updateEvent.mock.calls[0][2]).toMatchObject({ visible_tag_id: null })
})

it('タグの一覧を読めなかった時は断定せず保存でき、保存した公開対象はそのまま送る', async () => {
  listTags.mockRejectedValue(new Error('network'))
  await openPublishTab()
  await screen.findByText('タグを読み込めませんでした')
  pressSave()
  await waitFor(() => expect(updateEvent).toHaveBeenCalledTimes(1))
  expect(updateEvent.mock.calls[0][2]).toMatchObject({ visible_tag_id: 'tag-vip' })
})

it('別のアカウントへ切り替えて読めた一覧に選んでいたタグが無い時は、外さずに選び直すまで保存しない', async () => {
  listTags.mockImplementation(async (params?: { accountId?: string }) => params?.accountId === 'acc-1'
    ? { success: true, data: [{ id: 'tag-vip', name: '常連' }] }
    : { success: true, data: [{ id: 'tag-b', name: '別の店のタグ' }] })
  const view = render(<EventForm accountId="acc-1" eventId="ev-1" />)
  await screen.findByLabelText('イベント名')
  fireEvent.click(screen.getByRole('tab', { name: '3. 公開設定' }))
  expect(await screen.findByText('常連 を持つ人だけ')).toBeTruthy()
  view.rerender(<EventForm accountId="acc-2" eventId="ev-1" />)
  expect(await screen.findByText('タグは今は選べません')).toBeTruthy()
  expect(screen.queryByText(/外しました/)).toBeNull()
  pressSave()
  expect((await screen.findByRole('alert')).textContent).toContain('公開対象のタグが今のアカウントにありません。')
  expect(updateEvent).not.toHaveBeenCalled()
  chooseVisible('別の店のタグ')
  pressSave()
  await waitFor(() => expect(updateEvent).toHaveBeenCalledTimes(1))
  expect(updateEvent.mock.calls[0][2]).toMatchObject({ visible_tag_id: 'tag-b' })
})

it('タグを読んでいる間・読めなかった時は、窓を開いても「友だち全員」だけを選べず、確定もできない', async () => {
  listTags.mockReturnValueOnce(new Promise(() => {}))
  await openPublishTab()
  fireEvent.click(document.getElementById('ev-visible-tag')!)
  let dialog = screen.getAllByRole('dialog').at(-1)!
  expect(within(dialog).queryByRole('radio', { name: /友だち全員/ })).toBeNull()
  expect((within(dialog).getByRole('button', { name: '選択する' }) as HTMLButtonElement).disabled).toBe(true)
  cleanup()

  listTags.mockReset().mockRejectedValueOnce(new Error('network')).mockResolvedValue({ success: true, data: [{ id: 'tag-vip', name: '常連' }] })
  await openPublishTab()
  await screen.findByText('タグを読み込めませんでした')
  fireEvent.click(document.getElementById('ev-visible-tag')!)
  dialog = screen.getAllByRole('dialog').at(-1)!
  expect(within(dialog).queryByRole('radio', { name: /友だち全員/ })).toBeNull()
  expect((within(dialog).getByRole('button', { name: '選択する' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(within(dialog).getByRole('button', { name: /もう一度/ }))
  expect(await within(screen.getAllByRole('dialog').at(-1)!).findByRole('radio', { name: /常連/ })).toBeTruthy()
  pressSave()
  await waitFor(() => expect(updateEvent).toHaveBeenCalledTimes(1))
  expect(updateEvent.mock.calls[0][2]).toMatchObject({ visible_tag_id: 'tag-vip' })
})
