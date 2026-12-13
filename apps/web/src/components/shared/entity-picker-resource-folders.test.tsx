// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EntityPickerField } from './entity-picker'
import EntitySelect from './entity-select'
import { loadEntityCandidates } from './entity-remote-field'

const mocks = vi.hoisted(() => ({ folders: vi.fn(), fields: vi.fn(), automations: vi.fn(), conversions: vi.fn(), accounts: vi.fn(), accountFolders: vi.fn() }))
vi.mock('@/lib/api', () => ({
  api: { folders: { list: mocks.folders }, friendFields: { list: mocks.fields }, automations: { list: mocks.automations }, conversions: { definitions: mocks.conversions }, lineAccounts: { list: mocks.accounts }, lineAccountFolders: { list: mocks.accountFolders } },
  bookingApi: {}, eventsApi: {},
}))
vi.mock('@/contexts/account-context', () => ({ useOptionalAccount: () => ({ selectedAccountId: 'store-a' }) }))
vi.mock('./use-picker-narrow', () => ({ default: () => [() => {}, false] }))

beforeEach(() => mocks.folders.mockResolvedValue({ success: true, data: [{ id: 'folder-a', name: '基本情報' }, { id: 'empty', name: '空のフォルダ' }] }))
afterEach(() => { cleanup(); vi.resetAllMocks() })
const items = [{ id: 'name', name: 'お名前', folderId: 'folder-a' }, { id: 'memo', name: '備考', folderId: null }]

it('友だち情報欄はフォルダで絞り、取消では変更せず、確定後にも選び直せる', async () => {
  const change = vi.fn()
  const view = render(<EntityPickerField kind="friend_field" label="保存先" noun="友だち情報欄" items={items} value="memo" onChange={change} />)
  const open = () => fireEvent.click(screen.getByRole('button', { name: '保存先：変更する' }))
  open()
  await screen.findByRole('button', { name: /基本情報/ })
  expect(mocks.folders).toHaveBeenCalledWith('friend_field', 'store-a')
  fireEvent.click(screen.getByRole('button', { name: /基本情報/ }))
  expect(screen.queryByRole('radio', { name: '備考' })).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: 'お名前' }))
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  expect(change).not.toHaveBeenCalled()
  open()
  fireEvent.click(screen.getByRole('button', { name: /基本情報/ }))
  fireEvent.click(screen.getByRole('radio', { name: 'お名前' }))
  fireEvent.click(screen.getByRole('button', { name: '選択する' }))
  expect(change).toHaveBeenLastCalledWith('name')
  view.rerender(<EntityPickerField kind="friend_field" label="保存先" noun="友だち情報欄" items={items} value="name" onChange={change} />)
  open()
  fireEvent.click(screen.getByRole('button', { name: /未分類/ }))
  fireEvent.click(screen.getByRole('radio', { name: '備考' }))
  fireEvent.click(screen.getByRole('button', { name: '選択する' }))
  expect(change).toHaveBeenLastCalledWith('memo')
})

it('候補が0件でも種類に対応するフォルダを読み、空のフォルダを選べる', async () => {
  render(<EntitySelect kind="common_var" aria-label="共通情報" value="" options={[]} onChange={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: '共通情報' }))
  fireEvent.click(await screen.findByRole('button', { name: /空のフォルダ/ }))
  expect(mocks.folders).toHaveBeenCalledWith('common_var', 'store-a')
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(screen.getByRole('button', { name: '選択する' }).hasAttribute('disabled')).toBe(true)
})

