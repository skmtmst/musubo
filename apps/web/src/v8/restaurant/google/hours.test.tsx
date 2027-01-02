// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyHoursWorkspace, HOURS_WEEKDAYS, type HoursWorkspace, type OpeningWeek, type StaffMember } from '@line-crm/shared'
import type { GoogleProfileData } from '@/lib/restaurant-google-api'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { ApiError } from '@/lib/api/transport/errors'
import HoursPage from './hours'
import { hoursHolidayRangeNote } from './hours-model'
const mocks=vi.hoisted(()=>({profile:vi.fn(),hoursWorkspace:vi.fn(),saveHoursWorkspace:vi.fn(),reviewHoursWorkspace:vi.fn(),sendChange:vi.fn(),change:vi.fn(),proposeHours:vi.fn(),allowed:true}))
vi.mock('@/lib/restaurant-google-api',()=>({restaurantGoogleApi:mocks}))
vi.mock('./use-google-permission',()=>({useGooglePermission:()=>({allowed:mocks.allowed,known:true,lockedReason:mocks.allowed?undefined:'管理者のみ変更できます'})}))
vi.mock('next/navigation',async()=>(await import('@/test-utils/navigation-mock')).navigationMock())
const weekly=Object.fromEntries(HOURS_WEEKDAYS.map(d=>[d,d==='WEDNESDAY'?[]:[{open:'11:00',close:'22:00'}]])) as OpeningWeek
const profile:GoogleProfileData={success:true,store:{id:'store-a',name:'対象店',lineAccountId:'a'},profile:{name:'locations/a',title:'対象店',address:null,phone:null,websiteUri:null,description:null,openStatus:'OPEN',regularHours:weekly,specialHours:[],mapsUri:null},today:{date:'2026-11-04',weekday:'WEDNESDAY',holidayName:null,periods:[],closed:true,special:false},holidays:[],timeZone:'Asia/Tokyo',closed:false,photoCount:0,googleUpdates:null,fetchedAt:'2026-11-04T03:00:00Z',stale:false,refreshError:null,pendingChangeCount:0,writeEnabled:true,aiAvailable:true,permissions:{canManageConnection:true,canPublishReply:true,canSendChange:true}}
let stored=emptyHoursWorkspace(),version=0
beforeEach(()=>{
 vi.clearAllMocks();mocks.allowed=true;stored=emptyHoursWorkspace();version=0
 mocks.profile.mockResolvedValue(profile)
 mocks.hoursWorkspace.mockImplementation(async()=>({version,data:structuredClone(stored),history:[],holidays:[{date:'2026-11-23',name:'勤労感謝の日'},{date:'2027-01-01',name:'元日'},{date:'2027-01-11',name:'成人の日'}],serviceTypes:[{id:'TAKEOUT',label:'テイクアウト'}]}))
 mocks.saveHoursWorkspace.mockImplementation(async(_id:string,_version:number,data:HoursWorkspace)=>{stored=structuredClone(data);return {version:++version,data:stored,history:[]}})
 mocks.reviewHoursWorkspace.mockResolvedValue({changes:[{id:'change-a',kind:'special_hours',status:'draft',target:{dates:['2026-11-14','2026-11-18']},before:[{date:'2026-11-14',periods:weekly.SATURDAY}],after:[{date:'2026-11-14',closed:true,periods:[]},{date:'2026-11-18',closed:true,periods:[]}],reservationImpactCount:0}]})
 mocks.sendChange.mockResolvedValue({success:true})
})
afterEach(()=>{cleanup();forgetStaffIdentity();sessionStorage.clear()})
async function open(){render(<HoursPage accountId="a" tabs={<span>営業時間</span>}/>);await screen.findByRole('heading',{name:'毎週の営業時間'})}
async function dates(){fireEvent.click(screen.getByRole('button',{name:'日付を指定'}));return await screen.findByRole('dialog',{name:'特別営業日の変更'})}
async function pick(dialog:HTMLElement,date:string){fireEvent.click(within(dialog).getByRole('button',{name:date,exact:true}));await waitFor(()=>expect(mocks.saveHoursWorkspace).toHaveBeenCalled())}
/** 自動保存は最後の入力から0.6秒後に始まる。混んだ計算機でも保存が済むまで待つ。 */
const AUTOSAVED={timeout:5000}
describe('営業時間ツールの操作',()=>{
 it('文章の変更案を日付の編集へ引き継ぎ、既存の別日の下書きも保持する',async()=>{
  stored.draft.days=[{date:'2026-11-14',closed:true,periods:[]}]
  mocks.proposeHours.mockResolvedValue({change:{id:'text-a',kind:'special_hours',summary:'11月18日と20日を休業',after:[{date:'2026-11-18',closed:true,periods:[]},{date:'2026-11-20',closed:true,periods:[]}]}})
  await open();fireEvent.click(screen.getByRole('button',{name:'文章で入力',exact:true}));const dialog=await screen.findByRole('dialog',{name:'文章で入力'});fireEvent.change(within(dialog).getByRole('textbox'),{target:{value:'11月18日を休業'}});fireEvent.click(within(dialog).getByRole('button',{name:'変更案を作る'}));await within(dialog).findByRole('heading',{name:'読み取った変更案'});expect(within(dialog).getByText('2日 休業')).toBeTruthy();expect(within(dialog).queryByText(/日から毎週の営業時間に戻ります/)).toBeNull();await waitFor(()=>expect(stored.draft.days.map(d=>d.date)).toEqual(['2026-11-14','2026-11-18','2026-11-20']));fireEvent.click(within(dialog).getByRole('button',{name:'日付や時間を直す'}));expect(await screen.findByRole('dialog',{name:'特別営業日の変更'})).toBeTruthy()
 })
 it('日付の選択を全部解除すると、その編集で追加した下書きも取り除く',async()=>{
  await open();const dialog=await dates();await pick(dialog,'2026-11-14');fireEvent.click(within(dialog).getByRole('button',{name:'2026-11-14',exact:true}));await waitFor(()=>expect(stored.draft.days).toEqual([]));expect(within(dialog).getByRole('button',{name:'変更内容を確認'})).toHaveProperty('disabled',true)
 })
 it('選択した複数の日付をまとめて解除すると、確認へ進めなくなる',async()=>{
  await open();const dialog=await dates();await pick(dialog,'2026-11-14');await pick(dialog,'2026-11-18');expect(within(dialog).getByText('選択中 2日')).toBeTruthy();fireEvent.click(within(dialog).getByRole('button',{name:'すべて解除'}));await waitFor(()=>expect(stored.draft.days).toEqual([]));expect(within(dialog).getByRole('button',{name:'変更内容を確認'})).toHaveProperty('disabled',true)
 })
 it('メモは追加操作で開き、指定した日の下書きに保存する',async()=>{
  await open();const dialog=await dates();await pick(dialog,'2026-11-14');expect(within(dialog).queryByRole('textbox',{name:'メモ'})).toBeNull();fireEvent.click(within(dialog).getByRole('button',{name:'メモを追加'}));fireEvent.change(within(dialog).getByRole('textbox',{name:'メモ'}),{target:{value:'振替営業'}});await waitFor(()=>expect(stored.notes['2026-11-14']).toBe('振替営業'));expect(mocks.sendChange).not.toHaveBeenCalled()
 })
 it('読み取り前の文章を閉じるときは確認し、編集を続ければ入力を保つ',async()=>{
  await open();fireEvent.click(screen.getByRole('button',{name:'文章で入力'}));const panel=await screen.findByRole('dialog',{name:'文章で入力'});const field=within(panel).getByRole('textbox');fireEvent.change(field,{target:{value:'来週の月曜は休業'}});fireEvent.click(within(panel).getAllByRole('button',{name:'閉じる',exact:true}).at(-1)!);const check=await screen.findByRole('dialog',{name:'保存していない変更があります'});fireEvent.click(within(check).getByRole('button',{name:'編集を続ける'}));expect((field as HTMLTextAreaElement).value).toBe('来週の月曜は休業');expect(screen.getByRole('dialog',{name:'文章で入力'})).toBeTruthy()
 })
 it('サービスの種類の候補だけをEscapeで閉じ、編集パネルは残す',async()=>{
  stored.services=[{id:'takeout',kind:'takeout',label:'テイクアウト',googleTypeId:'TAKEOUT',sameWeekdays:true,weekdays:HOURS_WEEKDAYS,periods:[{open:'17:00',close:'22:00'}],orderDeadline:'',menu:''}];version=1
  await open();fireEvent.click(screen.getByRole('button',{name:'開く'}));fireEvent.click(screen.getByRole('button',{name:'編集',exact:true}));const dialog=await screen.findByRole('dialog',{name:'サービスの営業時間'});const trigger=within(dialog).getByRole('button',{name:'サービスの種類'});fireEvent.click(trigger);fireEvent.keyDown(trigger,{key:'Escape'});expect(within(dialog).getByRole('button',{name:'サービスの種類'}).getAttribute('aria-expanded')).toBe('false');expect(screen.getByRole('dialog',{name:'サービスの営業時間'})).toBeTruthy()
 })
 it('離れた日付の下書きを復元し、無選択では確認を止める',async()=>{
  await open();const dialog=await dates();expect(within(dialog).getByRole('button',{name:'変更内容を確認'})).toHaveProperty('disabled',true)
  await pick(dialog,'2026-11-14');await pick(dialog,'2026-11-18');await waitFor(()=>expect(stored.draft.days.map(d=>d.date)).toEqual(['2026-11-14','2026-11-18']))
  expect(stored.draft.days.some(d=>d.date==='2026-11-15')).toBe(false)
  expect(mocks.sendChange).not.toHaveBeenCalled();cleanup();await open();expect(screen.getByRole('button',{name:'変更内容を確認'})).toBeTruthy()
 })
 it('再読み込みで同じ日付の編集と未保存入力を戻し、保存を実行しない',async()=>{
  rememberStaffIdentity({id:'owner',tenantId:'tenant',name:'担当者',role:'owner'} as StaffMember)
  await open();const dialog=await dates()
  fireEvent.click(within(dialog).getByRole('button',{name:'2026-11-14',exact:true}))
  cleanup();await open()
  const restored=await screen.findByRole('dialog',{name:'特別営業日の変更'})
  expect(within(restored).getByRole('button',{name:'2026-11-14',exact:true}).getAttribute('aria-pressed')).toBe('true')
  expect(mocks.saveHoursWorkspace).not.toHaveBeenCalled()
  expect(mocks.reviewHoursWorkspace).not.toHaveBeenCalled()
  expect(mocks.sendChange).not.toHaveBeenCalled()
 })
 it('変更内容を確認中の再読み込みは保存済みの変更案だけを読み直す',async()=>{
  rememberStaffIdentity({id:'owner',tenantId:'tenant',name:'担当者',role:'owner'} as StaffMember)
  await open();const dialog=await dates();await pick(dialog,'2026-11-14')
  fireEvent.click(within(dialog).getByRole('button',{name:'変更内容を確認'}))
  await screen.findByRole('heading',{name:'選択した2日の営業時間'})
  const reviewed=await mocks.reviewHoursWorkspace.mock.results[0].value
  mocks.change.mockResolvedValue({change:reviewed.changes[0]})
  cleanup();render(<HoursPage accountId="a" tabs={<span>営業時間</span>}/>)
  await screen.findByRole('heading',{name:'選択した2日の営業時間'})
  expect(mocks.change).toHaveBeenCalledWith('a','change-a')
  expect(mocks.reviewHoursWorkspace).toHaveBeenCalledTimes(1)
  expect(mocks.sendChange).not.toHaveBeenCalled()
 })
 it('確認前にGoogleへ送らず、送信失敗後も同じ変更案で再試行する',async()=>{
  await open();const dialog=await dates();await pick(dialog,'2026-11-14');await waitFor(()=>expect(within(dialog).getByRole('button',{name:'変更内容を確認'})).toHaveProperty('disabled',false))
  fireEvent.click(within(dialog).getByRole('button',{name:'変更内容を確認'}));await screen.findByRole('heading',{name:'選択した2日の営業時間'});expect(mocks.sendChange).not.toHaveBeenCalled()
  mocks.sendChange.mockRejectedValueOnce(new ApiError(409,'Googleの今の営業時間を確認できないため、反映できません。7曜日すべての営業時間を入れてください'));mocks.change.mockResolvedValue({change:{id:'change-a',kind:'special_hours',status:'pending_confirm',target:{dates:['2026-11-14']},before:[],after:[{date:'2026-11-14',closed:true,periods:[]}],reservationImpactCount:0}})
  fireEvent.click(screen.getByRole('button',{name:'Googleに反映する'}));await screen.findByText('Googleの今の営業時間を確認できないため、反映できません。7曜日すべての営業時間を入れてください');expect(screen.getByRole('heading',{name:'営業時間',exact:true})).toBeTruthy();expect(stored.draft.reviewIds).toEqual(['change-a'])
  fireEvent.click(screen.getByRole('button',{name:'確認して再送する'}));await screen.findByRole('heading',{name:'選択した1日の営業時間'});fireEvent.click(screen.getByRole('button',{name:'Googleに反映する'}));await screen.findByText('Googleに営業時間の変更を送信しました');expect(mocks.sendChange).toHaveBeenLastCalledWith('a','change-a')
 })
 it('保存が競合したときに入力を上書きせず、送信も起動しない',async()=>{
  mocks.saveHoursWorkspace.mockRejectedValue(new Error('conflict'));await open();const dialog=await dates();fireEvent.click(within(dialog).getByRole('button',{name:'2026-11-14',exact:true}));await screen.findByText(/下書きを保存できませんでした/);expect(mocks.sendChange).not.toHaveBeenCalled();expect(within(dialog).getByRole('button',{name:'2026-11-14',exact:true}).getAttribute('aria-pressed')).toBe('true')
 })
 it('閲覧だけの人は内容を見られるが変更・保存・送信できない',async()=>{
  mocks.allowed=false;await open();fireEvent.click(screen.getByRole('button',{name:'日付を指定'}));expect(screen.queryByRole('dialog',{name:'特別営業日の変更'})).toBeNull();expect(mocks.saveHoursWorkspace).not.toHaveBeenCalled();expect(mocks.sendChange).not.toHaveBeenCalled()
 })
})

