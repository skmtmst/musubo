// @vitest-environment happy-dom
import { useRef, useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { InterpolationCandidatesRequest } from '@line-crm/shared'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { readStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
const mocks = vi.hoisted(() => ({ candidates: vi.fn() }))
vi.mock('@/lib/api', async original => { const actual = await original<typeof import('@/lib/api')>(); return { ...actual, api: { ...actual.api, interpolation: { candidates: mocks.candidates } } } })
vi.mock('@/lib/line-accounts-cache', () => ({loadLineAccounts: async()=>({success:true,data:[{id:'shop-a',name:'見本の店'}]})}))
import { useInboxInterpolation } from './use-inbox-interpolation'
import InterpolationPicker from './interpolation-picker'
import { InboxDraftEditor } from './inbox-composer'
import type { InsertTextFieldHandle } from './insert-text-field'
import ScheduleSendDialog from '@/v8/inbox-chat/schedule-dialog'
function response(request: InterpolationCandidatesRequest) { return {success:true,data:{...request,targetAccountIds:request.targetAccountIds??[request.accountId],capabilities:{dateOffset:false,daysUntil:false},candidates:[{id:'answer',token:'{{answer:form1:block1}}',label:'希望の商品',category:'form_answer',type:'text',source:{kind:'form_block',accountId:request.accountId},disabledReason:null,example:'見本',perRecipient:true}]}} }
function Harness({ chat = 'chat-a', friend = 'friend-a', selected = null, account = 'shop-a', surface = 'chat', canEdit = true, scheduled = false }: { chat?: string; friend?: string; selected?: string | null; account?: string | null; surface?: 'chat' | 'chat_schedule' | 'mobile_chat'; canEdit?: boolean; scheduled?: boolean }) {
  const [value, change] = useState('前')
  const target = useRef<InsertTextFieldHandle>(null)
  const data = useInboxInterpolation({ chatId: chat, friendId: friend, selectedAccountId: selected, conversationAccountId: account, surface, canEdit, target, value, onValueChange: change, maxLength: 5000 })
  const editor = <><InboxDraftEditor ref={target} aria-label="返信" value={value} onValueChange={change} extraTokens={data.tokens}/><InterpolationPicker catalog={data.catalog} scopeKey={data.scopeKey} lockedReason={data.lockedReason} canChangeNow={data.canChangeNow} onInsert={data.insert}/></>
  return <>{scheduled ? <ScheduleSendDialog open accountId={data.accountId} content={value} contentEditor={editor} extraTokens={data.tokens} hasImage={false} value="" onChange={()=>{}} onConfirm={()=>{}} onClose={()=>{}} busy={false} rows={[]} rowsFailed={false} onRetryRows={()=>{}} onReschedule={()=>{}} onCancelRow={()=>{}}/> : editor}<output data-testid="saved">{value}</output></>
}
beforeEach(() => { verifiedStaffRole('owner'); mocks.candidates.mockImplementation(async (request: InterpolationCandidatesRequest) => response(request)) })
afterEach(() => { cleanup(); verifiedStaffRole(null); vi.resetAllMocks() })
async function open() { await waitFor(()=>expect(screen.getByRole('button',{name:'項目を選ぶ'}).getAttribute('aria-disabled')).not.toBe('true')); fireEvent.click(screen.getByRole('button',{name:'項目を選ぶ'})); return screen.findByRole('button',{name:'希望の商品を差し込む'}) }
it.each(['chat','chat_schedule','mobile_chat'] as const)('%sは全店表示でも許可済み会話の所属店だけを使い、原文を差し込む', async surface => {
  render(<Harness surface={surface}/>); fireEvent.click(await open())
  expect(mocks.candidates.mock.calls[0][0]).toMatchObject({accountId:'shop-a',surface})
  expect(screen.getByTestId('saved').textContent).toBe('前{{answer:form1:block1}}')
  expect(screen.getByRole('textbox',{name:'返信'}).textContent).toContain('希望の商品')
})
it('受信箱だけを許可したスタッフも友だち情報の取得なしで候補を選べる', async () => {
  verifiedStaffRole('staff'); rememberStaffIdentity({...readStaffIdentity()!,permissionKeys:['/chats']})
  render(<Harness/>); fireEvent.click(await open())
  expect(screen.getByTestId('saved').textContent).toContain('{{answer:form1:block1}}')
})
it.each([null, 'other-shop'])('所属店未取得/表示店不一致ではヘッダーから推測しない: %s', async account => {
  render(<Harness selected="shop-a" account={account}/>)
  expect(mocks.candidates).not.toHaveBeenCalled()
  expect(screen.getByRole('button',{name:'項目を選ぶ'}).getAttribute('aria-disabled')).toBe('true')
})
it('会話変更で前の窓を閉じ、遅れた候補応答も捨てる', async () => {
  let resolveOld!: (value: unknown) => void
  mocks.candidates.mockImplementationOnce(()=>new Promise(resolve=>{resolveOld=resolve}))
  const view=render(<Harness/>); fireEvent.click(screen.getByRole('button',{name:'項目を選ぶ'}))
  await waitFor(()=>expect(mocks.candidates).toHaveBeenCalledTimes(1))
  view.rerender(<Harness chat="chat-b" friend="friend-b" account="shop-b"/>)
  expect(screen.queryByRole('dialog',{name:'差し込む項目を選ぶ'})).toBeNull()
  await waitFor(()=>expect(mocks.candidates).toHaveBeenCalledTimes(2))
  resolveOld(response({accountId:'shop-a',surface:'chat',media:'line'}))
  fireEvent.click(await open())
  expect(mocks.candidates.mock.calls[1][0].accountId).toBe('shop-b')
  expect(screen.getByTestId('saved').textContent).toBe('前{{answer:form1:block1}}')
})
it('同じ役割の本人確認更新でも開いている候補を閉じ、権限を失ったら使えない', async () => {
  const view=render(<Harness/>); await open(); verifiedStaffRole('owner')
  await waitFor(()=>expect(mocks.candidates).toHaveBeenCalledTimes(2))
  expect(screen.queryByRole('button',{name:'希望の商品を差し込む'})).toBeNull()
  view.rerender(<Harness canEdit={false}/>)
  expect(screen.getByRole('button',{name:'項目を選ぶ'}).getAttribute('aria-disabled')).toBe('true')
})
it('予約ダイアログ内で予約送信の候補を選び、送るものも同じ札名で読む', async () => {
  render(<Harness surface="chat_schedule" scheduled/>); fireEvent.click(await open())
  const dialog = screen.getByRole('dialog',{name:'予約して送る'})
  expect(within(dialog).getByRole('textbox',{name:'返信'}).textContent).toContain('希望の商品')
  expect(within(dialog).queryByText('不明な差し込み')).toBeNull()
  expect(within(dialog).getAllByText('希望の商品')).toHaveLength(2)
  expect(screen.getByTestId('saved').textContent).toBe('前{{answer:form1:block1}}')
})
