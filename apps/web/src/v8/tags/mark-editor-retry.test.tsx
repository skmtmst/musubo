// @vitest-environment happy-dom
/*
 * 対応マークの編集で、初めの読み込みに失敗して再試行したとき、
 * 入力欄に保存済みの名前を入れる（初期値「要確認」のまま保存させない）。
 */
import React from 'react'
import { act, cleanup, render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/tags/marks/edit',
}))
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children?: React.ReactNode }) => <a href={href}>{children}</a> }))
const account = vi.hoisted(() => ({ id: 'acc' }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: account.id, loading: false }) }))
const chrome = vi.hoisted(() => ({ title: vi.fn() }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: (...args: unknown[]) => chrome.title(...args), usePageCrumbs: () => undefined }))

const net = vi.hoisted(() => ({ list: vi.fn(), update: vi.fn(), create: vi.fn(), rules: vi.fn(async () => ({ success: true, data: [] as unknown[] })), stopRule: vi.fn() }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      supportMarks: {
        ...actual.api.supportMarks,
        list: (...args: unknown[]) => net.list(...args),
        update: (...args: unknown[]) => net.update(...args),
        create: (...args: unknown[]) => net.create(...args),
        automationRules: net.rules,
        archiveAutomationRule: net.stopRule,
      },
    },
  }
})

import MarkEditor from './mark-editor'
afterEach(cleanup)

test('初めの読み込みに失敗して再試行している間は保存ボタンへ読み直し中の理由を渡し、完了後に保存済みの名前が入る', async () => {
  let resolveRetry!: (value: { success: true; data: Array<{ id: string; name: string; color: string; displayOrder: number; isDefault: boolean }> }) => void
  net.list
    .mockRejectedValueOnce(new Error('down'))
    .mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve }))
  render(<MarkEditor markId="mk1" />)
  const retry = await screen.findByRole('button', { name: /もう一度/ })
  const saveButton = screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement
  expect(saveButton.disabled).toBe(true)
  expect(saveButton.getAttribute('aria-description')).toBe('一覧を読み込めませんでした。再読み込みしてください')

  fireEvent.click(retry)
  await waitFor(() => {
    expect(saveButton.disabled).toBe(true)
    expect(saveButton.getAttribute('aria-description')).toBe('一覧を読み直しています')
    expect(saveButton.getAttribute('title')).toBe('一覧を読み直しています')
  })

  await act(async () => {
    resolveRetry({ success: true, data: [{ id: 'mk1', name: '至急', color: '#d33', displayOrder: 0, isDefault: false }] })
  })
  await waitFor(() => expect((screen.getByPlaceholderText('例：要確認') as HTMLInputElement).value).toBe('至急'))
})


test('409の比較だけでは入力と読んだ版を変えず、明示した取り込みで最新へ進む', async () => {
  net.list.mockReset().mockResolvedValue({ success: true, data: [{ id: 'mk1', name: '元の名前', color: '#2563D4', displayOrder: 0, isDefault: false, version: 1 }] })
  net.update.mockReset().mockRejectedValueOnce({ status: 409, code: 'SUPPORT_MARK_VERSION_CONFLICT', data: { latest: { name: 'ほかの人の名前', color: '#EF4B55', displayOrder: 4, version: 2 } } })
  render(<MarkEditor markId="mk1" />)
  const input = await screen.findByPlaceholderText('例：要確認') as HTMLInputElement
  await waitFor(() => expect(input.value).toBe('元の名前'))
  fireEvent.change(input, { target: { value: '自分の名前' } })
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await screen.findByRole('button', { name: '違いを比べる' })
  expect(input.value).toBe('自分の名前')
  expect(net.update).toHaveBeenCalledWith('mk1', 'acc', expect.objectContaining({ expectedVersion: 1 }))
  fireEvent.change(input, { target: { value: '比較する前にも直した名前' } })
  fireEvent.click(screen.getByRole('button', { name: '違いを比べる' }))
  const dialog = await screen.findByRole('dialog', { name: '最新の保存と比べる' })
  expect(dialog.textContent).toContain('比較する前にも直した名前')
  expect(input.value).toBe('比較する前にも直した名前')
  fireEvent.click(within(dialog).getByRole('button', { name: '最新を読み込んで続ける' }))
  await waitFor(() => expect(input.value).toBe('ほかの人の名前'))
  net.update.mockResolvedValue({ success: true, data: { id: 'mk1', version: 3 } })
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(net.update).toHaveBeenLastCalledWith('mk1', 'acc', expect.objectContaining({ expectedVersion: 2 })))
})
test('作る画面は題をトップバーへ渡し、名前・色・初期値を1回の作成で送る', async () => {
  net.list.mockReset().mockResolvedValue({ success: true, data: [{ id: 'mk1', name: '至急', color: '#d33', displayOrder: 0, isDefault: false }] })
  net.create.mockReset().mockResolvedValue({ success: true, data: { id: 'mk9' } })
  render(<MarkEditor />)
  const input = await screen.findByRole('textbox', { name: 'マーク名' }) as HTMLInputElement
  expect(chrome.title).toHaveBeenLastCalledWith('対応マークを作る')
  expect(screen.getByText('色')).toBeTruthy()
  fireEvent.change(input, { target: { value: '  折り返し待ち  ' } })
  fireEvent.click(screen.getByRole('switch', { name: '新しい友だちに最初から付ける' }))
  fireEvent.click(screen.getByRole('button', { name: '対応マークを作る' }))
  await waitFor(() => expect(net.create).toHaveBeenCalledTimes(1))
  expect(net.create).toHaveBeenCalledWith('acc', expect.objectContaining({ name: '折り返し待ち', color: expect.any(String), displayOrder: 1, isDefault: true }), expect.any(String))
})

