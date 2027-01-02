// @vitest-environment happy-dom
import React from 'react'
import {act,cleanup,render,screen,within} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
const net=vi.hoisted(()=>({role:'owner' as string | null,account:'a',query:'id=r&done=1',test:vi.fn(),testRecipient:vi.fn(),testSend:vi.fn(),publish:vi.fn(),validate:vi.fn(),conflicts:vi.fn()}))
vi.mock('next/navigation',()=>({useRouter:()=>({replace:vi.fn(),push:vi.fn()}),useSearchParams:()=>new URLSearchParams(net.query)}))
vi.mock('@/contexts/account-context',()=>({useAccount:()=>({selectedAccountId:net.account,accounts:[]})}))
vi.mock('@/components/shell/page-chrome',()=>({usePageTitle:()=>{},usePageCrumbs:()=>{}}))
vi.mock('@/components/shared/use-permission-lock-reason',()=>({usePermissionLockReason:(allowed:boolean)=>!allowed && net.role === 'viewer' ? 'この操作は管理者だけができます' : undefined}))
vi.mock('@/lib/staff-role',async importOriginal=>({...await importOriginal<typeof import('@/lib/staff-role')>(),useStaffRole:()=> net.role,canManageRole:(role:string|null)=>role==='owner'||role==='admin'}))
vi.mock('@/lib/api',async importOriginal=> {const actual=await importOriginal<typeof import('@/lib/api')>();return {...actual,api:{staff:{me:async()=>({success:true,data:{id:'self',role:net.role??'viewer',name:'担当'}})},friendAddRules:{get:async()=>({success:true,data:{rule:{id:'r',name:'案内',status:'stopped',friendKind:'first_time',priority:1,routeNames:[],definition:{routeIds:[],actions:[],messageType:'text',messageText:'案内'}},options:{routes:[],scenarios:[],tags:[]}}}),validate:net.validate,conflicts:net.conflicts,test:net.test,testRecipient:net.testRecipient,testSend:net.testSend,publish:net.publish}}}})
import Page from './publish'
beforeEach(()=>{net.role='owner';net.account='a';net.query='id=r&done=1';net.test.mockReset();net.testRecipient.mockReset().mockResolvedValue({success:true,data:{available:true}});net.testSend.mockReset();net.publish.mockReset();net.validate.mockReset().mockResolvedValue({success:true,data:{canPublish:true,checks:[],estimatedAudienceCount:1}});net.conflicts.mockReset().mockResolvedValue({success:true,data:{rules:[],conflicts:[]}})})
afterEach(cleanup)
it('WEB154: doneのURLでも停止中を有効化完了と表示しない',async()=>{
 const view=render(<Page/>);await act(async()=>{})
 expect(view.container.querySelector('[data-design-node="e0FD1J"]')).toBeNull()
 expect(view.container.textContent).toContain('停止中')
 const confirmCard=screen.getByLabelText('設定の確認')
 expect(confirmCard.textContent).toContain('案内')
 expect(within(confirmCard).getAllByRole('link',{name:'変更する'})).toHaveLength(6)
 expect(screen.getByRole('button',{name:'初回案内に戻る'})).toBeTruthy()
})
it('設定の要約を設定の確認の1か所に集約し、手順バー下や右欄に重複表示しない',async()=>{
 net.query='id=r'
 const view=render(<Page/>);await act(async()=>{})
 expect(screen.queryByRole('list',{name:'設定済みの内容'})).toBeNull()
 expect(view.container.querySelector('[data-part="create-summary"]')).toBeNull()
 const confirmCard=screen.getByLabelText('設定の確認')
 expect(confirmCard.textContent).toContain('状態：停止中 → 有効にする')
 for (const label of ['名前・フォルダ','だれに','友だち追加URL','最初に送るもの','あわせて行うこと','順番']) {
  expect(within(confirmCard).getByText(label)).toBeTruthy()
 }
 expect(within(confirmCard).getAllByRole('link',{name:'変更する'})).toHaveLength(6)
 for (const stepLabel of ['基本設定に戻る','友だち追加URLに戻る','初回案内に戻る','あわせて行うことに戻る']) {
  expect(screen.getByRole('button',{name:stepLabel})).toBeTruthy()
 }
 expect(screen.getByRole('region',{name:'LINEでの見え方'})).toBeTruthy()
 expect(screen.getByLabelText('テストする（送らずに判定）')).toBeTruthy()
 expect(screen.queryByText('有効にする前の確認')).toBeNull()
})
it('WEB156: テスト待ちで切り替えても新しいアカウントを処理中にしない',async()=>{
 net.query='id=r';let resolve!: (value:unknown)=>void
 net.test.mockImplementation(()=>new Promise(done=>{resolve=done}))
 const view=render(<Page/>);await act(async()=>{})
 await act(async()=>screen.getByRole('button',{name:'テストする（送らずに判定）'}).click())
 net.account='b';view.rerender(<Page/>);await act(async()=>{})
 expect(screen.getByRole<HTMLButtonElement>('button',{name:'テストする（送らずに判定）'}).disabled).toBe(false)
 await act(async()=>resolve({success:true,data:{matched:true}}))
 expect(view.container.textContent).not.toContain('テストが完了')
})

it('重なり取得のsuccess:falseを重なりなしとして公開確認に進めない',async()=>{
 net.query='id=r';net.conflicts.mockResolvedValue({success:false,error:'fixture failure'})
 const view=render(<Page/>);await act(async()=>{})
 expect(view.container.textContent).toContain('読み込めませんでした')
 expect(screen.queryByRole('button',{name:'テストする（送らずに判定）'})).toBeNull()
})

