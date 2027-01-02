import { beforeEach, describe, expect, it, vi } from 'vitest';
import { INTERPOLATION_SURFACES, emptyLayout } from '@line-crm/shared';
import { interpolationCandidates } from './candidates.js';
import { getFriendFieldsForScope, listFormAnswerDefinitions } from '@line-crm/db';
import { accountFeatureAvailability } from '../../services/feature-enforcement.js';
vi.mock('@line-crm/db',async original=>({...await original<typeof import('@line-crm/db')>(),getFriendFieldsForScope:vi.fn(),listFormAnswerDefinitions:vi.fn()}));
vi.mock('../../services/feature-enforcement.js',()=>({accountFeatureAvailability:vi.fn()}));
const req={accountId:'account-a',surface:'chat' as const,media:'line' as const};
const access={tenantId:'tenant-a',fields:true,forms:true,commonVars:true};
let varRows: unknown[] = [];
const db={prepare:vi.fn(()=>({bind:()=>({all:async()=>({results:varRows})})}))} as unknown as D1Database;
beforeEach(()=>{
  varRows=[];
  vi.mocked(accountFeatureAvailability).mockResolvedValue({effectiveEnabled:true} as Awaited<ReturnType<typeof accountFeatureAvailability>>);
  vi.mocked(getFriendFieldsForScope).mockResolvedValue([]);vi.mocked(listFormAnswerDefinitions).mockResolvedValue([]);
});
describe('候補と個人の実値を混同しない',()=>{
  it('固定見本と定義を返し、実値の列を応答に含めない',async()=>{
    vi.mocked(getFriendFieldsForScope).mockResolvedValue([{id:'field',field_key:'memo',name:'見本の欄',type:'text',default_value:'秘密の既定値'}] as Awaited<ReturnType<typeof getFriendFieldsForScope>>);
    const res=await interpolationCandidates(db,req,access);
    expect(res.candidates.find(c=>c.token==='{{field.memo}}')).toMatchObject({perRecipient:true,example:'見本の情報'});
    expect(JSON.stringify(res)).not.toContain('秘密の既定値');
  });
  it('添付の候補は理由付きで文字として選べない',async()=>{
    vi.mocked(getFriendFieldsForScope).mockResolvedValue([{id:'field',field_key:'photo',name:'見本写真',type:'image'}] as Awaited<ReturnType<typeof getFriendFieldsForScope>>);
    expect((await interpolationCandidates(db,req,access)).candidates.find(c=>c.token==='{{field.photo}}')).toMatchObject({type:'attachment',example:null,disabledReason:{code:'attachment_only'}});
  });
  it('権限がなければ定義を読まない',async()=>{
    await interpolationCandidates(db,req,{...access,fields:false,forms:false,commonVars:false});expect(getFriendFieldsForScope).not.toHaveBeenCalled();expect(listFormAnswerDefinitions).not.toHaveBeenCalled();
  });
  it('機能が止まっていれば定義を読まない',async()=>{
    vi.mocked(accountFeatureAvailability).mockResolvedValue({effectiveEnabled:false} as Awaited<ReturnType<typeof accountFeatureAvailability>>);
    await interpolationCandidates(db,req,access);expect(getFriendFieldsForScope).not.toHaveBeenCalled();expect(listFormAnswerDefinitions).not.toHaveBeenCalled();
  });
  it('他媒体では本人対応のない差し込みを選ばせない',async()=>{
    const res=await interpolationCandidates(db,{...req,media:'instagram'},access);expect(res.candidates.every(c=>c.disabledReason?.code==='unsupported_media')).toBe(true);expect(res.capabilities).toEqual({dateOffset:false,daysUntil:false});
  });
  it('リマインダのdateの旧い意味を保つ',async()=>{
    const res=await interpolationCandidates(db,{...req,surface:'reminder'},access);expect(res.candidates.find(c=>c.token==='{{date}}')?.category).toBe('reservation');expect(res.capabilities.dateOffset).toBe(false);
  });
  it('旧い不正IDのフォームがあっても候補API全体を落とさない',async()=>{
    const layout=emptyLayout();layout.header=[{id:'bad id',name:'memo',label:'見本',kind:'input',type:'text'}];
    vi.mocked(listFormAnswerDefinitions).mockResolvedValue([{id:'form-id',name:'見本フォーム',layout:JSON.stringify(layout)}]);
    const res=await interpolationCandidates(db,req,access);
    expect(res.candidates.some(c=>c.category==='form_answer')).toBe(false);
  });
  it('期限切れは選ばせず、使える代替値がある項目だけ残す',async()=>{
    const row={id:'var-id',name:'見本',var_key:'hours',type:'text',status:'active',valid_from:null,valid_until:'2020-01-01T00:00:00Z',expiry_behavior:'stop',value_usable:1,fallback_usable:0};
    varRows=[row];
    expect((await interpolationCandidates(db,req,access)).candidates.find(c=>c.category==='common_var')?.disabledReason?.code).toBe('unavailable');
    varRows=[{...row,expiry_behavior:'fallback',fallback_usable:1}];
    expect((await interpolationCandidates(db,req,access)).candidates.find(c=>c.category==='common_var')?.disabledReason).toBeNull();
  });
  it('未接続の入力欄は押せる候補を出さない',async()=>{
    const res=await interpolationCandidates(db,{...req,surface:'ec_auto_line'},access);
    expect(res.candidates.every(c=>c.disabledReason !== null)).toBe(true);
    expect(res.capabilities).toEqual({dateOffset:false,daysUntil:false});
  });

  it('予約の記法を共通情報から分け、予約機能停止時は選ばせない',async()=>{
    const res=await interpolationCandidates(db,req,access);
    expect(res.candidates.filter(c=>c.category==='reservation').every(c=>c.token.startsWith('{{reservation.'))).toBe(true);
    vi.mocked(accountFeatureAvailability).mockImplementation(async(_db,_id,feature)=>({effectiveEnabled:feature!=='booking'&&feature!=='events'&&feature!=='restaurant_test'} as Awaited<ReturnType<typeof accountFeatureAvailability>>));
    const stopped=await interpolationCandidates(db,req,access);
    expect(stopped.candidates.filter(c=>c.category==='reservation').every(c=>c.disabledReason?.code==='feature_disabled')).toBe(true);
  });

  it('イベントだけ有効でも予約候補を使え、未接続の保存経路は開けない',async()=>{
    vi.mocked(accountFeatureAvailability).mockImplementation(async(_db,_id,feature)=>({effectiveEnabled:feature==='events'} as Awaited<ReturnType<typeof accountFeatureAvailability>>));
    for(const surface of ['chat','mobile_chat','chat_schedule','scenario_first_step','scenario_step','auto_reply','broadcast','template','reminder'] as const) {
      const connected=await interpolationCandidates(db,{...req,surface},access);
      expect(connected.candidates.filter(c=>c.category==='reservation').every(c=>c.disabledReason===null)).toBe(true);
    }
    for(const surface of ['ec_auto_line','nen_campaign','booking_notice','mileage_notification'] as const) {
      const res=await interpolationCandidates(db,{...req,surface},access);
      expect(res.candidates.filter(c=>c.category==='reservation').every(c=>c.disabledReason?.code==='unsupported_surface')).toBe(true);
    }
  });

});

