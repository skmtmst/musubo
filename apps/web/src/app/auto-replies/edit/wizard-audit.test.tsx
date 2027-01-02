import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'
import { getPageAction } from '@/test-utils/page-action'
// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const net = vi.hoisted(() => ({ query: 'id=synthetic-rule&step=response', getDraft: vi.fn(), validateDraft: vi.fn(), list: vi.fn(), saveDraft: vi.fn(), testDraft: vi.fn(), publishDraft: vi.fn(), accounts: [{id:'synthetic-account'}], pageTitle: vi.fn(), liveStatus: 'published' }))
vi.mock('next/navigation', () => ({useRouter: () => ({replace: (url: string) => {net.query = url.split('?')[1]}, push: vi.fn()}), useSearchParams: () => new URLSearchParams(net.query)}))
vi.mock('@/contexts/account-context', () => ({useAccount: () => ({selectedAccountId: 'synthetic-account', accounts: net.accounts})}))
vi.mock('@/components/shell/page-chrome', () => ({usePageTitle: net.pageTitle}))
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({enabled: () => false, status: 'ready'}) }))
vi.mock('@/components/auto-replies/inline-action-list', () => ({default: () => null, useActionOptions: () => ({tags:[],fields:[],marks:[],scenarios:[],vars:[]})}))
vi.mock('@/components/shared/select', () => ({ default: ({value,onChange,options,...props}: {value: string; onChange: (value: string) => void; options: Array<{value: string; label: string}>; 'aria-label'?: string}) => <select aria-label={props['aria-label']} value={value} onChange={e=>onChange(e.target.value)}>{options.map((o)=><option key={o.value} value={o.value}>{o.label}</option>)}</select> }))
vi.mock('@/lib/api', async importOriginal => {const actual = await importOriginal<typeof import('@/lib/api')>(); return {...actual,api:{autoReplies:{getDraft:net.getDraft,get:async()=>({success:true,data:{isActive:net.liveStatus==='published',lifecycleStatus:net.liveStatus}}),list:net.list,conflicts:async()=>({success:true,data:{conflicts:[]}}),validateDraft:net.validateDraft,saveDraft:net.saveDraft,testDraft:net.testDraft,publishDraft:net.publishDraft},templates:{list:async()=>({success:true,data:[]})},folders:{list:async()=>({success:true,data:[]})},friends:{list:async()=>({success:true,data:{items:[{id:'synthetic-friend',displayName:'試験の友だち'}],total:1}})}}}})
import { ApiError } from '@/lib/api'
import Page from '../../../v8/auto-replies/edit/wizard'
const DRAFT = {
  autoReplyId: 'synthetic-rule',
  versionId: 'synthetic-version',
  versionNumber: 1,
  status: 'draft',
  settings: {
    keyword: 'test',
    matchType: 'exact',
    responseType: 'text',
    responseContent: 'test',
    templateId: null,
    lineAccountId: 'synthetic-account',
    activeFrom: null,
    activeUntil: null,
    cooldownMinutes: null,
    skipWhenOperatorActive: false,
    priority: 0,
    messageKinds: null,
    receiveSources: ['line'],
    friendConditions: null,
    actions: null,
    responseWeekdays: null,
    responseHolidayRule: null,
    oncePerFriend: false,
    keywords: null,
    respondToAll: false,
    name: 'J7 synthetic reply',
    keywordMatchMode: 'any',
    folderId: null,
    internalMemo: null,
    replyDelaySeconds: null,
    unmatchedAction: null,
  },
  lastTestStatus: null,
  lastTestedAt: null,
  publishedAt: null,
}

beforeEach(()=> {
 verifiedStaffRole('owner'); forgetSessionSnapshot()
 net.liveStatus='published';net.query='id=synthetic-rule&step=response';net.accounts=[{id:'synthetic-account'}];vi.clearAllMocks()
 net.getDraft.mockResolvedValue({success:true,data:DRAFT});net.validateDraft.mockResolvedValue({success:true,data:{errors:[],warnings:[],conflicts:[]}})
 net.list.mockResolvedValue({success:true,data:[]});net.saveDraft.mockResolvedValue({success:true,data:{...DRAFT,versionNumber:2}})
})
afterEach(() => { cleanup(); forgetStaffIdentity(); forgetSessionSnapshot() })
it('WEB293: 次へから優先順位へ入る取得を一度だけ行う',async()=>{
 const view=render(<Page/>);await act(async()=>{})
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:/次へ/})))
 view.rerender(<Page/>);await act(async()=>{})
 expect(net.list).toHaveBeenCalledTimes(1)
})
it('WEB292: 編集後に履歴で確認へ戻っても古い確認を使わず保存し直す',async()=>{
 net.query='id=synthetic-rule&step=confirm';const view=render(<Page/>);await act(async()=>{})
 expect(net.validateDraft).toHaveBeenCalledTimes(1)
 net.query='id=synthetic-rule&step=basic';view.rerender(<Page/>);await act(async()=>{})
 fireEvent.change(screen.getByLabelText(/ルール名/),{target:{value:'変更した名前'}})
 net.query='id=synthetic-rule&step=confirm';view.rerender(<Page/>);await act(async()=>{})
 expect(net.saveDraft).toHaveBeenCalledTimes(1)
 expect(net.validateDraft).toHaveBeenCalledTimes(2)
})
it('WEB294: アカウント配列の再取得だけで入力を取り直さない',async()=>{
 net.query='id=synthetic-rule&step=basic';const view=render(<Page/>);await act(async()=>{})
 const input=screen.getByLabelText<HTMLInputElement>(/ルール名/)
 fireEvent.change(input,{target:{value:'編集中'}})
 net.accounts=[{id:'synthetic-account'}];view.rerender(<Page/>);await act(async()=>{})
 expect(net.getDraft).toHaveBeenCalledTimes(1)
 expect(input.value).toBe('編集中')
})

