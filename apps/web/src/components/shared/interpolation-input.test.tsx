// @vitest-environment happy-dom
import { createRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { InterpolationCandidatesRequest, InterpolationCandidatesResponse } from '@line-crm/shared'
import InterpolationInput, { useMessageInterpolation } from './interpolation-input'
import { InsertText } from './insert-text-field'
import { type InsertTextFieldHandle } from './insert-text-field'
import { MessageBody } from './message-insert-row'

const mocks = vi.hoisted(() => ({ candidates: vi.fn(), toast: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { interpolation: { candidates: mocks.candidates } } }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'a' }) }))
vi.mock('./toast', () => ({ notifyToast: mocks.toast }))
afterEach(() => { cleanup(); vi.clearAllMocks() })
const ref = createRef<InsertTextFieldHandle | HTMLTextAreaElement | null>()
function Harness({ maxLength = 100, canChangeNow }: { maxLength?: number; canChangeNow?: () => boolean }) {
  const [value, change] = useState('前後')
  return <><MessageBody><InterpolationInput accountId="a" surface="template" value={value} onValueChange={change} maxLength={maxLength} ref={ref} aria-label="本文" canChangeNow={canChangeNow} /></MessageBody><output>{value}</output></>
}
function setupApi() {
  mocks.candidates.mockImplementation(async (request: InterpolationCandidatesRequest) => ({ success: true, data: { ...request, targetAccountIds: request.targetAccountIds ?? [request.accountId], capabilities: { dateOffset: true, daysUntil: true }, candidates: [{ id: 'answer', token: '{{answer:form1:block1}}', label: '希望の商品', category: 'form_answer', type: 'text', source: { kind: 'form_block', accountId: 'a', formId: 'form1', blockId: 'block1' }, disabledReason: null, example: '見本の商品', perRecipient: true }] } satisfies InterpolationCandidatesResponse }))
}
it('安定IDの文字をカーソルに挿入し、再読込した本文を名前付きの札で見せる', async () => {
  setupApi()
  const { unmount } = render(<Harness />)
  act(() => ref.current?.setSelectionRange(1, 1))
  fireEvent.click(screen.getByRole('button', { name: '項目を選ぶ' }))
  fireEvent.click(await screen.findByRole('button', { name: '希望の商品を差し込む' }))
  expect(screen.getByRole('status').textContent).toBe('前{{answer:form1:block1}}後')
  expect(screen.getByRole('textbox', { name: '本文' }).textContent).toContain('希望の商品')
  expect(mocks.candidates).toHaveBeenCalledTimes(1)
  unmount()
  render(<MessageBody><InterpolationInput accountId="a" surface="template" aria-label="再編集の本文" value="前{{answer:form1:block1}}後" onValueChange={vi.fn()} /></MessageBody>)
  await screen.findByText('希望の商品')
  expect(screen.getByRole('textbox', { name: '再編集の本文' }).textContent).toContain('希望の商品')
})
it('上限を超える差し込みでは本文と記法を途中で切らず理由を知らせる', async () => {
  setupApi(); render(<Harness maxLength={3} />)
  fireEvent.click(screen.getByRole('button', { name: '項目を選ぶ' }))
  fireEvent.click(await screen.findByRole('button', { name: '希望の商品を差し込む' }))
  expect(screen.getByRole('status').textContent).toBe('前後')
  expect(mocks.toast).toHaveBeenCalledTimes(1)
})
it('選択窓を開いた後に権限が失効したら挿入しない', async () => {
  setupApi(); let allowed = true
  render(<Harness canChangeNow={() => allowed} />)
  fireEvent.click(screen.getByRole('button', { name: '項目を選ぶ' }))
  const pick = await screen.findByRole('button', { name: '希望の商品を差し込む' })
  allowed = false
  fireEvent.click(pick)
  expect(screen.getByRole('status').textContent).toBe('前後')
})

it('複数の本文と要約の札が同じ候補一覧を共有し、候補を重複取得しない', async () => {
  setupApi()
  function Shared() {
    const interpolation = useMessageInterpolation('a', 'broadcast')
    return <><InterpolationInput accountId="a" surface="broadcast" interpolation={interpolation} aria-label="一つめの本文" value="{{answer:form1:block1}}" onValueChange={vi.fn()} />
      <InterpolationInput accountId="a" surface="broadcast" interpolation={interpolation} aria-label="二つめの本文" value="" onValueChange={vi.fn()} />
      <div data-testid="summary"><InsertText value="{{answer:form1:block1}}" extraTokens={interpolation.tokens} /></div></>
  }
  render(<Shared />)
  await screen.findAllByText('希望の商品')
  expect(screen.getByTestId('summary').textContent).toBe('希望の商品')
  expect(mocks.candidates).toHaveBeenCalledTimes(1)
})