it('来店フォローでは、名前・店・日付・予約・情報欄・共通情報を選べる',async()=>{
  const {candidates}=await interpolationCandidates(db,{...req,surface:'restaurant_followup'},access);
  for(const category of ['name','store','date','reservation'] as const) {
    const shown=candidates.filter(c=>c.category===category);
    expect(shown.length,category).toBeGreaterThan(0);
    expect(shown.every(c=>c.disabledReason===null),category).toBe(true);
  }
  expect(candidates.some(c=>/接続を準備|接続準備中/.test(c.disabledReason?.message??''))).toBe(false);
});

it('来店フォローの予約の日時と人数は、LINEの来店フォローで予約機能がある店だけに出す',async()=>{
  const visit=async(patch:object)=>(await interpolationCandidates(db,{...req,...patch},access)).candidates.filter(c=>c.token.startsWith('{{var.restaurant_visit_'));
  const shown=await visit({surface:'restaurant_followup'});
  expect(shown.map(c=>c.token)).toEqual(['{{var.restaurant_visit_summary}}','{{var.restaurant_visit_date}}','{{var.restaurant_visit_time}}']);
  expect(shown.every(c=>c.disabledReason===null&&c.perRecipient&&Boolean(c.example))).toBe(true);
  for(const surface of ['chat','broadcast','reminder','template'] as const) expect(await visit({surface})).toEqual([]);
  expect(await visit({surface:'restaurant_followup',media:'email'})).toEqual([]);
  vi.mocked(accountFeatureAvailability).mockResolvedValue({effectiveEnabled:false} as Awaited<ReturnType<typeof accountFeatureAvailability>>);
  expect(await visit({surface:'restaurant_followup'}).catch(()=>[])).toEqual([]);
});

