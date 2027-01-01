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
it('お店が未選択なら候補を取りに行かず、選ぶと店の候補を取って本文の保存用IDを保つ', async () => {
  function Host() {
    const [ids, setIds] = useState<string[]>([]), [value, change] = useState('')
    return <HqInterpolationProvider targetAccountIds={ids} surface="hq_template"><HqInterpolationTargets accounts={[{ id: 'a', name: '見本A' }]} value={ids} onChange={setIds} /><HqMessageBody value={value} onChange={change} /><output data-testid="value">{value}</output></HqInterpolationProvider>
  }
  render(<Host />)
  expect(screen.getByRole('button', { name: '差し込む' }).getAttribute('aria-disabled')).not.toBe('true')
  expect(mocks.candidates).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '差し込みを使う配布先' }))
  const dialog = await screen.findByRole('dialog', { name: '配る先のお店を選ぶ' })
  fireEvent.click(await within(dialog).findByRole('checkbox', { name: '見本A' }))
  fireEvent.click(within(dialog).getByRole('button', { name: /^選択する（/ }))
  await waitFor(() => expect(mocks.candidates).toHaveBeenCalledTimes(1))
  expect(mocks.candidates.mock.calls[0][0]).toMatchObject({ accountId: 'a', targetAccountIds: ['a'], surface: 'hq_template' })
  fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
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
  fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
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
 fireEvent.click(screen.getAllByRole('button',{name:'差し込む'})[0])
 fireEvent.click(await screen.findByRole('button',{name:'希望の商品を差し込む'}))
 expect(mocks.references).not.toHaveBeenCalled()
 expect(mocks.candidates.mock.calls[0][0]).toMatchObject({accountId:'a',surface:'hq_template',targetAccountIds:['a']})
 expect(JSON.parse(screen.getByTestId('saved-question').textContent!)).toMatchObject({intro:'{{answer:form1:block1}}',text:'好きなもの',choices:[{key:'one',label:'A'}]})
})

it('編集可能のまま本人確認が更新されても、開いていた候補を破棄して取り直す', async () => {
 verifiedStaffRole('owner')
 render(<HqInterpolationProvider targetAccountIds={['a']} surface="hq_template"><HqMessageBody value="" onChange={()=>{}}/></HqInterpolationProvider>)
 fireEvent.click(screen.getByRole('button',{name:'差し込む'}))
 await screen.findByRole('button',{name:'希望の商品を差し込む'})
 verifiedStaffRole('owner')
 await waitFor(()=>expect(mocks.candidates).toHaveBeenCalledTimes(2))
 expect(screen.queryByRole('button',{name:'希望の商品を差し込む'})).toBeNull()
})