it('連休の範囲は月またぎでも終了月を表示する', () => {
 expect(hoursHolidayRangeNote('2027-01-01','2027-01-03')).toBe('1/1 – 3の連休')
 expect(hoursHolidayRangeNote('2026-12-31','2027-01-03')).toBe('12/31 – 1/3の連休')
})

it('取得不能の通常営業時間は確認不能と表示し、編集で営業を設定できる', async()=>{
 mocks.profile.mockResolvedValue({...profile,profile:{...profile.profile,regularHoursKnown:false,regularHours:Object.fromEntries(Object.keys(weekly).map(d=>[d,[]]))}})
 await open()
 expect(screen.getAllByText('確認できません').length).toBeGreaterThan(0)
 expect(screen.queryByText('水曜日の定休日')).toBeNull()
 fireEvent.click(screen.getByRole('button',{name:'月曜日を編集'}))
 const dialog=await screen.findByRole('dialog')
 const openRadio=within(dialog).getByRole('radio',{name:'営業する'})
 const closedRadio=within(dialog).getByRole('radio',{name:'定休日にする'})
 expect(openRadio).toHaveProperty('checked',false)
 expect(closedRadio).toHaveProperty('checked',false)
 expect(closedRadio).toHaveProperty('disabled',false)
 fireEvent.click(openRadio)
 await waitFor(()=>expect(mocks.saveHoursWorkspace).toHaveBeenCalled())
 expect(stored.draft.weekly?.MONDAY.length).toBeGreaterThan(0)
})

