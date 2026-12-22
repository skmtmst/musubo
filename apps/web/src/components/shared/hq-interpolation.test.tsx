// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { InterpolationCandidatesRequest, InterpolationCandidatesResponse } from '@line-crm/shared'
const mocks = vi.hoisted(() => ({ candidates: vi.fn(), references: vi.fn() }))
vi.mock('@/lib/api', async original => { const actual = await original<typeof import('@/lib/api')>(); return { ...actual, api: { ...actual.api, interpolation: { candidates: mocks.candidates } } } })
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'header-shop' }) }))
vi.mock('@/components/scenarios/scenario-reference-data', () => ({ scenarioReferenceData: { tags: mocks.references, friendFields: mocks.references, scenarios: mocks.references } }))
vi.mock('@/lib/use-insert-token-names', () => ({ useInsertTokenNames: () => ({}) }))
import { HqInterpolationProvider, HqInterpolationTargets } from './hq-interpolation'
import { HqInterpolationIssues } from './hq-interpolation-issues'
import HqMessageBody from './hq-message-inserts'
import QuestionEditor, { type ScenarioQuestion } from '@/components/scenarios/question-editor'
import { previewText, runTitle, storeVarsUsed, toApiContent } from '@/v8/hq-broadcasts/model'
afterEach(() => { cleanup(); verifiedStaffRole(null); vi.clearAllMocks() })
function response(request: InterpolationCandidatesRequest): InterpolationCandidatesResponse {
  const blocked = request.targetAccountIds?.includes('b')
  return { ...request, targetAccountIds: request.targetAccountIds ?? [request.accountId], capabilities: { dateOffset: true, daysUntil: true }, candidates: [
    { id: 'name', token: '{{name}}', label: '名前', category: 'name', type: 'text', source: { kind: 'builtin', accountId: request.accountId }, disabledReason: null, example: '見本のお名前', perRecipient: true },
    { id: 'answer', token: '{{answer:form1:block1}}', label: '希望の商品', category: 'form_answer', type: 'text', source: { kind: 'form_block', accountId: request.accountId, formId: 'form1', blockId: 'block1' }, disabledReason: blocked ? { code: 'mapping_required', message: '見本Bではこの項目を使えません。' } : null, example: '見本の商品', perRecipient: true },
  ] }
}
beforeEach(() => { mocks.candidates.mockImplementation(async (request: InterpolationCandidatesRequest) => ({ success: true, data: response(request) })) })
it('配布先を選んでから候補を取り、本文の保存用IDを保つ', async () => {
  function Host() {
    const [ids, setIds] = useState<string[]>([]), [value, change] = useState('')
    return <HqInterpolationProvider targetAccountIds={ids} surface="hq_template"><HqInterpolationTargets accounts={[{ id: 'a', name: '見本A' }]} value={ids} onChange={setIds} /><HqMessageBody value={value} onChange={change} /><output data-testid="value">{value}</output></HqInterpolationProvider>
  }
  render(<Host />)
  expect(screen.getByRole('button', { name: '項目を選ぶ' }).getAttribute('aria-disabled')).toBe('true')
  expect(mocks.candidates).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '差し込みを使う配布先' }))
  const dialog = await screen.findByRole('dialog', { name: '配る先のお店を選ぶ' })
  fireEvent.click(await within(dialog).findByRole('checkbox', { name: '見本A' }))
  fireEvent.click(within(dialog).getByRole('button', { name: /^選択する（/ }))
  await waitFor(() => expect(mocks.candidates).toHaveBeenCalledTimes(1))
  expect(mocks.candidates.mock.calls[0][0]).toMatchObject({ accountId: 'a', targetAccountIds: ['a'], surface: 'hq_template' })
  fireEvent.click(screen.getByRole('button', { name: '項目を選ぶ' }))
  fireEvent.click(await screen.findByRole('button', { name: '希望の商品を差し込む' }))
  expect(screen.getByTestId('value').textContent).toBe('{{answer:form1:block1}}')
})
it('配布先を変えても定義元を自動対応させず、未対応店の理由を表示する', async () => {
  const change = vi.fn()
  const view = render(<HqInterpolationProvider targetAccountIds={['a']} surface="hq_template"><HqMessageBody value="{{answer:form1:block1}}" onChange={change} /></HqInterpolationProvider>)
  await waitFor(() => expect(mocks.candidates).toHaveBeenCalledTimes(1))
  view.rerender(<HqInterpolationProvider targetAccountIds={['b']} surface="hq_template"><HqMessageBody value="{{answer:form1:block1}}" onChange={change} /></HqInterpolationProvider>)
  await screen.findByText('希望の商品：見本Bではこの項目を使えません。')
  expect(mocks.candidates.mock.calls[1][0]).toMatchObject({ accountId: 'a', targetAccountIds: ['b'] })
  expect((screen.getByRole('textbox', { name: '本文' }) as HTMLTextAreaElement).value).toBe('{{answer:form1:block1}}')
  fireEvent.click(screen.getByRole('button', { name: '項目を選ぶ' }))
  fireEvent.click(await screen.findByRole('button', { name: /見る/ }))
  fireEvent.click(await screen.findByRole('button', { name: '希望の商品を差し込む' }))
  expect(change).not.toHaveBeenCalled()
})
it('配布済み本文を開き直しても元の参照を保ち、閲覧のみでも確認失敗と再試行を表示する', async () => {
  mocks.candidates.mockRejectedValueOnce(new Error('offline'))
  const change = vi.fn()
  render(<HqInterpolationProvider targetAccountIds={['a']} surface="hq_template"><HqMessageBody readOnly value="{{answer:form1:block1}}" onChange={change} /></HqInterpolationProvider>)
  await screen.findByText('差し込みの対応を確認できませんでした。')
  fireEvent.click(screen.getByRole('button', { name: '読み直す' }))
  await waitFor(() => expect(mocks.candidates).toHaveBeenCalledTimes(2))
  await screen.findByText('希望の商品')
  expect(change).not.toHaveBeenCalled()
})
it('空白入りの正しい記法と許可された日付は警告せず、存在しない目標日は知らせる', async () => {
  const view = render(<HqInterpolationProvider targetAccountIds={['a']} surface="hq_template"><HqInterpolationIssues value="{{ name }} {{date+999}} {{days_until:2026-02-28}}" /></HqInterpolationProvider>)
  await waitFor(() => expect(mocks.candidates).toHaveBeenCalledTimes(1))
  await act(async () => {})
  expect(screen.queryByText(/登録されていない差し込み/)).toBeNull()
  view.rerender(<HqInterpolationProvider targetAccountIds={['a']} surface="hq_template"><HqInterpolationIssues value="{{days_until:2026-02-30}}" /></HqInterpolationProvider>)
  expect(screen.getByText(/登録されていない差し込み/)).toBeTruthy()
})
it('旧い単括弧と新しい二重括弧を同じ境界で保存・プレビュー・見出しに使う', () => {
  expect(toApiContent('{店名} {{ var.store_phone }}')).toBe('{{account.name}} {{var.store_phone}}')
  expect(storeVarsUsed('{店の電話番号} {{var.reservation_url}}')).toEqual(['店の電話番号', '予約ページ'])
  expect(previewText('{{account.name}} {{var.store_phone}}', '見本のお店')).toBe('見本のお店 03-0000-0000')
  expect(runTitle('おすすめ {{answer:form1:block1}}')).toBe('おすすめ')
})

