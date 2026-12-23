// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, cleanup, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const create = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account', loading: false }) }))
vi.mock('@/components/automations/use-common-action-permission', () => ({ useCanManageCommonActions: () => true }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/api', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, commonActions: {
    ...actual.api.commonActions, create,
    resources: vi.fn().mockResolvedValue({ success: true, data: { tags: [], scenarios: [], templates: [], webhooks: [], richMenus: [], commonActions: [] } }),
  } } }
})

import { CommonActionNew } from './common-action-new'

afterEach(() => { cleanup(); vi.clearAllMocks() })

it('空の名前では欄の下だけに理由を出してフォーカスし、通信しない', async () => {
  render(<CommonActionNew />)
  await waitFor(() => expect((screen.getByRole('button', { name: '下書きを保存' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
  const name = screen.getByLabelText('共通アクション名')
  expect(document.activeElement).toBe(name)
  expect(name.getAttribute('aria-invalid')).toBe('true')
  expect(screen.getAllByText('共通アクション名を入力してください')).toHaveLength(1)
  expect(create).not.toHaveBeenCalled()
  fireEvent.change(name, { target: { value: '購入のお礼' } })
  expect(name.getAttribute('aria-invalid')).not.toBe('true')
  expect(screen.queryByText('共通アクション名を入力してください')).toBeNull()
})

it('閉じた行でも並べ替え・削除でき、保存する処理の順番に反映する', async () => {
  create.mockResolvedValue({ success: true, data: { id: 'new-action' } })
  render(<CommonActionNew />)
  await waitFor(() => expect((screen.getByRole('button', { name: '下書きを保存' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.change(screen.getByLabelText('共通アクション名'), { target: { value: '購入のお礼' } })
  fireEvent.click(screen.getByRole('button', { name: '待ち時間を入れる' }))
  fireEvent.click(screen.getByRole('button', { name: '2つ目の処理を上へ' }))
  fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  expect(create.mock.calls[0][1].actions.map((step: { type: string }) => step.type)).toEqual(['wait', 'add_tag'])
  await waitFor(() => expect((screen.getByRole('button', { name: '下書きを保存' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: '2つ目の処理を削除する' }))
  fireEvent.click(screen.getByRole('button', { name: '削除する' }))
  fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2))
  expect(create.mock.calls[1][1].actions.map((step: { type: string }) => step.type)).toEqual(['wait'])
})

it('分岐を閉じて追加し、元の順番で設定を開き、失敗時の指定と子処理を保存する', async () => {
  create.mockResolvedValue({ success: true, data: { id: 'new-action' } })
  render(<CommonActionNew />)
  await waitFor(() => expect((screen.getByRole('button', { name: '下書きを保存' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.change(screen.getByLabelText('共通アクション名'), { target: { value: '分岐の確認' } })
  fireEvent.click(screen.getByRole('button', { name: '待ち時間を入れる' }))
  fireEvent.click(screen.getByRole('button', { name: '条件で分ける', exact: true }))
  expect(screen.queryByText('条件の組み合わせ')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /3 条件で分ける/ }))
  expect(screen.getByRole('heading', { name: '3. 条件で分ける' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /3 条件で分ける/ }))
  expect(screen.queryByText('条件の組み合わせ')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '失敗したときにすること' }))
  fireEvent.click(within(screen.getByRole('option', { name: '次の処理へ進む' })).getByRole('button'))
  fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  const saved = create.mock.calls[0][1].actions
  expect(saved.map((step: { onFailure: string }) => step.onFailure)).toEqual(['continue', 'continue', 'continue'])
  expect(saved[2].params.then).toHaveLength(1)
  expect(saved[2].params.else).toHaveLength(1)
})

it('畳んだ版と使用先を同じ名前の窓から確認できる', async () => {
  render(<CommonActionNew />)
  fireEvent.click(screen.getByRole('button', { name: '版とつながる先を見る' }))
  const dialog = await screen.findByRole('dialog', { name: '版とつながる先' })
  expect(dialog.textContent).toContain('版 1 の下書き')
  expect(dialog.textContent).toContain('つながる先')
})

it('入力不足のまま下書き保存を押すと保存できません＋赤枠＋最初の不足欄へ移り、入力すると消えて保存できる', async () => {
  Element.prototype.scrollIntoView = vi.fn()
  create.mockResolvedValueOnce({ success: true, data: { id: 'new-action' } })
  render(<CommonActionNew />)
  await waitFor(() => expect((screen.getByRole('button', { name: '下書きを保存' }) as HTMLButtonElement).disabled).toBe(false))

  fireEvent.click(screen.getByRole('button', { name: '1つ目の処理を削除する' }))
  fireEvent.click(screen.getByRole('button', { name: '削除する' }))

  fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
  expect(document.querySelector('[data-missing-input]')?.textContent).toBe('保存できません。共通アクション名・処理を入れてください。')
  const name = screen.getByLabelText('共通アクション名')
  expect(document.activeElement).toBe(name)
  expect(name.getAttribute('aria-invalid')).toBe('true')
  expect(document.querySelector('[data-invalid]')).not.toBeNull()
  expect(create).not.toHaveBeenCalled()

  fireEvent.change(name, { target: { value: '購入のお礼' } })
  expect(name.getAttribute('aria-invalid')).not.toBe('true')
  expect(document.querySelector('[data-missing-input]')?.textContent).toBe('保存できません。処理を入れてください。')

  fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
  const addStep = screen.getByRole('button', { name: '処理を足す' })
  expect(document.activeElement).toBe(addStep)

  fireEvent.click(screen.getByRole('button', { name: '待ち時間を入れる' }))
  expect(document.querySelector('[data-invalid]')).toBeNull()
  expect(document.querySelector('[data-missing-input]')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
})
