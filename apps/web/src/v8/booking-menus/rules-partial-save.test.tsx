// @vitest-environment happy-dom
import React from 'react';
import {render,screen,fireEvent,act,cleanup,waitFor} from '@testing-library/react';
import {vi,it,expect,afterEach} from 'vitest';
const m=vi.hoisted(()=>({save:vi.fn(),staff:vi.fn(),onSave:null as null|(()=>void),saved:vi.fn(),noticeGet:vi.fn(),noticeSave:vi.fn(),candidates:vi.fn(),resetFeedback:null as null|(()=>void)}));
vi.mock('@/lib/api',async(original)=>{const a=await original<typeof import('@/lib/api')>();return {...a,api:{},bookingApi:{saveSettings:m.save,updateStaff:m.staff}}});
vi.mock('@/v8/booking-menus/tabs/shared',async(original)=>({...await original<typeof import('@/v8/booking-menus/tabs/shared')>(),useV8TabEdit:(o:Parameters<typeof import('@/v8/booking-menus/tabs/shared').useV8TabEdit>[0])=>{m.onSave=o.onSave}}));
vi.mock('@/lib/api/booking-notice-templates', () => ({ bookingNoticeApi: { get: (...args:unknown[]) => m.noticeGet(...args) ?? Promise.resolve({ success: true, data: { version: 0, templates: {}, unavailable: [], names: {} } }), save: m.noticeSave, candidates: m.candidates } }));
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn(),replace:vi.fn()}),useSearchParams:()=>new URLSearchParams()}));
import {ApiError} from '@/lib/api/transport/errors';
vi.mock('@/components/shared/save-feedback',async original=>{const actual=await original<typeof import('@/components/shared/save-feedback')>();return {...actual,useSaveFeedback:()=>{const feedback=actual.useSaveFeedback();m.resetFeedback=feedback.reset;return feedback}}});
import {RulesTabV8} from '@/v8/booking-menus/tabs/rules-tab';
afterEach(()=>{cleanup();vi.clearAllMocks()});
it('UI-N04 担当更新の途中失敗後は保存済みの版で再試行する',async()=>{
 const settings={version:3,timeZone:'Asia/Tokyo',bookingWindowDays:30,cutoffMinutesBefore:60,cancelDeadlineMinutesBefore:60,maxActiveBookingsPerFriend:3,approvalMode:'auto',holdMinutes:10,slotGranularityMinutes:30,businessHours:[],exceptions:[]} as unknown as React.ComponentProps<typeof RulesTabV8>['settings'];
 m.save.mockResolvedValue({success:true,data:{...settings,version:4}});m.staff.mockRejectedValue(new Error('fixture staff unavailable'));
 render(<RulesTabV8 accountId="fixture-a" settings={settings} status="ready" error={null} staff={[{id:'s',is_active:1,is_designation_optional:0} as unknown as React.ComponentProps<typeof RulesTabV8>['staff'][number]]} staffReady canEdit onSaved={m.saved} onReload={()=>{}}/>);
 fireEvent.click(screen.getByRole('switch',{name:'「指名なし」を出す'}));await act(async()=>m.onSave!());await waitFor(()=>expect(m.staff).toHaveBeenCalledTimes(1));await act(async()=>m.onSave!());
 // ：同じ内容の再試行で、完了したルールを再保存しない。
 expect(m.save.mock.calls.map(c=>c[1].expectedVersion)).toEqual([3]);expect(m.staff).toHaveBeenCalledTimes(2);expect(m.saved).not.toHaveBeenCalled();
});

it('担当を一部だけ更新できた時は、再試行で未完了の担当だけ更新する',async()=>{
 const settings={version:3,timeZone:'Asia/Tokyo',bookingWindowDays:30,cutoffMinutesBefore:60,cancelDeadlineMinutesBefore:60,maxActiveBookingsPerFriend:3,approvalMode:'auto',holdMinutes:10,slotGranularityMinutes:30,businessHours:[],exceptions:[]} as unknown as React.ComponentProps<typeof RulesTabV8>['settings'];
 m.save.mockResolvedValue({success:true,data:{...settings,version:4}});
 m.staff.mockReset().mockResolvedValueOnce({ok:true}).mockRejectedValueOnce(new Error('synthetic staff failure')).mockResolvedValue({ok:true});
 render(<RulesTabV8 accountId="fixture-a" settings={settings} status="ready" error={null} staff={[{id:'s1',is_active:1,is_designation_optional:0},{id:'s2',is_active:1,is_designation_optional:0}] as unknown as React.ComponentProps<typeof RulesTabV8>['staff']} staffReady canEdit onSaved={m.saved} onReload={()=>{}}/>);
 fireEvent.click(screen.getByRole('switch',{name:'「指名なし」を出す'}));await act(async()=>m.onSave!());await waitFor(()=>expect(m.staff).toHaveBeenCalledTimes(2));await act(async()=>m.onSave!());
 await waitFor(()=>expect(m.saved).toHaveBeenCalled());
 expect(m.staff.mock.calls.map(c=>c[1])).toEqual(['s1','s2','s2']);
})

