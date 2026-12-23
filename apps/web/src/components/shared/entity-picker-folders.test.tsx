// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  foldersList: vi.fn(),
  tagGroupsList: vi.fn(),
  narrow: { value: false },
}))

vi.mock('@/lib/api', () => ({
  api: {
    folders: { list: mocks.foldersList },
    tagGroups: { list: mocks.tagGroupsList },
    templates: { get: vi.fn().mockResolvedValue({ success: true, data: { messageType: 'text', messageContent: '本文' } }) },
    forms: { get: vi.fn().mockResolvedValue({ success: true, data: { name: 'フォーム', layout: { pages: [] } } }) },
  },
}))
vi.mock('@/contexts/account-context', () => ({
  useOptionalAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' } }),
}))
vi.mock('./use-picker-narrow', () => ({
  default: () => [() => {}, mocks.narrow.value] as const,
}))

import { ActionAddButton } from './action-list'
import { EntityPickerDialog } from './entity-picker'
import { EntityKindPickerField } from './entity-picker-sources'

beforeEach(() => {
  mocks.narrow.value = false
  mocks.foldersList.mockResolvedValue({
    success: true,
    data: [
      { id: 'f-welcome', name: '友だち追加', color: '#059669' },
      { id: 'f-campaign', name: 'キャンペーン', color: '#2563eb' },
    ],
  })
  mocks.tagGroupsList.mockResolvedValue({
    success: true,
    data: [
      { id: 'g-rank', name: '会員ランク', color: '#087a3e' },
      { id: 'g-event', name: '来店経路', color: '#2563eb' },
    ],
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('選ぶ窓のフォルダ選択と共通化', () => {
  it('複数フォルダに属する候補はどちらのフォルダでも絞り込め、未分類には出ない', () => {
    const confirm = vi.fn()
    render(
      <EntityPickerDialog
        title="タグを選ぶ"
        folders={[
          { id: '会員', name: '会員', color: '#087a3e' },
          { id: '来店', name: '来店', color: '#2563eb' },
        ]}
        items={[
          { id: 'VIP', name: 'VIP', folderId: '会員', folderIds: ['会員', '来店'] },
          { id: '初回', name: '初回', folderId: '来店', folderIds: ['来店'] },
          { id: '分類なし', name: '分類なし', folderId: null, folderIds: [] },
        ]}
        onConfirm={confirm}
        onCancel={() => {}}
      />,
    )
    const nav = screen.getByRole('navigation', { name: 'フォルダ' })
    fireEvent.click(within(nav).getByRole('button', { name: /会員/ }))
    expect(screen.getByRole('radio', { name: 'VIP' })).toBeTruthy()
    expect(screen.queryByRole('radio', { name: '初回' })).toBeNull()
    expect(screen.queryByRole('radio', { name: '分類なし' })).toBeNull()

    fireEvent.click(within(nav).getByRole('button', { name: /来店/ }))
    expect(screen.getByRole('radio', { name: 'VIP' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: '初回' })).toBeTruthy()

    fireEvent.click(within(nav).getByRole('button', { name: /未分類/ }))
    expect(screen.queryByRole('radio', { name: 'VIP' })).toBeNull()
    expect(screen.getByRole('radio', { name: '分類なし' })).toBeTruthy()
  })

  it('幅が狭い単一選択の窓でもフォルダの切り替え欄で絞り込める', () => {
    mocks.narrow.value = true
    render(
      <EntityPickerDialog
        title="シナリオを選ぶ"
        folders={[{ id: 'f1', name: '初回案内', color: '#059669' }]}
        items={[
          { id: 's1', name: '友だち追加シナリオ', folderId: 'f1' },
          { id: 's2', name: '未分類シナリオ', folderId: null },
        ]}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    )
    expect(screen.queryByRole('navigation', { name: 'フォルダ' })).toBeNull()
    const folderTrigger = screen.getByRole('button', { name: /候補のフォルダ/ })
    fireEvent.click(folderTrigger)
    fireEvent.click(within(screen.getByRole('option', { name: /初回案内/ })).getByRole('button'))
    expect(screen.getByRole('radio', { name: '友だち追加シナリオ' })).toBeTruthy()
    expect(screen.queryByRole('radio', { name: '未分類シナリオ' })).toBeNull()
  })

  it('行うことを足す窓も種類指定でフォルダ列を出して絞り込める', async () => {
    const onAdd = vi.fn()
    render(
      <ActionAddButton
        direct
        label="タグを付ける"
        onAdd={onAdd}
        choices={[
          {
            id: 'tag',
            label: 'タグを付ける',
            make: () => ({ tagIds: [] as string[] }),
            picker: {
              title: 'タグを選ぶ',
              kind: 'tag',
              multiple: true,
              items: [
                { id: 't1', name: 'ゴールド会員', groupId: 'g-rank' },
                { id: 't2', name: '店頭QR', groupId: 'g-event' },
              ],
              apply: (item, ids) => ({ ...item, tagIds: ids }),
            },
          },
        ]}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'タグを付ける' }))
    const dialog = await screen.findByRole('dialog', { name: 'タグを選ぶ' })
    const nav = within(dialog).getByRole('navigation', { name: 'フォルダ' })
    await waitFor(() => expect(within(nav).getByRole('button', { name: /会員ランク/ })).toBeTruthy())
    fireEvent.click(within(nav).getByRole('button', { name: /会員ランク/ }))
    expect(within(dialog).getByRole('checkbox', { name: 'ゴールド会員' })).toBeTruthy()
    expect(within(dialog).queryByRole('checkbox', { name: '店頭QR' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'ゴールド会員' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '選択する（1件）' }))
    expect(onAdd).toHaveBeenCalledWith({ tagIds: ['t1'] })
  })

  it('共通の欄は渡された候補を即座に表示し、窓を開くとフォルダで絞り込める', async () => {
    const onChange = vi.fn()
    render(
      <EntityKindPickerField
        kind="scenario"
        label="シナリオ"
        options={[
          { id: 's1', name: '友だち追加の案内', folderId: 'f-welcome' },
          { id: 's2', name: '夏の案内', folderId: 'f-campaign' },
        ]}
        value=""
        onChange={onChange}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'シナリオ：選択する' }))
    const dialog = await screen.findByRole('dialog', { name: 'シナリオを選ぶ' })
    expect(within(dialog).getByRole('radio', { name: '友だち追加の案内' })).toBeTruthy()
    const nav = within(dialog).getByRole('navigation', { name: 'フォルダ' })
    await waitFor(() => expect(within(nav).getByRole('button', { name: /キャンペーン/ })).toBeTruthy())
    fireEvent.click(within(nav).getByRole('button', { name: /キャンペーン/ }))
    expect(within(dialog).queryByRole('radio', { name: '友だち追加の案内' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('radio', { name: '夏の案内' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '選択する' }))
    expect(onChange).toHaveBeenCalledWith('s2')
  })
})