it('WEB292: 入力変更後に遅れて届いた前の版の試験結果を使わない',async()=>{
 net.query='id=synthetic-rule&step=priority'
 let finish!: (value: unknown) => void
 net.testDraft.mockImplementation(()=>new Promise(resolve=>{finish=resolve}))
 const view=render(<Page/>);await act(async()=>{})
 fireEvent.change(document.querySelector('#wiz-test-message') as HTMLInputElement,{target:{value:'test'}})
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'試す',exact:true})))
 expect(net.testDraft).toHaveBeenCalledTimes(1)
 net.query='id=synthetic-rule&step=basic';view.rerender(<Page/>);await act(async()=>{})
 fireEvent.change(screen.getByLabelText(/ルール名/),{target:{value:'変更した名前'}})
 net.query='id=synthetic-rule&step=priority';view.rerender(<Page/>);await act(async()=>{})
 await act(async()=>finish({success:true,data:{draftWon:true,winner:null,candidates:[],staleTest:false}}))
 expect(screen.queryByText('このルールが返します。')).toBeNull()
})

it('試しと重なりの確認がまだでも有効にでき、足りない内容がある時だけ理由と直すボタンを出す', async () => {
 net.query='id=synthetic-rule&step=confirm'
 net.publishDraft.mockResolvedValue({success:true,data:{}})
 net.validateDraft.mockResolvedValue({success:true,data:{errors:['返信する内容を入力してください'],warnings:[],conflicts:[]}})
 render(<Page/>);await act(async()=>{})
 const button=()=>screen.getByRole('button',{name:/^(有効にする|この内容で更新する)$/}) as HTMLButtonElement
 expect(button().disabled).toBe(false)
 await act(async()=>fireEvent.click(button()))
 expect(screen.getByRole('alert').textContent).toMatch(/まだ(有効に|更新)できません。返す内容がありません。/)
 expect(screen.getByRole('button',{name:'返す内容を見直す'})).toBeTruthy()
 expect(net.publishDraft).not.toHaveBeenCalled()
 net.validateDraft.mockResolvedValue({success:true,data:{errors:[],warnings:[],conflicts:[{autoReplyId:'other',name:'ほか',certainty:'certain',reason:''}]}})
 await act(async()=>fireEvent.click(button()))
 expect(net.publishDraft).toHaveBeenCalledTimes(1)
 expect(net.testDraft).not.toHaveBeenCalled()
})
it('反応の右欄は短い題と保存前の説明を分け、未取得を0にしない', async () => {
 net.query='id=synthetic-rule&step=trigger'
 render(<Page/>);await act(async()=>{})
 expect(screen.getByRole('heading',{name:'過去28日で当たった数'})).toBeTruthy()
 expect(screen.getByText('いまの作りでは、保存する前の条件は数えられません。保存すると、このルールが動いた回数がここに出ます。')).toBeTruthy()
 expect(screen.getByLabelText('当たった受信（過去28日）').textContent).toContain('—')
})

it.each(['draft','published'])('Y3 IDを持つ%sの状態から、題とパンくずの両方を決める',async status=>{
 net.liveStatus=status;net.query='id=synthetic-rule&step=basic';render(<Page/>);await act(async()=>{});
 const title=status==='draft'?'自動応答を作る':'自動応答を編集';
 expect(screen.getByRole('heading',{name:title,level:1})).toBeTruthy();
 expect(net.pageTitle).toHaveBeenLastCalledWith(`${title}・基本設定`);
 expect(net.getDraft).toHaveBeenCalledTimes(1);
});