it('送信で解決する経路だけ回答と日付生成を開放する',async()=>{
  const layout=emptyLayout();layout.header=[{id:'block-a',name:'answer',label:'見本の質問',kind:'input',type:'text'}];
  vi.mocked(listFormAnswerDefinitions).mockResolvedValue([{id:'form-a',name:'見本フォーム',layout:JSON.stringify(layout)}]);
  for(const surface of ['chat','mobile_chat','chat_schedule','scenario_first_step','scenario_step','auto_reply','broadcast','template'] as const) {
    const response=await interpolationCandidates(db,{...req,surface},access);
    expect(response.candidates.find(c=>c.category==='form_answer')?.disabledReason).toBeNull();
    expect(response.capabilities).toEqual({dateOffset:true,daysUntil:true});
  }
  for(const surface of ['ec_auto_line','nen_campaign','booking_notice','mileage_notification'] as const) {
    const response=await interpolationCandidates(db,{...req,surface},access);
    expect(response.candidates.find(c=>c.category==='form_answer')?.disabledReason?.code).toBe('unsupported_surface');
  }
});

it('リマインダは友だち情報・共通情報・回答・予約を選べ、文字にできない添付を断る',async()=>{
  vi.mocked(getFriendFieldsForScope).mockResolvedValue([{id:'field',field_key:'memo',name:'見本の欄',type:'text'},{id:'photo',field_key:'photo',name:'写真',type:'image'}] as Awaited<ReturnType<typeof getFriendFieldsForScope>>);
  varRows=[{id:'var-id',name:'見本',var_key:'hours',type:'text',status:'active',valid_from:null,valid_until:null,expiry_behavior:'stop',value_usable:1,fallback_usable:0}];
  const layout=emptyLayout();layout.header=[{id:'block-a',name:'answer',label:'見本の質問',kind:'input',type:'text'}];
  vi.mocked(listFormAnswerDefinitions).mockResolvedValue([{id:'form-a',name:'見本フォーム',layout:JSON.stringify(layout)}]);
  const response=await interpolationCandidates(db,{...req,surface:'reminder'},access);
  for(const token of ['{{name}}','{{account.name}}','{{liff_id}}','{{date}}','{{field.memo}}','{{var.hours}}','{{answer:form-a:block-a}}','{{reservation.reservation_datetime}}','{{reservation.menu_name}}','{{reservation.meet_url}}']) {
    expect(response.candidates.find(c=>c.token===token),token).toMatchObject({disabledReason:null});
  }
  expect(response.candidates.find(c=>c.token==='{{field.photo}}')).toMatchObject({disabledReason:{code:'attachment_only'}});
  expect(response.capabilities).toEqual({dateOffset:false,daysUntil:false});
});

it.each(INTERPOLATION_SURFACES)('%s の公開種類と日付計算は送信経路に一致する',async surface=>{
  const response=await interpolationCandidates(db,{...req,surface},access);
  const unsupported=['ec_auto_line','nen_campaign','booking_notice','mileage_notification'].includes(surface);
  expect(response.candidates.filter(c=>c.disabledReason===null).length>0).toBe(!unsupported);
  expect(response.candidates.some(c=>c.disabledReason?.code==='resolver_pending')).toBe(false);
  expect(response.capabilities).toEqual({dateOffset:!unsupported&&surface!=='reminder',daysUntil:!unsupported&&surface!=='reminder'});
});

it('友だち追加のあいさつでは、まだ誰も持っていない回答と予約だけを、理由を出して選ばせない',async()=>{
  const layout=emptyLayout();layout.header=[{id:'block-a',name:'answer',label:'見本の質問',kind:'input',type:'text'}];
  vi.mocked(listFormAnswerDefinitions).mockResolvedValue([{id:'form-a',name:'見本フォーム',layout:JSON.stringify(layout)}]);
  vi.mocked(getFriendFieldsForScope).mockResolvedValue([{id:'field',field_key:'memo',name:'見本の欄',type:'text'}] as Awaited<ReturnType<typeof getFriendFieldsForScope>>);
  const {candidates}=await interpolationCandidates(db,{...req,surface:'friend_add'},access);
  const closed=candidates.filter(c=>c.category==='form_answer'||c.category==='reservation');
  expect(new Set(closed.map(c=>c.category)).size).toBe(2);
  expect(closed.every(c=>c.disabledReason?.code==='unsupported_surface'&&c.disabledReason.message.includes('あいさつが届かない'))).toBe(true);
  for(const category of ['name','store','date','friend_field'] as const)expect(candidates.some(c=>c.category===category&&c.disabledReason===null)).toBe(true);
});
