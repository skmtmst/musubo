// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FriendField, FriendFieldType } from '@line-crm/shared'
vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock() }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
import FieldEditor, { FIELD_TYPE_WORDS } from './field-editor'

afterEach(cleanup)
const types = Object.keys(FIELD_TYPE_WORDS) as FriendFieldType[]
const choiceTypes = ['select', 'multi_select']
function setup(type?: FriendFieldType, overrides: Partial<FriendField> = {}) {
  const submit = vi.fn()
  const field = type ? {
    id: 'field-1', name: '試験の項目', fieldKey: 'trial', type, options: ['選択肢A'],
    defaultValue: null, folderId: null, isPersonal: false, isStarred: true,
    ecIsMaster: false, ecFieldPath: null, source: 'manual', displayOrder: 0,
    createdAt: '', updatedAt: '', version: 1, ...overrides,
  } as FriendField : undefined
  render(<FieldEditor mode={type ? 'edit' : 'create'} field={field} folders={[]} foldersState="ready" siblings={[]} siblingsReady saving={false} backHref="/tags?tab=fields" onCancel={vi.fn()} onSubmit={submit} />)
  return submit
}
function choose(type: FriendFieldType) {
  if (!screen.queryByRole('radio', { name: FIELD_TYPE_WORDS[type], exact: true })) {
    fireEvent.click(screen.getByRole('button', { name: 'ほかの種類を見る' }))
  }
  fireEvent.click(screen.getByRole('radio', { name: FIELD_TYPE_WORDS[type], exact: true }))
}

describe('種類に合う選択肢だけ表示する', () => {
  it.each(types)('作成: %s の選択肢の表示と保存', type => {
    const submit = setup()
    choose(type)
    expect(screen.queryByRole('textbox', { name: '選択肢 1' }) !== null).toBe(choiceTypes.includes(type))
    expect(screen.queryByRole('button', { name: '選択肢を足す' }) !== null).toBe(choiceTypes.includes(type))
    expect(screen.queryByRole('heading', { name: '値の扱い' }) !== null).toBe(choiceTypes.includes(type))
    expect(screen.queryByText('「1つ選ぶ」「いくつでも選ぶ」のときは選択肢を並べます。')).toBeNull()
    if (['image', 'pdf'].includes(type)) {
      expect(screen.queryByRole('heading', { name: '既定値の設定' })).toBeNull()
      expect(screen.queryByRole('textbox', { name: '既定値', exact: true })).toBeNull()
    } else if (!choiceTypes.includes(type)) {
      expect(screen.getByRole('heading', { name: '既定値の設定' })).toBeTruthy()
      expect((screen.getByRole('textbox', { name: '既定値', exact: true }) as HTMLInputElement).disabled).toBe(false)
    }
    fireEvent.change(screen.getByLabelText('項目名'), { target: { value: '試験の項目' } })
    fireEvent.change(screen.getByLabelText('差し込みの名前（英字）'), { target: { value: 'trial' } })
    if (choiceTypes.includes(type)) fireEvent.change(screen.getByRole('textbox', { name: '選択肢 1' }), { target: { value: '選択肢A' } })
    fireEvent.click(screen.getByRole('button', { name: '項目を作る' }))
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type, options: choiceTypes.includes(type) ? ['選択肢A'] : null, defaultValue: null }), expect.any(String))
  })
  it.each(types)('編集: %s は種類を変えず、合う選択肢だけ表示・保存', type => {
    const submit = setup(type)
    expect(screen.queryByRole('textbox', { name: '選択肢 1' }) !== null).toBe(choiceTypes.includes(type))
    expect((screen.getByRole('radio', { name: FIELD_TYPE_WORDS[type], exact: true }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getAllByRole('radio').every(node => (node as HTMLInputElement).disabled)).toBe(true)
    expect(screen.queryByRole('button', { name: 'ほかの種類を見る' })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: type === 'number' ? '1行テキスト' : '数', exact: true }))
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type, options: choiceTypes.includes(type) ? ['選択肢A'] : null }), expect.any(String))
  })
  it('種類を変えると古い既定値を消し、隠れた選択肢は送らない', () => {
    const submit = setup()
    fireEvent.change(screen.getByLabelText('項目名'), { target: { value: '試験の項目' } })
    fireEvent.change(screen.getByLabelText('差し込みの名前（英字）'), { target: { value: 'trial' } })
    choose('multi_select')
    fireEvent.change(screen.getByRole('textbox', { name: '選択肢 1' }), { target: { value: '選択肢A' } })
    fireEvent.click(screen.getByRole('checkbox', { name: '選択肢A' }))
    choose('number')
    fireEvent.click(screen.getByRole('button', { name: '項目を作る' }))
    expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'number', options: null, defaultValue: null }), expect.any(String))
    choose('select')
    fireEvent.click(screen.getByRole('button', { name: '項目を作る' }))
    expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'select', options: ['選択肢A'], defaultValue: null }), expect.any(String))
  })
})