it.each(['special','partial','holiday'])('取得不能でも判明している今日の時間は隠さない: %s', async kind=>{
 const empty=Object.fromEntries(Object.keys(weekly).map(d=>[d,[]]))
 const p={...profile,profile:{...profile.profile,regularHoursKnown:false,regularHours:empty,specialHours:kind==='special'?[{date:profile.today.date,closed:false,periods:[{open:'12:00',close:'13:00'}]}]:[]}}
 if(kind==='partial')p.profile.regularHours.WEDNESDAY=[{open:'12:00',close:'13:00'}]
 if(kind==='holiday'){stored.holiday={mode:'custom',periods:[{open:'12:00',close:'13:00'}],overrideClosedWeekday:true};mocks.hoursWorkspace.mockResolvedValue({version:0,data:structuredClone(stored),history:[],holidays:[{date:profile.today.date,name:'見本祝日'}],serviceTypes:[]})}
 mocks.profile.mockResolvedValue(p)
 await open()
 expect(screen.queryByText('本日は休業')).toBeNull()
 expect(screen.getAllByText(/12:00/).length).toBeGreaterThan(0)
})

it('取得不能の未選択では曜日を選び直しても案を保存しない',async()=>{
 mocks.profile.mockResolvedValue({...profile,profile:{...profile.profile,regularHoursKnown:false,regularHours:Object.fromEntries(Object.keys(weekly).map(d=>[d,[]]))}})
 await open();fireEvent.click(screen.getByRole('button',{name:'月曜日を編集'}));const dialog=await screen.findByRole('dialog');
 fireEvent.click(within(dialog).getByRole('button',{name:'火曜日'}));
 await new Promise(resolve=>setTimeout(resolve,800));
 expect(mocks.saveHoursWorkspace).not.toHaveBeenCalled();expect(within(dialog).getByRole('radio',{name:'営業する'})).toHaveProperty('checked',false)
})
it('一部取得の既知の曜日は定休日を設定できる',async()=>{
 mocks.profile.mockResolvedValue({...profile,profile:{...profile.profile,regularHoursKnown:false}})
 await open();fireEvent.click(screen.getByRole('button',{name:'月曜日を編集'}));const dialog=await screen.findByRole('dialog');
 const closed=within(dialog).getByRole('radio',{name:'定休日にする'});expect(closed).toHaveProperty('disabled',false);fireEvent.click(closed);
 await waitFor(()=>expect(mocks.saveHoursWorkspace).toHaveBeenCalled());expect(stored.draft.weekly?.MONDAY).toEqual([])
})

