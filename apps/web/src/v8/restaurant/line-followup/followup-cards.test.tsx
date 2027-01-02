// @vitest-environment happy-dom
import React from 'react'
import { act,cleanup,fireEvent,render,screen,waitFor,within } from '@testing-library/react'
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest'
import { buildRestaurantFollowupCard,defaultRestaurantReservationForm,initialRestaurantFollowupCard,initialRestaurantFollowupParts,readRestaurantFollowupCard,RESTAURANT_REVIEW_URL_REQUIRED,type InterpolationCandidatesRequest,type RestaurantFollowupTrigger,type StaffMember } from '@line-crm/shared'
import { interpolationFixture } from '@/test-utils/interpolation-fixtures'
import { ApiError } from '@/lib/api/transport/errors'
import { clearFeatureSettingsCache } from '@/lib/feature-settings-cache'
import { forgetStaffIdentity,rememberStaffIdentity } from '@/lib/staff-identity-state'
const f=vi.hoisted(()=>({role:'owner',features:{} as Record<string,boolean>,read:vi.fn(),saveRow:vi.fn(),push:vi.fn(),get:vi.fn(),save:vi.fn(),coupons:vi.fn()}))
vi.mock('@/contexts/account-context',()=>({useAccount:()=>({selectedAccountId:'a'})}))
vi.mock('@/lib/staff-role',()=>({useStaffRole:()=>f.role}))
vi.mock('next/navigation',()=>({useRouter:()=>({push:f.push,replace:vi.fn(),back:vi.fn()}),usePathname:()=>'/restaurant-test/line-followup',useSearchParams:()=>new URLSearchParams()}))
vi.mock('@/v8/restaurant/common-a/public/frame/index',()=>({RestaurantFrame:({children}:{children:(ctx:unknown)=>React.ReactNode})=>children({store:{id:'s',name:'試験 "食堂"'}})}))
vi.mock('@/lib/api/helpers/restaurant-followup-board',()=>({followupBoardApi:{read:f.read,saveRow:f.saveRow}}))
vi.mock('@/lib/api',async original=>{const actual=await original<typeof import('@/lib/api')>();return {...actual,api:{...actual.api,
 featureSettings:{visibility:async()=>({success:true,data:{features:{...f.features}}}),get:f.get,save:f.save},broadcastMessageAssets:{...actual.api.broadcastMessageAssets,list:f.coupons},
 interpolation:{candidates:async(request:InterpolationCandidatesRequest)=>interpolationFixture(request,[])}}}})
import LineFollowupV8 from './line-followup'
import { FOLLOWUP_NAMES,FOLLOWUP_ORDER } from './board-model'