it('フォルダ取得に失敗しても全候補から選べ、開き直すと再取得する', async () => {
  mocks.folders.mockRejectedValueOnce(new Error('offline'))
  render(<EntityPickerField kind="friend_field" label="保存先" noun="友だち情報欄" items={items} value="memo" onChange={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: '保存先：変更する' }))
  await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('フォルダを読み込めませんでした'))
  expect(screen.getByRole('radio', { name: 'お名前' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  fireEvent.click(screen.getByRole('button', { name: '保存先：変更する' }))
  expect(await screen.findByRole('button', { name: /基本情報/ })).toBeTruthy()
})

it('権限がなくなった後はフォルダ内で選んだ候補を確定しない', async () => {
  const change = vi.fn()
  const props = { kind: 'friend_field' as const, label: '保存先', noun: '友だち情報欄', items, value: 'memo', onChange: change }
  const view = render(<EntityPickerField {...props} />)
  fireEvent.click(screen.getByRole('button', { name: '保存先：変更する' }))
  fireEvent.click(await screen.findByRole('button', { name: /基本情報/ }))
  fireEvent.click(screen.getByRole('radio', { name: 'お名前' }))
  view.rerender(<EntityPickerField {...props} lockedReason="編集権限がありません" />)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(change).not.toHaveBeenCalled()
})

it('遠隔候補の情報欄・ルール・成果地点もフォルダ所属を失わない', async () => {
  mocks.fields.mockResolvedValue({ success: true, data: items })
  mocks.automations.mockResolvedValue({ success: true, data: items })
  mocks.conversions.mockResolvedValue({ success: true, data: { items: items.map(row => ({ ...row, status: 'active' })), pagination: {} } })
  for (const kind of ['friend_field', 'automation', 'conversion'] as const) {
    const rows = await loadEntityCandidates(kind, 'store-a')
    expect(rows.map(row => row.folderId)).toEqual(['folder-a', null])
  }
})

it('候補に付属するフォルダはAPIで上書きせず、所属が不明な候補に架空の分類を付けない', async () => {
  const view = render(<EntitySelect kind="common_var" aria-label="共通情報" value="a" onChange={() => {}}
    options={[{ value: 'a', label: '住所', folderId: 'local', folderName: 'お店の案内' }]} />)
  fireEvent.click(screen.getByRole('button', { name: '共通情報' }))
  expect(await screen.findByRole('button', { name: /お店の案内/ })).toBeTruthy()
  expect(mocks.folders).not.toHaveBeenCalled()
  cleanup()
  render(<EntitySelect kind="common_var" aria-label="共通情報" value="a" onChange={() => {}} options={[{ value: 'a', label: '住所' }]} />)
  fireEvent.click(screen.getByRole('button', { name: '共通情報' }))
  expect(screen.queryByRole('navigation', { name: 'フォルダ' })).toBeNull()
  expect(mocks.folders).not.toHaveBeenCalled()
  view.unmount()
})

it('明示された店が変わったら前の窓を閉じ、古いフォルダ応答を使わない', async () => {
  let finish: (result: unknown) => void = () => {}
  mocks.folders.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const view = render(<EntitySelect kind="common_var" accountId="a" aria-label="共通情報" value="name" onChange={() => {}} options={items.map(row => ({ ...row, value: row.id, label: row.name }))} />)
  fireEvent.click(screen.getByRole('button', { name: '共通情報' }))
  await waitFor(() => expect(mocks.folders).toHaveBeenCalledWith('common_var', 'a'))
  view.rerender(<EntitySelect kind="common_var" accountId="b" aria-label="共通情報" value="name" onChange={() => {}} options={items.map(row => ({ ...row, value: row.id, label: row.name }))} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  finish({ success: true, data: [{ id: 'old', name: '前の店の分類' }] })
  fireEvent.click(screen.getByRole('button', { name: '共通情報' }))
  await screen.findByRole('button', { name: /基本情報/ })
  expect(screen.queryByRole('button', { name: /前の店の分類/ })).toBeNull()
})

it('指定なしの行はフォルダ内にも残し、未分類の資産件数に足さない', async () => {
  const change = vi.fn()
  render(<EntitySelect kind="common_var" aria-label="共通情報" value="name" onChange={change}
    options={[{ value: '', label: '指定なし' }, ...items.map(row => ({ ...row, value: row.id, label: row.name }))]} />)
  fireEvent.click(screen.getByRole('button', { name: '共通情報' }))
  const folder = await screen.findByRole('button', { name: /基本情報/ })
  expect(screen.getByRole('button', { name: /未分類/ }).textContent).toContain('1')
  fireEvent.click(folder)
  fireEvent.click(screen.getByRole('radio', { name: '指定なし' }))
  fireEvent.click(screen.getByRole('button', { name: '選択する' }))
  expect(change).toHaveBeenCalledWith('')
})

it('所属が不明な特殊行を未分類の資産として表示しない', async () => {
  render(<EntitySelect kind="media" aria-label="動画" value="name" onChange={() => {}}
    options={[{ value: 'external', label: '今の外部動画' }, ...items.map(row => ({ ...row, value: row.id, label: row.name }))]} />)
  fireEvent.click(screen.getByRole('button', { name: '動画' }))
  await screen.findByRole('button', { name: /基本情報/ })
  fireEvent.click(screen.getByRole('button', { name: /未分類/ }))
  expect(screen.getByRole('radio', { name: '備考' })).toBeTruthy()
  expect(screen.queryByRole('radio', { name: '今の外部動画' })).toBeNull()
})

it('アカウントの所属を再取得できなければ古いフォルダを表示しない', async () => {
  mocks.accounts.mockResolvedValue({ success: true, data: [{ id: 'a', name: '見本の店', folderId: 'area' }] })
  mocks.accountFolders.mockResolvedValueOnce({ success: true, data: { folders: [{ id: 'area', name: '見本の地域', displayOrder: 0 }] } }).mockRejectedValueOnce(new Error('offline'))
  render(<EntitySelect kind="line_account" aria-label="配る先" value="a" onChange={() => {}} options={[{ value: 'a', label: '見本の店' }]} />)
  fireEvent.click(screen.getByRole('button', { name: '配る先' }))
  expect(await screen.findByRole('button', { name: /見本の地域/ })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  fireEvent.click(screen.getByRole('button', { name: '配る先' }))
  await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('フォルダを読み込めませんでした'))
  expect(screen.queryByRole('button', { name: /見本の地域/ })).toBeNull()
  expect(screen.getByRole('radio', { name: '見本の店' })).toBeTruthy()
})
