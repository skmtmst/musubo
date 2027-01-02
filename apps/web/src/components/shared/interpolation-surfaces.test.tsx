// @vitest-environment happy-dom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { countInterpolationTemplateCharacters, type BroadcastBubble, type InterpolationCandidatesRequest } from '@line-crm/shared'
const mocks = vi.hoisted(() => ({ candidates: vi.fn() }))
vi.mock('@/lib/api', async original => { const actual = await original<typeof import('@/lib/api')>(); return { ...actual, api: { ...actual.api, interpolation: { candidates: mocks.candidates } } } })
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'shop-a' }) }))
vi.mock('@/components/scenarios/scenario-reference-data', () => ({ scenarioReferenceData: { tags: async () => ({ success: true, data: [] }), friendFields: async () => ({ success: true, data: [] }), scenarios: async () => ({ success: true, data: [] }) } }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
import InterpolationInput from './interpolation-input'
import { MessageStep } from '@/v8/friend-add/editor-message'
import { EMPTY_DEFINITION } from '@/v8/friend-add/editor-model'
import QuestionEditor, { type ScenarioQuestion } from '@/components/scenarios/question-editor'
import { FollowupMessageEditor } from '@/v8/restaurant/line-followup/message-editor'
afterEach(() => { cleanup(); vi.clearAllMocks() })
beforeEach(() => {
  mocks.candidates.mockImplementation(async (request: InterpolationCandidatesRequest) => ({ success: true, data: { ...request, targetAccountIds: request.targetAccountIds ?? [request.accountId], capabilities: { dateOffset: true, daysUntil: true }, candidates: [{ id: 'answer', token: '{{answer:form1:block1}}', label: 'ご希望の商品', category: 'form_answer', type: 'text', source: { kind: 'form_block', accountId: request.accountId, formId: 'form1', blockId: 'block1' }, disabledReason: null, example: '見本の商品', perRecipient: true }] } }))
})
async function chooseFirst() {
  fireEvent.click(screen.getAllByRole('button', { name: '差し込む' })[0])
  fireEvent.click(await screen.findByRole('button', { name: 'ご希望の商品を差し込む' }))
}
it('友だち追加時の本文へ安定IDを挿入し、保存する定義を保つ', async () => {
  function Host() {
    const [definition, setDefinition] = useState({ ...EMPTY_DEFINITION, messageText: 'ようこそ' })
    return <><MessageStep accountId="shop-a" definition={definition} setDefinition={setDefinition} friendKind="first_time" scenarios={[]} canEdit /><output data-testid="saved">{definition.messageText}</output></>
  }
  render(<Host />); await chooseFirst()
  expect(screen.getByTestId('saved').textContent).toContain('{{answer:form1:block1}}')
  expect(mocks.candidates.mock.calls[0][0]).toMatchObject({ accountId: 'shop-a', surface: 'friend_add' })
})
it('質問の前文だけを書き換え、質問文と照合用の選択肢を変更しない', async () => {
  function Host() {
    const [value, setValue] = useState<ScenarioQuestion>({ tapMode: 'single', text: 'どれですか', intro: 'こんにちは', choices: [{ key: 'choice-a', label: 'A', behavior: 'none', userMessage: 'Aを選ぶ' }] })
    return <><QuestionEditor accountId="shop-a" value={value} onChange={setValue} /><output data-testid="saved">{JSON.stringify(value)}</output></>
  }
  render(<Host />); await chooseFirst()
  const value = JSON.parse(screen.getByTestId('saved').textContent!)
  expect(value.intro).toContain('{{answer:form1:block1}}')
  expect(value.text).toBe('どれですか')
  expect(value.choices[0]).toMatchObject({ key: 'choice-a', label: 'A', userMessage: 'Aを選ぶ' })
  expect(mocks.candidates).toHaveBeenCalledTimes(1)
  expect(mocks.candidates.mock.calls[0][0]).toMatchObject({ surface: 'scenario_question' })
})
it('来店フォローは上のボタン列に［差し込む］を並べて本文枠の下には行を置かず、対象のお店と予約用の利用先で候補を取得する', async () => {
  function Host() {
    const [bubbles, setBubbles] = useState<BroadcastBubble[]>([{ id: 'body-a', type: 'text', content: { text: 'ご来店ありがとうございます' } }])
    return <><FollowupMessageEditor trigger="post_visit" sources={{ reviewUrl: null, couponsOff: false }} featureOff={() => false} onFeatureBlocked={() => {}} accountId="shop-a" storeName="見本のお店" bubbles={bubbles} onChange={setBubbles} /><output data-testid="saved">{JSON.stringify(bubbles)}</output></>
  }
  const { container } = render(<Host />)
  const tplBtn = screen.getByRole('button', { name: 'テンプレートから選択する' })
  const insBtn = screen.getByRole('button', { name: '差し込む' })
  expect(tplBtn.compareDocumentPosition(insBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(container.querySelector('[data-message-body] [data-message-insert-row]')).toBeNull()
  await chooseFirst()
  expect(JSON.parse(screen.getByTestId('saved').textContent!)[0].content.text).toContain('{{answer:form1:block1}}')
  expect(mocks.candidates.mock.calls[0][0]).toMatchObject({ accountId: 'shop-a', surface: 'restaurant_followup' })
})

it('カードの一行欄は改行の貼り付けを空白にし、変換中のEnterは妨げない', async () => {
  function Host() { const [value, change] = useState(''); return <><InterpolationInput singleLine accountId="shop-a" surface="template" aria-label="カードの題" value={value} onValueChange={change} /><output data-testid="saved">{value}</output></> }
  render(<Host />)
  const field = screen.getByRole('textbox', { name: 'カードの題' })
  expect(field.getAttribute('aria-multiline')).toBe('false')
  fireEvent.paste(field, { clipboardData: { getData: () => '前\n後' } })
  expect(screen.getByTestId('saved').textContent).toBe('前 後')
  expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false)
  expect(fireEvent.keyDown(field, { key: 'Enter', isComposing: true })).toBe(true)
})

it('1行の欄では差し込む口を欄の横に置き、複数行の欄だけ下に段を出す', async () => {
  const view = render(<InterpolationInput singleLine accountId="shop-a" surface="template" aria-label="題" value="" onValueChange={() => {}} />)
  const single = screen.getByRole('textbox', { name: '題' })
  expect(view.container.querySelector('[data-button-row]')).toBeNull()
  expect(single.parentElement?.contains(screen.getByRole('button', { name: '差し込む' }))).toBe(true)
  view.rerender(<InterpolationInput accountId="shop-a" surface="template" aria-label="題" value="" onValueChange={() => {}} />)
  expect(view.container.querySelector('[data-button-row]')?.contains(screen.getByRole('button', { name: '差し込む' }))).toBe(true)
})

it('短いカード欄でも長い参照記法を札1つとして挿入し、貼り付けの上限でも札を切らない', async () => {
  function Host() { const [value, change] = useState('前'); return <><InterpolationInput accountId="shop-a" surface="template" aria-label="カードの本文" countCharacters={countInterpolationTemplateCharacters} maxLength={2} value={value} onValueChange={change} /><output data-testid="saved">{value}</output></> }
  render(<Host />)
  await chooseFirst()
  expect(screen.getByTestId('saved').textContent).toBe('前{{answer:form1:block1}}')
  cleanup()
  render(<Host />)
  const field = screen.getByRole('textbox', { name: 'カードの本文' })
  const range = document.createRange(); range.selectNodeContents(field); range.collapse(false)
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range)
  fireEvent.paste(field, { clipboardData: { getData: () => '{{answer:form1:block1}}後ろ' } })
  expect(screen.getByTestId('saved').textContent).toBe('前{{answer:form1:block1}}')
})

it('上限が縮んだ本文の削除では残りを切らず、上限いっぱいの追加入力でも末尾の札を失わない', () => {
  function Host({ initial, limit }: { initial: string; limit: number }) { const [value, change] = useState(initial); return <><InterpolationInput accountId="shop-a" surface="template" aria-label="本文" countCharacters={countInterpolationTemplateCharacters} maxLength={limit} value={value} onValueChange={change} /><output data-testid="saved">{value}</output></> }
  render(<Host initial={'あ'.repeat(100)} limit={60} />)
  const field = screen.getByRole('textbox', { name: '本文' })
  field.textContent = 'あ'.repeat(99); fireEvent.input(field)
  expect(screen.getByTestId('saved').textContent).toHaveLength(99)
  cleanup()
  render(<Host initial="前{{answer:form1:block1}}" limit={2} />)
  const full = screen.getByRole('textbox', { name: '本文' })
  full.insertBefore(document.createTextNode('追'), full.firstChild); fireEvent.input(full)
  expect(screen.getByTestId('saved').textContent).toBe('前{{answer:form1:block1}}')
})
it('一行欄の貼り付けは改行をまとめてから上限を調べる', () => {
  function Host() { const [value, change] = useState(''); return <><InterpolationInput singleLine accountId="shop-a" surface="template" aria-label="題" countCharacters={countInterpolationTemplateCharacters} maxLength={3} value={value} onValueChange={change} /><output data-testid="saved">{value}</output></> }
  render(<Host />)
  fireEvent.paste(screen.getByRole('textbox', { name: '題' }), { clipboardData: { getData: () => 'あ\n\n\nい' } })
  expect(screen.getByTestId('saved').textContent).toBe('あ い')
})

it('カード本文は超過した文を直すため残し、差し込みだけは上限を超えさせない', async () => {
  function Host() { const [value, change] = useState(''); return <><InterpolationInput accountId="shop-a" surface="template" aria-label="カード本文" countCharacters={countInterpolationTemplateCharacters} insertionMaxLength={60} value={value} onValueChange={change}/><output data-testid="saved">{value}</output></> }
  render(<Host/>)
  const field=screen.getByRole('textbox',{name:'カード本文'}) as HTMLElement & {value:string}
  field.value='あ'.repeat(100); fireEvent.input(field)
  expect(screen.getByTestId('saved').textContent).toHaveLength(100)
  await chooseFirst()
  expect(screen.getByTestId('saved').textContent).toBe('あ'.repeat(100))
})