it('有効化した後は説明をカードに残し、一覧・実行結果・次の作成へ進める', async () => {
 net.liveStatus='draft';net.query='id=synthetic-rule&step=priority'
 net.testDraft.mockResolvedValue({success:true,data:{draftWon:true,winner:null,candidates:[],staleTest:false}})
 net.publishDraft.mockResolvedValue({success:true,data:{}})
 const view=render(<Page/>);await act(async()=>{})
 fireEvent.change(document.querySelector('#wiz-test-message') as HTMLInputElement,{target:{value:'test'}})
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'試す',exact:true})))
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'次へ：確認',exact:true})))
 view.rerender(<Page/>);await act(async()=>{})
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'有効にする',exact:true})))
 expect(net.publishDraft).toHaveBeenCalledTimes(1)
 expect(screen.getByRole('heading',{name:'「J7 synthetic reply」を有効にしました'})).toBeTruthy()
 const description=screen.getByText('これから届くメッセージで動き始めます。止めているあいだに届いた分には、さかのぼって返しません。止めたいときは、一覧の「…」から止められます。')
 expect(description.closest('[data-design-node="t0jk8p"]')).not.toBeNull()
 expect(description.closest('[role="tooltip"]')).toBeNull()
 expect(screen.getByRole('link',{name:'一覧へ戻る'}).getAttribute('href')).toBe('/auto-replies')
 expect(screen.getByRole('link',{name:'実行結果を見る'}).getAttribute('href')).toBe('/auto-replies/runs?id=synthetic-rule')
 expect(screen.getByRole('link',{name:'もう1つ作る'}).getAttribute('href')).toBe('/auto-replies/edit')
})

it('言葉条件は検索の印、次へは文頭の矢印を持ち、保存して次の手順へ進める', async () => {
 net.query='id=synthetic-rule&step=trigger'
 render(<Page/>);await act(async()=>{})
 const choice=screen.getByRole('radio',{name:/言葉で反応する/}).closest('label')!
 expect(choice.querySelector('svg.lucide-text-search')).not.toBeNull()
 const next=screen.getByRole('button',{name:/次へ/})
 expect(next.firstElementChild?.classList.contains('lucide-arrow-right')).toBe(true)
 fireEvent.click(screen.getByRole('button',{name:'部分一致（含む）'}))
 await act(async()=>fireEvent.click(getPageAction({name:'下書きとして保存'})))
 await act(async()=>fireEvent.click(next))
 expect(net.query).toContain('step=response')
 expect(net.saveDraft).toHaveBeenCalled()
})

it('確認済みの公開操作を保持しても、read代理へ切替後は公開0、writeで押し直して公開1', async () => {
 net.liveStatus='draft';net.query='id=synthetic-rule&step=priority'
 net.testDraft.mockResolvedValue({success:true,data:{draftWon:true,winner:null,candidates:[],staleTest:false}})
 net.publishDraft.mockResolvedValue({success:true,data:{}})
 const view=render(<Page/>);await act(async()=>{})
 fireEvent.change(document.querySelector('#wiz-test-message') as HTMLInputElement,{target:{value:'test'}})
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'試す',exact:true})))
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'次へ：確認',exact:true})))
 view.rerender(<Page/>);await act(async()=>{})
 const button=screen.getByRole('button',{name:'有効にする',exact:true}) as HTMLButtonElement
 expect(button.disabled).toBe(false)
 const snapshot=(mode:'read'|'write')=>({impersonation:{id:'proxy',tenantId:'tenant',mode,piiRevealed:false,startedAt:''},unfamiliarAt:null,stepUpMethod:'none' as const})
 await act(async()=>{rememberSessionSnapshot(snapshot('read'));fireEvent.click(button)})
 expect(net.publishDraft).not.toHaveBeenCalled()
 await act(async()=>{rememberSessionSnapshot(snapshot('write'))})
 const recheck=screen.getByRole('button',{name:'有効にする',exact:true}) as HTMLButtonElement
 expect(recheck.disabled).toBe(false)
 await act(async()=>fireEvent.click(recheck))
 expect(net.publishDraft).toHaveBeenCalledTimes(1)
})

it('保存前に確認段へ直接来て押しても、足りない所を知らせて作りかけを有効にしない', async () => {
 net.query='step=confirm'
 render(<Page/>);await act(async()=>{})
 const button=screen.getByRole('button',{name:'有効にする',exact:true}) as HTMLButtonElement
 expect(button.disabled).toBe(false)
 await act(async()=>fireEvent.click(button))
 expect(net.publishDraft).not.toHaveBeenCalled()
 expect(net.saveDraft).not.toHaveBeenCalled()
})

it('変えていなくても保存してから有効にし、ほかの人が先に変えていれば有効にしない', async () => {
 net.query='id=synthetic-rule&step=confirm'
 net.publishDraft.mockResolvedValue({success:true,data:{}})
 net.validateDraft.mockResolvedValue({success:true,data:{errors:[],warnings:[],conflicts:[]}})
 net.saveDraft.mockRejectedValueOnce(new ApiError(409,'ほかの人が先に変えました'))
 render(<Page/>);await act(async()=>{})
 const press=()=>act(async()=>{fireEvent.click(screen.getByRole('button',{name:/^(有効にする|この内容で更新する)$/}))})
 await press()
 expect(net.saveDraft).toHaveBeenCalledTimes(1)
 expect(net.publishDraft).not.toHaveBeenCalled()
})