it('未知の曜日も明示した定休日を保存し、別曜日の案を保持する',async()=>{
 const empty=Object.fromEntries(Object.keys(weekly).map(d=>[d,[]]))
 mocks.profile.mockResolvedValue({...profile,profile:{...profile.profile,regularHoursKnown:false,regularHours:empty}})
 stored.draft.weekly={...empty,TUESDAY:[{open:'12:00',close:'13:00'}]} as GoogleProfileData['profile']['regularHours']
 await open();fireEvent.click(screen.getByRole('button',{name:'月曜日を編集'}));let dialog=await screen.findByRole('dialog');
 fireEvent.click(within(dialog).getByRole('radio',{name:'営業する'}));await waitFor(()=>expect(stored.draft.weekly?.MONDAY.length).toBeGreaterThan(0))
 fireEvent.click(within(dialog).getByRole('radio',{name:'定休日にする'}));await waitFor(()=>expect(stored.draft.weekly?.MONDAY).toEqual([]))
 expect(stored.draft.weekly?.TUESDAY).toEqual([{open:'12:00',close:'13:00'}]);
 expect(within(dialog).getByRole('radio',{name:'営業する'})).toHaveProperty('checked',false);expect(within(dialog).getByRole('radio',{name:'定休日にする'})).toHaveProperty('checked',true)
 expect(stored.draft.confirmedWeekdays).toContain('MONDAY')
 await waitFor(()=>expect(within(dialog).getAllByRole('button',{name:'閉じる'}).at(-1)).toHaveProperty('disabled',false));fireEvent.click(within(dialog).getAllByRole('button',{name:'閉じる'}).at(-1)!);await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull())
 fireEvent.click(screen.getByRole('button',{name:'火曜日を編集'}));dialog=await screen.findByRole('dialog');fireEvent.click(within(dialog).getByRole('radio',{name:'定休日にする'}));
 await waitFor(()=>expect(stored.draft.weekly?.TUESDAY).toEqual([]))
 expect(stored.draft.confirmedWeekdays).toEqual(expect.arrayContaining(['MONDAY','TUESDAY']))
})