test('編集画面の題は「対応マークを編集」', async () => {
  net.list.mockReset().mockResolvedValue({ success: true, data: [{ id: 'mk1', name: '至急', color: '#d33', displayOrder: 0, isDefault: false }] })
  render(<MarkEditor markId="mk1" />)
  await waitFor(() => expect((screen.getByPlaceholderText('例：要確認') as HTMLInputElement).value).toBe('至急'))
  expect(chrome.title).toHaveBeenLastCalledWith('対応マークを編集')
})
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))

test('きまりを止める窓に対象を示し、アカウント切替後の古い確認を拒否する', async () => {
  account.id = 'acc'
  net.list.mockReset().mockResolvedValue({ success: true, data: [{ id: 'mk1', name: '至急', color: '#d33', displayOrder: 0, isDefault: false }] })
  net.rules.mockResolvedValue({ success: true, data: [{ id: 'r1', name: '自動のきまり', version: 1, isActive: true }] })
  const view = render(<MarkEditor markId="mk1" />)
  fireEvent.click(await screen.findByRole('button', { name: 'きまり「自動のきまり」を止める' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(within(dialog).getByText('LINEアカウント')).toBeTruthy()
  expect(within(dialog).getByText('環境')).toBeTruthy()
  const button = within(dialog).getByRole('button', { name: '止める' })
  const key = Object.keys(button).find(k => k.startsWith('__reactProps$'))!
  const old = (button as unknown as Record<string, { onClick: () => void }>)[key].onClick
  account.id = 'other'; view.rerender(<MarkEditor markId="mk1" />)
  account.id = 'acc'; view.rerender(<MarkEditor markId="mk1" />)
  old()
  expect(net.stopRule).not.toHaveBeenCalled()
})

const seeded = { id: 'mark_done', name: '対応済み', storedName: '解決済', color: '#10B981', displayOrder: 2, isDefault: false, version: 1, createdAt: '2026-08-01T00:00:00.000' }
const nameField = async () => {
  const input = await screen.findByPlaceholderText('例：要確認') as HTMLInputElement
  await waitFor(() => expect(input.value).toBe('対応済み'))
  return input
}
test('初めからのマークの色だけを変えても、見せている言葉を名前として保存しない', async () => {
  net.list.mockReset().mockResolvedValue({ success: true, data: [seeded] })
  net.update.mockReset().mockResolvedValue({ success: true, data: { ...seeded, color: '#2563D4', version: 2 } })
  render(<MarkEditor markId="mark_done" />)
  const input = await nameField()
  fireEvent.click(screen.getByRole('radio', { name: '青' }))
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(net.update).toHaveBeenLastCalledWith('mark_done', 'acc', expect.objectContaining({ name: '解決済', color: '#2563D4' })))
  await waitFor(() => expect(input.value).toBe('対応済み'))
})
test('名前を書き直した時は入れた名前を保存し、次の保存でも元の名前へ戻さない', async () => {
  net.list.mockReset().mockResolvedValue({ success: true, data: [seeded] })
  const saved = Object.fromEntries(Object.entries(seeded).filter(([key]) => key !== 'storedName'))
  net.update.mockReset().mockResolvedValue({ success: true, data: { ...saved, name: '完了', version: 2 } })
  render(<MarkEditor markId="mark_done" />)
  fireEvent.change(await nameField(), { target: { value: '完了' } })
  const button = screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement
  fireEvent.click(button)
  await waitFor(() => expect(net.update).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(button.disabled).toBe(false))
  fireEvent.click(button)
  await waitFor(() => expect(net.update).toHaveBeenCalledTimes(2))
  expect(net.update.mock.calls.map(call => (call[2] as { name: string }).name)).toEqual(['完了', '完了'])
})
test('ほかの人の保存を取り込んだ後も、見せている言葉を名前として保存しない', async () => {
  net.list.mockReset().mockResolvedValue({ success: true, data: [seeded] })
  net.update.mockReset().mockRejectedValueOnce({ status: 409, code: 'SUPPORT_MARK_VERSION_CONFLICT', data: { latest: { name: '解決済', color: '#EF4B55', displayOrder: 2, version: 2 } } })
  render(<MarkEditor markId="mark_done" />)
  const input = await nameField()
  fireEvent.change(input, { target: { value: '完了' } })
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  fireEvent.click(await screen.findByRole('button', { name: '違いを比べる' }))
  fireEvent.click(within(await screen.findByRole('dialog', { name: '最新の保存と比べる' })).getByRole('button', { name: '最新を読み込んで続ける' }))
  await waitFor(() => expect(input.value).toBe('対応済み'))
  net.update.mockResolvedValue({ success: true, data: { ...seeded, version: 3 } })
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(net.update).toHaveBeenLastCalledWith('mark_done', 'acc', expect.objectContaining({ name: '解決済', expectedVersion: 2 })))
})