it('残りの種類も同じカードで広げ、選択後に閉じても選択中の種類を残す', () => {
  setup()
  expect(screen.getAllByRole('radio')).toHaveLength(6)
  const expand = screen.getByRole('button', { name: 'ほかの種類を見る' })
  expect(expand.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(expand)
  expect(expand.getAttribute('aria-expanded')).toBe('true')
  const radios = screen.getAllByRole('radio') as HTMLInputElement[]
  expect(radios).toHaveLength(14)
  expect(new Set(radios.map(node => node.name)).size).toBe(1)
  choose('email')
  fireEvent.click(screen.getByRole('button', { name: 'ほかの種類を閉じる' }))
  expect((screen.getByRole('radio', { name: 'メール', exact: true }) as HTMLInputElement).checked).toBe(true)
  expect(screen.queryByRole('radio', { name: 'PDF', exact: true })).toBeNull()
})

it('同じ種類のカードをもう一度押しても入力済みの既定値を消さない', () => {
  const submit = setup()
  fireEvent.change(screen.getByLabelText('項目名'), { target: { value: '試験の項目' } })
  fireEvent.change(screen.getByLabelText('差し込みの名前（英字）'), { target: { value: 'trial' } })
  fireEvent.change(screen.getByRole('textbox', { name: '既定値', exact: true }), { target: { value: '残す値' } })
  fireEvent.click(screen.getByRole('radio', { name: '1行テキスト', exact: true }).closest('label')!)
  fireEvent.click(screen.getByRole('button', { name: '項目を作る' }))
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ defaultValue: '残す値' }), expect.any(String))
})


it('選択肢不足の理由は、選択式をやめたら消えて保存できる', () => {
  const submit = setup()
  fireEvent.change(screen.getByLabelText('項目名'), { target: { value: '試験の項目' } })
  fireEvent.change(screen.getByLabelText('差し込みの名前（英字）'), { target: { value: 'trial' } })
  choose('select')
  fireEvent.click(screen.getByRole('button', { name: '項目を作る' }))
  expect(screen.getByText('選択肢を1つ以上入力してください')).toBeTruthy()
  choose('text')
  expect(screen.queryByText('選択肢を1つ以上入力してください')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '項目を作る' }))
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type: 'text', options: null }), expect.any(String))
})

it.each([
  ['text', 'いつもの値', 'いつもの値'],
  ['number', '0', '0'],
  ['date', '2000-01-02', '2000-01-02'],
  ['time', '09:30', '09:30'],
  ['select', 'opt-a', '選択肢A'],
  ['multi_select', '["opt-a"]', ['選択肢A']],
] as const)('編集で既存の %s の既定値を保持する', (type, stored, expected) => {
  const submit = setup(type, { defaultValue: stored, optionDefinitions: [{ id: 'opt-a', label: '選択肢A' }], value: '既存の友だちの値' })
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type, defaultValue: expected }), expect.any(String))
  expect(submit.mock.calls[0][0]).not.toHaveProperty('value')
})