function StoreHost({ initial = '', ids: first = [] }: { initial?: string; ids?: string[] }) {
  const [ids, setIds] = useState<string[]>(first), [value, change] = useState(initial)
  return <HqInterpolationProvider targetAccountIds={ids} surface="hq_template"><HqInterpolationTargets accounts={[{ id: 'a', name: '見本A' }]} value={ids} onChange={setIds} /><HqMessageBody value={value} onChange={change} /><output data-testid="value">{value}</output></HqInterpolationProvider>
}
it('お店が未選択でも、どの店でも使える物を差し込める。店ごとの物は選ぶ窓へ案内する', async () => {
  render(<StoreHost />)
  fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
  const picker = await screen.findByRole('dialog', { name: '差し込む項目を選ぶ' })
  for (const label of ['LINEの表示名', 'メール', '店名', '店の電話番号', '予約ページ', '配信日：月日']) expect(within(picker).getByRole('button', { name: `${label}を差し込む` })).toBeTruthy()
  expect(within(picker).queryByText('希望の商品')).toBeNull()
  expect(within(picker).getByRole('region', { name: 'お店を選ぶと出ます' })).toBeTruthy()
  fireEvent.click(within(picker).getByRole('button', { name: '店の電話番号を差し込む' }))
  expect(screen.getByTestId('value').textContent).toBe('{{var.store_phone}}')
  expect(mocks.candidates).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
  fireEvent.click(within(await screen.findByRole('dialog', { name: '差し込む項目を選ぶ' })).getByRole('button', { name: 'お店を選ぶ' }))
  expect(await screen.findByRole('dialog', { name: '配る先のお店を選ぶ' })).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: '差し込む項目を選ぶ' })).toBeNull()
})
const ref = (request: InterpolationCandidatesRequest, token: string, label: string, disabledReason: InterpolationCandidatesResponse['candidates'][number]['disabledReason'] = null): InterpolationCandidatesResponse['candidates'][number] => ({
  id: token, token, label, category: token.startsWith('{{var') ? 'common_var' : 'friend_field', type: 'text', source: { kind: 'common_var', accountId: request.accountId, definitionId: 'd' }, disabledReason, example: null, perRecipient: false,
})
const answerWith = (...extra: Array<(request: InterpolationCandidatesRequest) => InterpolationCandidatesResponse['candidates'][number]>) => mocks.candidates.mockImplementation(async (request: InterpolationCandidatesRequest) => {
  const base = response(request)
  return { success: true, data: { ...base, candidates: [...base.candidates, ...extra.map(make => make(request))] } }
})
const COMMON_BODY = '{{name}} {{field.fixed_name}} {{account.name}} {{date:md}} {{var.store_phone}}'
it('先に入れた共通の差し込みは、お店を選んだ後も使えないとは言わない', async () => {
  const mapping = { code: 'mapping_required' as const, message: '対応がありません' }
  answerWith(request => ref(request, '{{field_ref:fixed-name:1:fixed_name}}', '名前', mapping), request => ref(request, '{{var_ref:phone:1:store_phone}}', '店の電話番号', mapping))
  render(<StoreHost initial={COMMON_BODY} ids={['a']} />)
  await waitFor(() => expect(mocks.candidates).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(screen.queryByText('差し込みの対応を確認しています…')).toBeNull())
  expect(screen.queryByText(/登録されていない|確かめられません|対応がありません/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
  fireEvent.click(await screen.findByRole('button', { name: '店の電話番号を差し込む' }))
  expect(screen.getByTestId('value').textContent).toBe(`${COMMON_BODY}{{var.store_phone}}`)
})
it('本当に使えない物は今まで通り知らせる', async () => {
  answerWith(request => ref(request, '{{var_ref:phone:1:store_phone}}', '店の電話番号', { code: 'unavailable', message: '今はこの共通情報を使えません' }), request => ref(request, '{{var_ref:hours:1:business_hours}}', '営業時間', { code: 'mapping_required', message: '対応がありません' }))
  render(<StoreHost initial="{{var.store_phone}} {{var.reservation_url}} {{var_ref:hours:1:business_hours}} {{unknown}}" ids={['a']} />)
  expect(await screen.findByText('店の電話番号：今はこの共通情報を使えません')).toBeTruthy()
  expect(screen.getByText(/^予約ページ：このお店の共通情報で、使える値を確かめられませんでした/)).toBeTruthy()
  expect(screen.getByText('営業時間：対応がありません')).toBeTruthy()
  expect(screen.getByText(/登録されていない差し込み/)).toBeTruthy()
})
it('前に保存した「お店の定義を指す差し込み」も、使える間は警告しない', async () => {
  answerWith(request => ref(request, '{{field_ref:fixed-name:1:fixed_name}}', '名前'))
  render(<StoreHost initial="{{field_ref:fixed-name:1:fixed_name}} {{field_ref:fixed-name:9:fixed_name}}" ids={['a']} />)
  /* 版が違う1つだけを知らせる。 */
  expect(await screen.findByText(/登録されていない差し込み/)).toBeTruthy()
  cleanup()
  render(<StoreHost initial="{{field_ref:fixed-name:1:fixed_name}}" ids={['a']} />)
  await waitFor(() => expect(mocks.candidates).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(screen.queryByText('差し込みの対応を確認しています…')).toBeNull())
  expect(screen.queryByText(/登録されていない差し込み/)).toBeNull()
})
it('同じ画面にお店を選ぶ欄が無い時は、渡された所へ案内する', async () => {
  const choose = vi.fn()
  render(<HqInterpolationProvider targetAccountIds={[]} surface="hq_broadcast" onChooseStore={choose}><HqMessageBody value="" onChange={() => {}} /></HqInterpolationProvider>)
  fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
  fireEvent.click(await screen.findByRole('button', { name: 'お店を選ぶ' }))
  await waitFor(() => expect(choose).toHaveBeenCalledTimes(1))
})
