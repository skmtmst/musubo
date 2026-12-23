// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import TemplateDefinitionEditor, { definitionForName, freshDefinition } from './template-definition-editor'
import { hqTemplatesApi } from '@/lib/hq-templates-api'
import type { MessageTemplateDefinition } from '@/lib/hq-templates-api'

vi.mock('@/lib/hq-templates-api', () => ({ hqTemplatesApi: { messageReferences: vi.fn(), uploadImage: vi.fn() } }))

function savedCard(): MessageTemplateDefinition {
  const base = definitionForName('template', freshDefinition('template'), '案内', '') as MessageTemplateDefinition
  return { ...base, card: { format: 'flex', title: '新商品', body: '本文', buttons: [{ id: 'b1', label: '開く', action: 'form', value: 'form-saved' }] } }
}

function renderEditor() {
  render(<TemplateDefinitionEditor type="template" value={savedCard()} disabled={false} onChange={() => undefined} />)
}

afterEach(() => { cleanup(); vi.clearAllMocks() })

test('参照先を読んでいる間は「読み込み中…」と出し、候補を確かめるよう求めない', async () => {
  vi.mocked(hqTemplatesApi.messageReferences).mockReturnValue(new Promise(() => {}))
  renderEditor()
  expect(await screen.findByText('読み込み中…')).toBeTruthy()
  expect(screen.queryByText(/保存済みの参照先/)).toBeNull()
  expect(screen.queryByText(/今は選べません/)).toBeNull()
})

test('参照先を読めなかった時は、欄に「参照先を読み込めませんでした」と出す', async () => {
  vi.mocked(hqTemplatesApi.messageReferences).mockRejectedValue(new Error('network'))
  renderEditor()
  expect(await screen.findByText('参照先を読み込めませんでした')).toBeTruthy()
  expect(screen.queryByText('参照先は今は選べません')).toBeNull()
})

test('参照先が読めて保存した先が無い時は、「参照先は今は選べません」と出す', async () => {
  vi.mocked(hqTemplatesApi.messageReferences).mockResolvedValue([{ kind: 'form', id: 'form-other', name: '別の回答', accountName: '本店' }])
  renderEditor()
  expect(await screen.findByText('参照先は今は選べません')).toBeTruthy()
})

test('参照先が読めて保存した先がある時は、その名前が出る', async () => {
  vi.mocked(hqTemplatesApi.messageReferences).mockResolvedValue([{ kind: 'form', id: 'form-saved', name: '回答', accountName: '本店' }])
  renderEditor()
  expect(await screen.findByText('回答（本店）')).toBeTruthy()
})

test('読めなかったあと再読み込みで読めたら、保存した先の名前に戻る', async () => {
  vi.mocked(hqTemplatesApi.messageReferences)
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce([{ kind: 'form', id: 'form-saved', name: '回答', accountName: '本店' }])
  renderEditor()
  expect(await screen.findByText('参照先を読み込めませんでした')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '参照先を再読み込み' }))
  expect(await screen.findByText('回答（本店）')).toBeTruthy()
  expect(screen.queryByText('参照先を読み込めませんでした')).toBeNull()
})

test('再読み込みの返事を待つ間は、再読み込みをもう一度押せない', async () => {
  vi.mocked(hqTemplatesApi.messageReferences)
    .mockRejectedValueOnce(new Error('network'))
    .mockReturnValueOnce(new Promise(() => {}))
  renderEditor()
  expect(await screen.findByText('参照先を読み込めませんでした')).toBeTruthy()
  const retry = screen.getByRole('button', { name: '参照先を再読み込み' }) as HTMLButtonElement
  fireEvent.click(retry)
  expect(retry.disabled).toBe(true)
  fireEvent.click(retry)
  expect(hqTemplatesApi.messageReferences).toHaveBeenCalledTimes(2)
})

test('画面を閉じたあとに届いた返事は捨てる', async () => {
  let fail: (reason: unknown) => void = () => {}
  vi.mocked(hqTemplatesApi.messageReferences).mockReturnValue(new Promise((_, reject) => { fail = reject }))
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const view = render(<TemplateDefinitionEditor type="template" value={savedCard()} disabled={false} onChange={() => undefined} />)
  view.unmount()
  await act(async () => { fail(new Error('late')) })
  expect(errors).not.toHaveBeenCalled()
  errors.mockRestore()
})