it.each([true,false])('文章で日曜を指定しても他曜日の下書きと確認を保持する: 定休日%s',async closed=>{
 const empty=Object.fromEntries(HOURS_WEEKDAYS.map(d=>[d,[]])) as OpeningWeek
 mocks.profile.mockResolvedValue({...profile,profile:{...profile.profile,regularHoursKnown:false,regularHours:empty}})
 stored.draft.weekly={...weekly,SUNDAY:[]};stored.draft.confirmedWeekdays=HOURS_WEEKDAYS.filter(d=>d!=='SUNDAY')
 mocks.proposeHours.mockResolvedValue({change:{id:'text-week',kind:'regular_hours',summary:'日曜を変更',target:{weekdays:['SUNDAY']},after:{...empty,SUNDAY:closed?[]:[{open:'12:00',close:'18:00'}]}}})
 await open();fireEvent.click(screen.getByRole('button',{name:'文章で入力'}));const dialog=await screen.findByRole('dialog');
 fireEvent.change(within(dialog).getByRole('textbox',{name:'文章で入力'}),{target:{value:closed?'日曜は定休日':'日曜は12時から18時'}})
 fireEvent.click(within(dialog).getByRole('button',{name:'変更案を作る'}))
 await waitFor(()=>expect(stored.draft.confirmedWeekdays).toContain('SUNDAY'))
 expect(stored.draft.weekly?.MONDAY).toEqual(weekly.MONDAY)
 expect(stored.draft.weekly?.SUNDAY).toEqual(closed?[]:[{open:'12:00',close:'18:00'}])
})

