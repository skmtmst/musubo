// @vitest-environment happy-dom
/*
 * ファネルの段の「何をしたら進むか」は、相手（成果地点・タグ・フォーム）の一覧を読み終えるまで
 * 「ほかの条件」や「今は選べません」と決めつけず、読めなかった時は失敗と出して読み直せる。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { choiceOf } from './funnel-form'

const net = vi.hoisted(() => ({ tags: vi.fn(), forms: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }) }))
vi.mock('@/lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/api')>()), api: {
  conversions: { definitions: async () => ({ success: true, data: { items: [] } }) },
  tags: { list: (...args: unknown[]) => net.tags(...args) },
  forms: { list: (...args: unknown[]) => net.forms(...args) },
  analytics: { v6Funnels: { create: vi.fn(), createVersion: vi.fn(), get: vi.fn() } },
} }))
import FunnelFormV8 from './funnel-form'

const edit = { funnelId: 'fn1', name: '購入まで', windowDays: '30', steps: [
  { label: '入口', kind: 'friend_add', value: '', match: {} },
  { label: 'タグ', kind: 'tag', value: 'tag-vip', match: { tagId: 'tag-vip' } },
], segment: null, comparisonGroups: [], expectedVersionNumber: 1 } as unknown as React.ComponentProps<typeof FunnelFormV8>['edit']

beforeEach(() => { document.documentElement.dataset.theme = 'v8'; net.tags.mockReset(); net.forms.mockReset().mockResolvedValue({ success: true, data: [] }) })
afterEach(() => { cleanup(); delete document.documentElement.dataset.theme })

it('一覧を読み終えるまでは、選んだ相手のまま待ち「ほかの条件」にしない', () => {
  const step = { kind: 'tag', value: 'tag-vip', other: false }
  expect(choiceOf(step, [], { conversion: 'ready', tag: 'loading', form: 'ready' })).toBe('tag:tag-vip')
  expect(choiceOf(step, [], { conversion: 'ready', tag: 'error', form: 'ready' })).toBe('tag:tag-vip')
  expect(choiceOf(step, [], { conversion: 'ready', tag: 'ready', form: 'ready' })).not.toBe('tag:tag-vip')
})

it('タグを読めない時は失敗と出し、窓の「もう一度読み込む」で読み直すと名前に戻る', async () => {
  net.tags.mockResolvedValueOnce({ success: false, error: 'offline' })
  net.tags.mockResolvedValue({ success: true, data: [{ id: 'tag-vip', name: 'VIP' }] })
  render(<FunnelFormV8 accountId="account-1" edit={edit} onCancel={() => {}} onCreated={() => {}} />)
  await waitFor(() => expect(document.body.textContent).toContain('タグを読み込めませんでした'))
  expect(document.body.textContent).not.toMatch(/今は選べません|現在は選べません/)
  fireEvent.click(screen.getByRole('button', { name: '2段目で何をしたら進むか' }))
  const picker = await waitFor(() => { const dialogs = screen.getAllByRole('dialog'); const last = dialogs[dialogs.length - 1]; expect(within(last).queryByRole('button', { name: 'もう一度読み込む' })).not.toBeNull(); return last })
  fireEvent.click(within(picker).getByRole('button', { name: 'もう一度読み込む' }))
  await waitFor(() => expect(net.tags).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(document.body.textContent).not.toContain('タグを読み込めませんでした'))
})

it('タグを読めなくても、窓に失敗を出したまま予約などの条件へ変えられる', async () => {
  net.tags.mockResolvedValue({ success: false, error: 'offline' })
  render(<FunnelFormV8 accountId="account-1" edit={edit} onCancel={() => {}} onCreated={() => {}} />)
  await waitFor(() => expect(document.body.textContent).toContain('タグを読み込めませんでした'))
  fireEvent.click(screen.getByRole('button', { name: '2段目で何をしたら進むか' }))
  const picker = screen.getAllByRole('dialog').at(-1)!
  expect(within(picker).getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
  fireEvent.click(await within(picker).findByRole('radio', { name: '予約が確定した' }))
  const confirm = within(picker).getAllByRole('button').filter(button => /^(選択する|選ぶ)$/.test(button.textContent ?? '')).at(-1) as HTMLButtonElement
  expect(confirm.disabled).toBe(false)
  fireEvent.click(confirm)
  await waitFor(() => expect(screen.getByRole('button', { name: '2段目で何をしたら進むか' }).closest('[data-entity-picker-field]')?.textContent).toContain('予約が確定した'))
})

it('アカウントを切り替えて読み込み中の間は、前のアカウントのタグを窓に並べない', async () => {
  net.tags.mockResolvedValueOnce({ success: true, data: [{ id: 'tag-vip', name: 'VIP' }] })
  net.tags.mockReturnValue(new Promise(() => {}))
  const view = render(<FunnelFormV8 accountId="account-1" edit={edit} onCancel={() => {}} onCreated={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: '2段目で何をしたら進むか' }))
  const first = screen.getAllByRole('dialog').at(-1)!
  expect(await within(first).findByRole('radio', { name: 'タグ「VIP」' })).toBeTruthy()
  fireEvent.click(within(first).getByRole('button', { name: 'キャンセル' }))
  view.rerender(<FunnelFormV8 accountId="account-2" edit={edit} onCancel={() => {}} onCreated={() => {}} />)
  await waitFor(() => expect(net.tags).toHaveBeenCalledTimes(2))
  fireEvent.click(screen.getByRole('button', { name: '2段目で何をしたら進むか' }))
  const picker = screen.getAllByRole('dialog').at(-1)!
  expect(within(picker).getByRole('radio', { name: '予約が確定した' })).toBeTruthy()
  expect(within(picker).queryByRole('radio', { name: 'タグ「VIP」' })).toBeNull()
})

it('独立: 固定の条件から選び直す時も取得できなかった種類を知らせる', async () => {
  net.tags.mockResolvedValue({ success: false, error: 'offline' })
  render(<FunnelFormV8 accountId="account-1" edit={edit} onCancel={() => {}} onCreated={() => {}} />)
  await waitFor(() => expect(document.body.textContent).toContain('タグを読み込めませんでした'))
  fireEvent.click(screen.getByRole('button', { name: '1段目で何をしたら進むか' }))
  const picker = screen.getAllByRole('dialog').at(-1)!
  expect(within(picker).getByRole('radio', { name: '予約が確定した' })).toBeTruthy()
  expect(picker.textContent).toContain('タグを読み込めませんでした')
  expect(within(picker).getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
})


it('独立: フォームが無応答でも取得済みのタグを選べる', async () => {
  net.tags.mockResolvedValue({ success: true, data: [{ id: 'tag-vip', name: 'VIP' }] })
  net.forms.mockReturnValue(new Promise(() => {}))
  render(<FunnelFormV8 accountId="account-1" edit={edit} onCancel={() => {}} onCreated={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: '1段目で何をしたら進むか' }))
  const picker = screen.getAllByRole('dialog').at(-1)!
  expect(await within(picker).findByRole('radio', { name: 'タグ「VIP」' })).toBeTruthy()
})

it('独立: フォームが無応答でも失敗したタグの知らせと再試行が出る', async () => {
  net.tags.mockResolvedValue({ success: false, error: 'offline' })
  net.forms.mockReturnValue(new Promise(() => {}))
  render(<FunnelFormV8 accountId="account-1" edit={edit} onCancel={() => {}} onCreated={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: '1段目で何をしたら進むか' }))
  const picker = screen.getAllByRole('dialog').at(-1)!
  await waitFor(() => expect(picker.textContent).toContain('タグを読み込めませんでした'))
  expect(within(picker).getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
})

it('アカウントを切り替えた後に前のアカウントのタグが届いても、今のアカウントのタグだけを並べる', async () => {
  let firstDone: (value: unknown) => void = () => {}
  net.tags.mockReturnValueOnce(new Promise((resolve) => { firstDone = resolve }))
  net.tags.mockResolvedValueOnce({ success: true, data: [{ id: 'tag-b', name: '新規' }] })
  const view = render(<FunnelFormV8 accountId="account-1" edit={edit} onCancel={() => {}} onCreated={() => {}} />)
  view.rerender(<FunnelFormV8 accountId="account-2" edit={edit} onCancel={() => {}} onCreated={() => {}} />)
  await waitFor(() => expect(net.tags).toHaveBeenCalledTimes(2))
  fireEvent.click(screen.getByRole('button', { name: '1段目で何をしたら進むか' }))
  const picker = screen.getAllByRole('dialog').at(-1)!
  expect(await within(picker).findByRole('radio', { name: 'タグ「新規」' })).toBeTruthy()
  firstDone({ success: true, data: [{ id: 'tag-vip', name: 'VIP' }] })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(within(picker).queryByRole('radio', { name: 'タグ「VIP」' })).toBeNull()
  expect(within(picker).getByRole('radio', { name: 'タグ「新規」' })).toBeTruthy()
})