for (const role of [null, 'viewer']) it(`権限${role}ではテスト操作を無効にし、戻る道を残す`,async()=>{
 net.role=role;net.query='id=r';net.validate.mockRejectedValue(new Error('403 validation forbidden'));net.conflicts.mockRejectedValue(new Error('403 conflicts forbidden'));render(<Page/>);await act(async()=>{})
 expect(screen.getByRole('link',{name:'一覧へ戻る'})).toBeTruthy()
 for (const name of ['テストする（送らずに判定）','自分にテスト送信']) {
  const button=screen.getByRole('button',{name,exact:true})
  if (role === 'viewer') {
   expect(button.getAttribute('aria-disabled')).toBe('true')
   expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe('この操作は管理者だけができます')
  }
  else expect((button as HTMLButtonElement).disabled).toBe(true)
  await act(async()=>button.click())
 }
 expect(net.testSend).not.toHaveBeenCalled()
 if (role === 'viewer') {
  const button=screen.getByRole('button',{name:'有効にする',exact:true})
  expect(button.getAttribute('aria-disabled')).toBe('true')
  expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe('この操作は管理者だけができます')
  await act(async()=>button.click())
 } else expect(screen.queryByRole('button',{name:'有効にする',exact:true})).toBeNull()
 expect(net.publish).not.toHaveBeenCalled()
 expect(net.test).not.toHaveBeenCalled()
 expect(net.validate).not.toHaveBeenCalled()
 expect(net.conflicts).not.toHaveBeenCalled()
 expect(screen.queryByRole('alert')).toBeNull()
})

it('足りない所があれば有効にせず理由を出し、テストがまだでも内容がそろっていれば有効にする',async()=>{
 net.query='id=r';net.publish.mockResolvedValue({success:true,data:{}})
 net.validate.mockResolvedValueOnce({success:true,data:{canPublish:false,checks:[{key:'first_time',status:'failed',label:'x',detail:'対象の友だち追加URLが選ばれていません。流入条件で1つ以上選んでください。'}]}})
 render(<Page/>);await act(async()=>{})
 const enable=()=>screen.getByRole('button',{name:'有効にする',exact:true})
 await act(async()=>enable().click())
 expect(screen.getByRole('alert').textContent).toContain('まだ有効にできません。対象の友だち追加URLが選ばれていません。')
 expect(screen.getByRole('link',{name:'友だち追加URLを選ぶ'}).getAttribute('href')).toContain('step=routes')
 expect(net.publish).not.toHaveBeenCalled()
 net.validate.mockResolvedValue({success:true,data:{canPublish:true,checks:[]}})
 await act(async()=>enable().click())
 expect(net.publish).toHaveBeenCalledTimes(1)
 expect(net.test).not.toHaveBeenCalled()
})
it('固定の自己宛先は文字で表示し、選ぶ操作を置かず明示したときだけ判定する',async()=>{
 net.query='id=r';net.test.mockResolvedValue({success:true,data:{matched:true}})
 render(<Page/>);await act(async()=>{})
 expect(screen.getByText('送り先：担当（自分）',{exact:true})).toBeTruthy()
 expect(screen.queryByRole('button',{name:'テストの送り先',exact:true})).toBeNull()
 expect(net.test).not.toHaveBeenCalled()
 await act(async()=>screen.getByRole('button',{name:'テストする（送らずに判定）',exact:true}).click())
 expect(net.test).toHaveBeenCalledWith('a','r',{routeId:null,expectedAt:null,friendId:null})
})

it('自分への送信は連続押しでも一度だけ呼ぶ',async()=>{
 net.query='id=r';let resolve!: (value:unknown)=>void
 net.testSend.mockImplementation(()=>new Promise(done=>{resolve=done}))
 render(<Page/>);await act(async()=>{})
 const button=screen.getByRole<HTMLButtonElement>('button',{name:'自分にテスト送信'})
 await act(async()=>{button.click();button.click()})
 expect(net.testSend).toHaveBeenCalledTimes(1)
 expect(button.disabled).toBe(true)
 await act(async()=>resolve({success:true,data:{sent:1}}))
})
it('宛先の可否が応答に無いと、確認できない理由を付けて送信できない',async()=>{
 net.query='id=r';net.testRecipient.mockResolvedValue({success:true,data:{items:[],total:0}})
 render(<Page/>);await act(async()=>{})
 const button=screen.getByRole<HTMLButtonElement>('button',{name:'自分にテスト送信'})
 expect(button.disabled).toBe(true)
 expect(button.getAttribute('aria-description')).toContain('テストの宛先を確認できません')
 button.click();expect(net.testSend).not.toHaveBeenCalled()
})
it('宛先が無いと送信できない',async()=>{
 net.query='id=r';net.testRecipient.mockResolvedValue({success:true,data:{available:false}})
 render(<Page/>);await act(async()=>{})
 const button=screen.getByRole<HTMLButtonElement>('button',{name:'自分にテスト送信'})
 expect(button.disabled).toBe(true)
 expect(button.getAttribute('aria-description')).toContain('テストの宛先を設定')
 button.click();expect(net.testSend).not.toHaveBeenCalled()
})
it('テストボタンを連続で押しても1回しか判定せず処理中表示になる',async()=>{
 net.query='id=r'
 let resolveTest!:(value:unknown)=>void
 net.test.mockImplementationOnce(()=>new Promise(done=>{resolveTest=done}))
 render(<Page/>);await act(async()=>{})
 const button=screen.getByRole('button',{name:'テストする（送らずに判定）',exact:true})
 await act(async()=>{button.click();button.click()})
 expect(net.test).toHaveBeenCalledTimes(1)
 expect(button.getAttribute('aria-busy')).toBe('true')
 await act(async()=>{resolveTest({success:true,data:{matched:true}})})
})