const REVIEW='https://search.google.com/local/writereview?placeid=own'
const OLD='本日はご来店ありがとうございました。またのお越しをお待ちしています。'
type Parts=Array<{messageType:string;messageContent:string}>
function snapshot(parts:Partial<Record<RestaurantFollowupTrigger,Parts>>={},board:Record<string,unknown>={},active:RestaurantFollowupTrigger[]=[]){
 const timing=(trigger:RestaurantFollowupTrigger)=>trigger==='anniversary_before'?{mode:'time',offsetDays:-7,sendAtTime:'10:00'}:trigger==='reservation_24h'?{mode:'time',offsetDays:-1,sendAtTime:'18:00'}:{mode:'countdown',offsetMinutes:trigger==='reservation_2h'?-120:0}
 const content=(trigger:RestaurantFollowupTrigger)=>({timing:timing(trigger),messageParts:parts[trigger]??initialRestaurantFollowupParts(trigger)})
 return {page:{setup:{notUsing:false,decidedAt:null,version:0},template:null,bindings:[],jobs:[],editor:'common_scenario',rows:FOLLOWUP_ORDER.map(trigger=>({store_id:'s',trigger,enabled:true,version:1,step_id:null,initial_key:trigger,default_offset_minutes:0,initial_message:'x'}))},
  board:{reviewUrl:null,couponProblems:[],testRecipient:{state:'ready',recipientKind:'self',recipient:{id:'self',displayName:'本人',pictureUrl:null}},legacyContents:FOLLOWUP_ORDER.map(trigger=>({trigger,content:content(trigger)})),
   engines:FOLLOWUP_ORDER.map(trigger=>{const reminder=['reservation_24h','reservation_2h','anniversary_before'].includes(trigger);return {trigger,engine:reminder?'reminder':'automation',targetId:`id-${trigger}`,targetVersion:1,contentRevision:'r1',enabled:true,effectiveSendingStatus:active.includes(trigger)?'active':'stopped',reason:null,detailPath:reminder?`/reminders/detail?id=id-${trigger}`:`/automations/drafts?id=id-${trigger}`,editorContent:content(trigger)}}),...board},
  form:{version:0,definition:defaultRestaurantReservationForm()}}
}
beforeEach(()=>{
 f.role='owner';f.features={automations:true,reminders:true,broadcasts:true,templates:true};clearFeatureSettingsCache()
 rememberStaffIdentity({id:'owner',tenantId:'hq',role:'owner'} as StaffMember)
 f.saveRow.mockResolvedValue({});f.coupons.mockResolvedValue({success:true,data:[]})
 f.get.mockImplementation(async()=>({success:true,data:{features:{...f.features,visit_stamps:true},version:7}}))
 f.save.mockImplementation(async(_a,data)=>{f.features={...f.features,...data.features};return {success:true,data:{version:8}}})
})
afterEach(()=>{cleanup();forgetStaffIdentity();vi.resetAllMocks()})
const card=(trigger:RestaurantFollowupTrigger)=>screen.getByRole('article',{name:FOLLOWUP_NAMES[trigger]})
async function open(data:ReturnType<typeof snapshot>){f.read.mockImplementation(async()=>structuredClone(data));render(<LineFollowupV8/>);await screen.findByRole('article',{name:'予約の回答フォーム'});await act(async()=>{})}
async function edit(trigger:RestaurantFollowupTrigger){fireEvent.click(within(card(trigger)).getByRole('button',{name:'変更する'}));return screen.findByRole('dialog',{name:`${FOLLOWUP_NAMES[trigger]}を変える`})}
async function type(name:string,value:string){const field=screen.getByRole('textbox',{name});await act(async()=>{field.textContent=value;fireEvent.input(field)})}
const confirm=async()=>{fireEvent.click(screen.getByRole('button',{name:'この内容でオンにする'}));await waitFor(()=>expect(screen.queryByRole('button',{name:'この内容でオンにする'})).toBeNull())}
async function saved(trigger:RestaurantFollowupTrigger){
 fireEvent.click(screen.getByRole('button',{name:'保存して作る'}));await waitFor(()=>expect(f.saveRow).toHaveBeenCalledWith('a','s',trigger,expect.anything()))
 return f.saveRow.mock.calls.at(-1)![3].messageBubbles as Array<{type:string;content:{flexJson:string}}>
}

describe('カードの文面',()=>{
 it('7枚とも本物のカードの形で見せ、記号を残さず、この店の名前を出す',async()=>{
  await open(snapshot())
  for(const trigger of FOLLOWUP_ORDER){const text=card(trigger).textContent!;expect(text).not.toContain('{{');expect(text).toContain('試験 "食堂"')}
  expect(card('reservation_2h').textContent).toContain('本日18時30分から2名さまで、ご来店をお待ちしております。')
  for(const label of ['行きます','変更したい','取り消す'])expect(within(card('reservation_24h')).getByText(label)).toBeTruthy()
 })
 it('見出しと文章だけを変え、日時・ボタンの形は変えずに保存する',async()=>{
  await open(snapshot());await edit('reservation_24h');await type('見出し','明日お待ちしています');await type('文章','お気軽にご連絡ください');await confirm()
  const bubbles=await saved('reservation_24h');expect(bubbles).toHaveLength(1)
  expect(JSON.parse(bubbles[0].content.flexJson)).toEqual(JSON.parse(buildRestaurantFollowupCard('reservation_24h',{heading:'明日お待ちしています',message:'お気軽にご連絡ください',reviewUrl:'',couponId:''})))
 })
 it('見出しが空なら確定させない',async()=>{
  await open(snapshot());await edit('post_visit');await type('見出し','')
  expect((screen.getByRole('button',{name:'この内容でオンにする'}) as HTMLButtonElement).disabled).toBe(true)
 })
 it('以前の初期の文のままの行だけに新しい文面を勧め、押しても保存するまで変えない',async()=>{
  await open(snapshot({post_visit:[{messageType:'text',messageContent:OLD}],review_request:[{messageType:'text',messageContent:'店が書いた文'}]}))
  await edit('review_request');expect(screen.queryByRole('button',{name:'新しい文面に替える'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'キャンセル'}))
  await edit('post_visit');fireEvent.click(screen.getByRole('button',{name:'新しい文面に替える'}))
  expect(screen.getByRole('textbox',{name:'見出し'}).textContent).toContain('ご来店ありがとうございました');expect(f.saveRow).not.toHaveBeenCalled()
  await confirm();expect((await saved('post_visit'))[0].content.flexJson).toBe(initialRestaurantFollowupParts('post_visit')[0].messageContent)
 })
})