it('文章を作り直すと前の読み取りを外し、Googleと同じ指定曜日も下書きへ戻す',async()=>{
 stored.draft.weekly={...weekly,MONDAY:[{open:'10:00',close:'18:00'}]}
 const after={...weekly,MONDAY:[{open:'11:00',close:'22:00'}],TUESDAY:[{open:'11:00',close:'22:00'}],SATURDAY:[],SUNDAY:[]}
 mocks.proposeHours.mockResolvedValueOnce({weekdays:['SATURDAY'],change:{id:'first',kind:'regular_hours',summary:'土曜休み',target:{weekdays:['SATURDAY']},after}}).mockResolvedValueOnce({weekdays:['MONDAY','SUNDAY'],change:{id:'second',kind:'regular_hours',summary:'月日を変更',target:{weekdays:['SUNDAY']},after}})
 await open();fireEvent.click(screen.getByRole('button',{name:'文章で入力'}));const dialog=await screen.findByRole('dialog');const textbox=within(dialog).getByRole('textbox',{name:'文章で入力'});
 fireEvent.change(textbox,{target:{value:'土曜休み'}});fireEvent.click(within(dialog).getByRole('button',{name:'変更案を作る'}));await waitFor(()=>expect(stored.draft.weekly?.SATURDAY).toEqual([]));
 fireEvent.change(textbox,{target:{value:'月曜は通常どおり、日曜休み'}});fireEvent.click(within(dialog).getByRole('button',{name:'変更案を作る'}));
 await waitFor(()=>expect(stored.draft.weekly?.MONDAY).toEqual(weekly.MONDAY));expect(stored.draft.weekly?.SATURDAY).toEqual(weekly.SATURDAY);expect(stored.draft.confirmedWeekdays).not.toContain('SATURDAY');expect(stored.draft.confirmedWeekdays).toEqual([])
})

it('分からない曜日が残る下書きは確認要求の前に知らせる',async()=>{
 mocks.profile.mockResolvedValue({...profile,profile:{...profile.profile,regularHoursKnown:false,regularHours:Object.fromEntries(HOURS_WEEKDAYS.map(d=>[d,[]]))}})
 stored.draft.weekly=structuredClone(weekly);stored.draft.weekly.WEDNESDAY=[];stored.draft.confirmedWeekdays=['MONDAY'];version=1
 await open();fireEvent.click(screen.getByRole('button',{name:'変更内容を確認'}))
 await screen.findByText('7曜日すべての営業時間を入れてください。')
 expect(mocks.reviewHoursWorkspace).not.toHaveBeenCalled()
})
it('取得できている曜日を編集しても確認済みの印を残さない',async()=>{
 await open();fireEvent.click(screen.getByRole('button',{name:'月曜日を編集'}))
 const dialog=await screen.findByRole('dialog',{name:/毎週/})
 fireEvent.click(within(dialog).getByRole('radio',{name:'定休日にする'}))
 await waitFor(()=>expect(mocks.saveHoursWorkspace).toHaveBeenCalled())
 expect(stored.draft.confirmedWeekdays??[]).toEqual([])
})

it('分からない曜日が残る時は、編集引き出しや営業予定から確認を押してもその場に理由を出す',async()=>{
 mocks.profile.mockResolvedValue({...profile,profile:{...profile.profile,regularHoursKnown:false,regularHours:Object.fromEntries(HOURS_WEEKDAYS.map(d=>[d,[]]))}})
 await open()
 fireEvent.click(screen.getByRole('button',{name:'月曜日を編集'}))
 const dialog=await screen.findByRole('dialog',{name:'毎週の営業時間を編集'})
 fireEvent.click(within(dialog).getByRole('radio',{name:'営業する'}))
 await waitFor(()=>expect(mocks.saveHoursWorkspace).toHaveBeenCalled())
 await waitFor(()=>expect(within(dialog).getByRole('button',{name:'変更内容を確認'})).toHaveProperty('disabled',false))
 fireEvent.click(within(dialog).getByRole('button',{name:'変更内容を確認'}))
 expect(await within(dialog).findByText('7曜日すべての営業時間を入れてください。')).toBeTruthy()
 expect(screen.getAllByText('7曜日すべての営業時間を入れてください。')).toHaveLength(1)
 expect(mocks.reviewHoursWorkspace).not.toHaveBeenCalled()

 fireEvent.click(within(dialog).getAllByRole('button',{name:'閉じる'}).at(-1)!)
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull())
 fireEvent.click(screen.getByRole('button',{name:'カレンダーで営業予定を見る'}))
 await screen.findByRole('heading',{name:'営業予定'})
 fireEvent.click(screen.getByRole('button',{name:'変更内容を確認'}))
 expect(await screen.findByText('7曜日すべての営業時間を入れてください。')).toBeTruthy()
 expect(mocks.reviewHoursWorkspace).not.toHaveBeenCalled()
})