it('数の欄の必須と保存検査をそろえ、欄下の理由と入力を保つ', async () => {
 const settings={version:3,timeZone:'Asia/Tokyo',bookingWindowDays:30,cutoffMinutesBefore:60,cancelDeadlineMinutesBefore:60,maxActiveBookingsPerFriend:3,approvalMode:'auto',holdMinutes:10,slotGranularityMinutes:30,reminderHoursBefore:4,businessHours:[],exceptions:[]} as unknown as React.ComponentProps<typeof RulesTabV8>['settings'];
 render(<RulesTabV8 accountId="fixture-a" settings={settings} status="ready" error={null} staff={[]} staffReady canEdit onSaved={m.saved} onReload={()=>{}}/>);
 const hold=screen.getByLabelText('仮押さえの保持時間') as HTMLInputElement;
 expect(hold.getAttribute('aria-required')).toBe('true');
 fireEvent.change(hold,{target:{value:'0'}});await act(async()=>m.onSave!());
 expect(m.save).not.toHaveBeenCalled();expect(hold.value).toBe('0');expect(hold.getAttribute('aria-invalid')).toBe('true');
 const reason=screen.getByText('仮押さえの保持時間は1〜1440分で指定してください。');
 expect(hold.getAttribute('aria-describedby')?.split(' ')).toContain(reason.id);
 fireEvent.change(hold,{target:{value:'20'}});
 expect(screen.queryByText('仮押さえの保持時間は1〜1440分で指定してください。')).toBeNull();
 expect(hold.value).toBe('20');
})

it.each(['上部','下部'])('お知らせの409は%sから読み直すとエラーを消し、新版で保存を再開する',async location=>{
 const settings={version:3,timeZone:'Asia/Tokyo',bookingWindowDays:30,cutoffMinutesBefore:60,cancelDeadlineMinutesBefore:60,maxActiveBookingsPerFriend:3,approvalMode:'auto',holdMinutes:10,slotGranularityMinutes:30,reminderHoursBefore:4,businessHours:[],exceptions:[]} as unknown as React.ComponentProps<typeof RulesTabV8>['settings'];
 const notice=(version:number)=>({success:true,data:{version,templates:{approved:'tpl'},unavailable:[],names:{approved:'案内'}}});
 m.noticeGet.mockResolvedValueOnce(notice(1)).mockResolvedValue(notice(2));
 m.candidates.mockResolvedValue({success:true,data:{templates:[],folders:[]}});
 m.noticeSave.mockRejectedValueOnce(new ApiError(409,'お知らせの設定が更新されています','version_conflict')).mockResolvedValue({success:true,data:{version:3,templates:{},unavailable:[],names:{}}});
 const reload=vi.fn();
 render(<RulesTabV8 accountId="fixture-a" settings={settings} status="ready" error={null} staff={[]} staffReady canEdit onSaved={m.saved} onReload={reload}/>);
 fireEvent.click(await screen.findByRole('button',{name:'いつもの文面に戻す'}));
 act(()=>m.onSave!());
 await screen.findByRole('button',{name:'最新の内容を読み直す'});
 const wasPartial=!!screen.queryByText(/できた分/);
 // 上部の保存結果だけを閉じた状態でも、下部の読み直しから回復できる。
 if(location==='下部') act(()=>m.resetFeedback!());
 const recovery=screen.getByRole('button',{name:'最新の内容を読み直す'});
 expect(screen.queryByText(/通信状態を確認/)).toBeNull();expect(m.save).not.toHaveBeenCalled();
 fireEvent.click(recovery); await waitFor(()=>expect(m.noticeGet).toHaveBeenCalledTimes(2));expect(reload).toHaveBeenCalledOnce();
 await waitFor(()=>expect(screen.queryByText(/先に保存/)).toBeNull());
 expect(wasPartial).toBe(false);
 expect(screen.queryByText(/お知らせの設定が更新されています/)).toBeNull();
 expect(screen.queryByRole('button',{name:'最新の内容を読み直す'})).toBeNull();
 fireEvent.click(await screen.findByRole('button',{name:'いつもの文面に戻す'}));
 act(()=>m.onSave!());await waitFor(()=>expect(m.noticeSave).toHaveBeenCalledTimes(2));
 expect(m.noticeSave.mock.calls.map(c=>c[1])).toEqual([1,2]);expect(m.save).not.toHaveBeenCalled();
 m.noticeGet.mockReset();m.noticeSave.mockReset();
});