describe('店が決める物',()=>{
 it('口コミのページが無い間は一覧に出し、試せず、押すとその欄へ移る',async()=>{
  await open(snapshot())
  expect((within(card('review_request')).getByRole('button',{name:'試す・送り始める'}) as HTMLButtonElement).disabled).toBe(true)
  expect(within(card('review_request')).getByRole('button',{name:'試す・送り始める'}).getAttribute('aria-description')).toBe(RESTAURANT_REVIEW_URL_REQUIRED)
  expect((within(card('post_visit')).getByRole('button',{name:'試す・送り始める'}) as HTMLButtonElement).disabled).toBe(false)
  fireEvent.click(within(card('review_request')).getByRole('button',{name:'設定が必要：口コミのページのURL'}))
  const field=await screen.findByRole('textbox',{name:/口コミのページのURL/})
  await waitFor(()=>expect(document.activeElement).toBe(field));expect(screen.getByText(RESTAURANT_REVIEW_URL_REQUIRED)).toBeTruthy()
 })
 it('使えないURLでは確定させず、正しいURLだけをカードのボタンへ入れる',async()=>{
  await open(snapshot());await edit('review_request');const field=screen.getByRole('textbox',{name:/口コミのページのURL/})
  fireEvent.change(field,{target:{value:'http://example.com'}});expect((screen.getByRole('button',{name:'この内容でオンにする'}) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(field,{target:{value:REVIEW}});await confirm();expect(within(card('review_request')).queryByText(/設定が必要/)).toBeNull()
  expect(readRestaurantFollowupCard('review_request','flex',(await saved('review_request'))[0].content.flexJson)?.reviewUrl).toBe(REVIEW)
 })
 it('Googleにつないだ店は、押すだけで口コミのページを入れられる',async()=>{
  await open(snapshot({}, {reviewUrl:REVIEW}));await edit('review_request');fireEvent.click(screen.getByRole('button',{name:'つないでいるGoogleのお店のページを使う'}))
  expect((screen.getByRole('textbox',{name:/口コミのページのURL/}) as HTMLInputElement).value).toBe(REVIEW)
 })
 it('使えないクーポンを選んだままの行は、理由と直す欄への入口を出す',async()=>{
  const parts=[{messageType:'flex',messageContent:buildRestaurantFollowupCard('anniversary_before',{...initialRestaurantFollowupCard('anniversary_before'),couponId:'old'})}]
  await open(snapshot({anniversary_before:parts},{couponProblems:[{trigger:'anniversary_before',couponId:'old',reason:'選んだクーポンは期限が切れています。選び直してください'}]}))
  const button=within(card('anniversary_before')).getByRole('button',{name:'設定が必要：付けるクーポン'});expect(button.getAttribute('title')).toContain('期限が切れています')
  fireEvent.click(button);await screen.findByRole('dialog',{name:`${FOLLOWUP_NAMES.anniversary_before}を変える`});await waitFor(()=>expect(f.coupons).toHaveBeenCalledWith({accountId:'a',kind:'coupon'}))
 })
 it('一斉配信がオフの店では、クーポンの口を呼ばず理由を出す',async()=>{
  f.features.broadcasts=false;await open(snapshot());await edit('anniversary_before')
  expect(screen.getByText(/「一斉配信」がオフのため選べません/)).toBeTruthy();expect(f.coupons).not.toHaveBeenCalled()
 })
})

describe('使う機能がオフの時',()=>{
 const detail=(trigger:RestaurantFollowupTrigger,role:'button'|'link')=>within(card(trigger)).getByRole(role,{name:'詳しく設定する →'})
 it('オンの機能はそのまま開き、オフの機能は移らずに聞く',async()=>{
  f.features.automations=false;await open(snapshot())
  await waitFor(()=>detail('post_visit','button'));expect(detail('reservation_24h','link').getAttribute('href')).toContain('/reminders/')
  fireEvent.click(detail('post_visit','button'));await screen.findByRole('dialog',{name:'オートメーションがオフになっています'});expect(f.push).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'やめる'}));expect(screen.queryByRole('dialog')).toBeNull();expect(f.save).not.toHaveBeenCalled()
 })
 it('オンにする時は最新の版でこの機能だけを変え、保存できてから開く',async()=>{
  f.features.automations=false;await open(snapshot());await waitFor(()=>detail('post_visit','button'));fireEvent.click(detail('post_visit','button'))
  fireEvent.click(await screen.findByRole('button',{name:'オンにして開く'}));await waitFor(()=>expect(f.push).toHaveBeenCalledWith('/automations/drafts?id=id-post_visit'))
  expect(f.save).toHaveBeenCalledTimes(1);expect(f.save).toHaveBeenCalledWith('a',{features:{automations:true},expectedVersion:7,reason:expect.stringContaining('オートメーション')})
 })
 it('保存できなければ開かず、理由と入力を残す',async()=>{
  f.features.automations=false;await open(snapshot());await edit('post_visit');await type('見出し','書きかけの見出し');await confirm()
  await waitFor(()=>detail('post_visit','button'));f.save.mockRejectedValueOnce(new ApiError(409,'ほかの担当者が先に変えました','version_conflict'))
  fireEvent.click(detail('post_visit','button'));fireEvent.click(await screen.findByRole('button',{name:'オンにして開く'}))
  await screen.findByRole('alert');expect(f.push).not.toHaveBeenCalled();expect(card('post_visit').textContent).toContain('書きかけの見出し')
  // 保存できた後も、未保存の入力があれば先に確かめる。
  fireEvent.click(screen.getByRole('button',{name:'オンにして開く'}));await waitFor(()=>expect(screen.queryByRole('button',{name:'オンにして開く'})).toBeNull())
  expect(await screen.findByRole('dialog')).toBeTruthy();expect(f.push).not.toHaveBeenCalled()
 })
 it('機能設定を変えられない人は、窓で理由を見られるが押せない',async()=>{
  f.role='staff';rememberStaffIdentity({id:'staff',tenantId:'hq',role:'staff'} as StaffMember);f.features.automations=false
  await open(snapshot());await waitFor(()=>detail('post_visit','button'));fireEvent.click(detail('post_visit','button'))
  const button=await screen.findByRole('button',{name:/オンにして開く/});expect(button.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(button);await act(async()=>{});expect(f.get).not.toHaveBeenCalled();expect(f.save).not.toHaveBeenCalled()
 })
 it('オン後の読込中に編集しても入力を保ち、編集を終えてから1回読み直す',async()=>{
  f.features.automations=false
  const stopped=snapshot(),active=snapshot({}, {}, ['reservation_created'])
  await open(stopped)
  let resolve!:(value:ReturnType<typeof snapshot>)=>void
  f.read.mockImplementationOnce(()=>new Promise(done=>{resolve=done})).mockImplementation(async()=>structuredClone(active))
  fireEvent.click(screen.getByRole('button',{name:'オートメーションをオンにする'}))
  fireEvent.click(await screen.findByRole('button',{name:'オンにする'}))
  await waitFor(()=>expect(f.read).toHaveBeenCalledTimes(2))
  await edit('post_visit');await type('見出し','編集中の内容')
  await act(async()=>{resolve(structuredClone(active))})
  expect(screen.getByRole('textbox',{name:'見出し'}).textContent).toBe('編集中の内容')
  expect(f.read).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('button',{name:'キャンセル'}))
  fireEvent.click(await screen.findByRole('button',{name:'保存せずに閉じる'}))
  await within(card('reservation_created')).findByText('送っています')
  expect(f.read).toHaveBeenCalledTimes(3)
 })
 it('停止を返すサーバーでも代替の案内を示し、オンにしたら盤面を読み直す',async()=>{
  f.features.automations=false
  const stopped=snapshot(),active=snapshot({}, {}, ['reservation_created'])
  await open(stopped)
  f.read.mockImplementation(async()=>structuredClone(f.features.automations?active:stopped))
  await within(card('reservation_created')).findByText('今は送られません')
  expect(screen.getByText(/オートメーションがオフのため/).textContent).toContain('代わりに決まった案内')
  fireEvent.click(screen.getByRole('button',{name:'オートメーションをオンにする'}))
  fireEvent.click(await screen.findByRole('button',{name:'オンにする'}))
  await within(card('reservation_created')).findByText('送っています')
  expect(f.read.mock.calls.length).toBeGreaterThan(1)
 })
 it('送る機能がオフなら「送っています」と出さず、届かない送り方の名前を知らせる',async()=>{
  f.features.reminders=false;await open(snapshot({}, {}, ['reservation_24h','post_visit']))
  await within(card('reservation_24h')).findByText('今は送られません');expect(within(card('post_visit')).getByText('送っています')).toBeTruthy()
  const notice=screen.getByText(/リマインダがオフのため/);expect(notice.textContent).toContain(FOLLOWUP_NAMES.reservation_24h);expect(notice.textContent).not.toContain(FOLLOWUP_NAMES.post_visit)
  fireEvent.click(screen.getByRole('button',{name:'リマインダをオンにする'}));fireEvent.click(await screen.findByRole('button',{name:'オンにする'}))
  await within(card('reservation_24h')).findByText('送っています');expect(f.push).not.toHaveBeenCalled()
 })
})