it('統括の質問で配布先を選んでも単店のタグやシナリオを読み込まず、送る前文だけを差し込む', async () => {
 function Host() {
  const [value, change] = useState<ScenarioQuestion>({tapMode:'single',text:'好きなもの',intro:'',choices:[{key:'one',label:'A',behavior:'none'}]})
  return <HqInterpolationProvider targetAccountIds={['a']} surface="hq_template"><QuestionEditor accountId={null} value={value} onChange={change}/><output data-testid="saved-question">{JSON.stringify(value)}</output></HqInterpolationProvider>
 }
 render(<Host/>)
 fireEvent.click(screen.getAllByRole('button',{name:'項目を選ぶ'})[0])
 fireEvent.click(await screen.findByRole('button',{name:'希望の商品を差し込む'}))
 expect(mocks.references).not.toHaveBeenCalled()
 expect(mocks.candidates.mock.calls[0][0]).toMatchObject({accountId:'a',surface:'hq_template',targetAccountIds:['a']})
 expect(JSON.parse(screen.getByTestId('saved-question').textContent!)).toMatchObject({intro:'{{answer:form1:block1}}',text:'好きなもの',choices:[{key:'one',label:'A'}]})
})

it('編集可能のまま本人確認が更新されても、開いていた候補を破棄して取り直す', async () => {
 verifiedStaffRole('owner')
 render(<HqInterpolationProvider targetAccountIds={['a']} surface="hq_template"><HqMessageBody value="" onChange={()=>{}}/></HqInterpolationProvider>)
 fireEvent.click(screen.getByRole('button',{name:'項目を選ぶ'}))
 await screen.findByRole('button',{name:'希望の商品を差し込む'})
 verifiedStaffRole('owner')
 await waitFor(()=>expect(mocks.candidates).toHaveBeenCalledTimes(2))
 expect(screen.queryByRole('button',{name:'希望の商品を差し込む'})).toBeNull()
})