it('文章で毎週→特定の日・特定の日→毎週と作り直しても1回目の読み取りを残さず、編集前の下書きだけ保つ',async()=>{
 rememberStaffIdentity({id:'owner',tenantId:'tenant',name:'担当者',role:'owner'} as StaffMember)
 stored.draft.days=[{date:'2026-11-14',closed:true,periods:[]}]
 const saturdayClosed={...weekly,SATURDAY:[]}
 mocks.proposeHours
  .mockResolvedValueOnce({weekdays:['SATURDAY'],change:{id:'first-week',kind:'regular_hours',summary:'土曜は定休日',target:{weekdays:['SATURDAY']},after:saturdayClosed}})
  .mockResolvedValueOnce({change:{id:'second-special',kind:'special_hours',summary:'11月18日は休業',target:{dates:['2026-11-18']},after:[{date:'2026-11-18',closed:true,periods:[]}]}})
  .mockResolvedValueOnce({weekdays:['SUNDAY'],change:{id:'third-week',kind:'regular_hours',summary:'日曜は定休日',target:{weekdays:['SUNDAY']},after:{...weekly,SUNDAY:[]}}})
 await open()
 fireEvent.click(screen.getByRole('button',{name:'文章で入力'}))
 let dialog=await screen.findByRole('dialog',{name:'文章で入力'})
 fireEvent.change(within(dialog).getByRole('textbox',{name:'文章で入力'}),{target:{value:'土曜は定休日'}})
 fireEvent.click(within(dialog).getByRole('button',{name:'変更案を作る'}))
 await waitFor(()=>expect(stored.draft.weekly?.SATURDAY).toEqual([]),AUTOSAVED)

 // 引き出しを開いたまま再読み込みしても、編集前の土台から作り直せる
 cleanup();await open()
 dialog=await screen.findByRole('dialog',{name:'文章で入力'})
 fireEvent.change(within(dialog).getByRole('textbox',{name:'文章で入力'}),{target:{value:'11月18日は休業'}})
 fireEvent.click(within(dialog).getByRole('button',{name:'変更案を作る'}))
 await waitFor(()=>expect(stored.draft.days.map(d=>d.date)).toEqual(['2026-11-14','2026-11-18']),AUTOSAVED)
 expect(stored.draft.weekly).toBeNull()
 expect(stored.draft.confirmedWeekdays).toBeUndefined()

 // 続けて特定の日→毎週へ作り直すと、さきほどの11月18日は消え、編集前の11月14日だけ残る
 expect(within(dialog).getByRole('button',{name:'変更案を作り直す'})).toBeTruthy()
 fireEvent.change(within(dialog).getByRole('textbox',{name:'文章で入力'}),{target:{value:'日曜は定休日'}})
 fireEvent.click(within(dialog).getByRole('button',{name:'変更案を作る'}))
 await waitFor(()=>expect(stored.draft.weekly?.SUNDAY).toEqual([]),AUTOSAVED)
 expect(stored.draft.days.map(d=>d.date)).toEqual(['2026-11-14'])
})

it.each([true,false])('毎週の休業=%sと特定日の休業を区別する',async regularClosed=>{
 mocks.profile.mockResolvedValue({...profile,profile:{...profile.profile,regularHours:{...weekly,WEDNESDAY:regularClosed?[]:[{open:'11:00',close:'22:00'}]},specialHours:[{date:profile.today.date,closed:true,periods:[]}]}})
 await open()
 expect(screen.getByText(regularClosed?'水曜日の定休日':'特定の日の休業')).toBeTruthy()
})
