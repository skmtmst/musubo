// @vitest-environment happy-dom
import React, { useState } from 'react'
import { HoursEditPanel } from './hours-edit-panel'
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

it('特別日だけの案は現在の場所で1つ案内し、押した時だけ曜日の入力へ移る',async()=>{
 mocks.profile.mockResolvedValue({...profile,profile:{...profile.profile,regularHoursKnown:false,regularHours:Object.fromEntries(HOURS_WEEKDAYS.map(d=>[d,[]]))}})
 stored.draft.days=[{date:'2099-01-02',closed:true,periods:[]}];version=1
 await open();fireEvent.click(screen.getByRole('button',{name:'変更内容を確認'}))
 await screen.findByText('7曜日すべての営業時間を入れてください。')
 expect(screen.queryByRole('dialog')).toBeNull()
 expect(screen.getAllByText('7曜日すべての営業時間を入れてください。')).toHaveLength(1)
 fireEvent.click(screen.getByRole('button',{name:'曜日の営業時間を入力する'}))
 expect(await screen.findByRole('dialog',{name:'毎週の営業時間を編集'})).toBeTruthy()
 expect(mocks.reviewHoursWorkspace).not.toHaveBeenCalled()
})
it('単一曜日とカレンダーはエラーで切り替わらず、案内からだけ曜日入力へ移る',async()=>{
 mocks.profile.mockResolvedValue({...profile,profile:{...profile.profile,regularHoursKnown:false,regularHours:Object.fromEntries(HOURS_WEEKDAYS.map(d=>[d,[]]))}})
 await open();fireEvent.click(screen.getByRole('button',{name:'月曜日を編集'}))
 const dialog=await screen.findByRole('dialog',{name:'毎週の営業時間を編集'})
 fireEvent.click(within(dialog).getByRole('radio',{name:'営業する'}))
 await waitFor(()=>expect(mocks.saveHoursWorkspace).toHaveBeenCalled())
 await waitFor(()=>expect(within(dialog).getByRole('button',{name:'変更内容を確認'})).toHaveProperty('disabled',false))
 fireEvent.click(within(dialog).getByRole('button',{name:'変更内容を確認'}))
 await within(dialog).findByText('7曜日すべての営業時間を入れてください。')
 expect(screen.getByRole('dialog',{name:'毎週の営業時間を編集'})).toBe(dialog)
 expect(screen.getAllByText('7曜日すべての営業時間を入れてください。')).toHaveLength(1)
 fireEvent.click(within(dialog).getAllByRole('button',{name:'閉じる'}).at(-1)!)
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull())
 fireEvent.click(screen.getByRole('button',{name:'カレンダーで営業予定を見る'}))
 fireEvent.click(screen.getByRole('button',{name:'変更内容を確認'}))
 await screen.findByText('7曜日すべての営業時間を入れてください。')
 expect(screen.queryByRole('dialog')).toBeNull()
 expect(screen.getAllByText('7曜日すべての営業時間を入れてください。')).toHaveLength(1)
 fireEvent.click(screen.getByRole('button',{name:'曜日の営業時間を入力する'}))
 expect(await screen.findByRole('dialog',{name:'毎週の営業時間を編集'})).toBeTruthy()
})
it('まとめて編集で月〜土の営業を入れた後も日曜の定休日を続けて保存できる',async()=>{
 mocks.profile.mockResolvedValue({...profile,profile:{...profile.profile,regularHoursKnown:false,regularHours:Object.fromEntries(HOURS_WEEKDAYS.map(d=>[d,[]]))}})
 await open();fireEvent.click(screen.getByRole('button',{name:'まとめて編集'}))
 const dialog=await screen.findByRole('dialog',{name:'毎週の営業時間を編集'})
 fireEvent.click(within(dialog).getByRole('button',{name:'日曜日',exact:true}))
 fireEvent.click(within(dialog).getByRole('radio',{name:'営業する'}))
 await waitFor(()=>expect(stored.draft.confirmedWeekdays).toHaveLength(6))
 for(const day of ['月','火','水','木','金','土','日'])fireEvent.click(within(dialog).getByRole('button',{name:`${day}曜日`,exact:true}))
 fireEvent.click(within(dialog).getByRole('radio',{name:'定休日にする'}))
 await waitFor(()=>expect(stored.draft.confirmedWeekdays).toHaveLength(7))
 for(const day of HOURS_WEEKDAYS.filter(d=>d!=='SUNDAY'))expect(stored.draft.weekly?.[day]).toEqual([{open:'11:00',close:'22:00'}])
 expect(stored.draft.weekly?.SUNDAY).toEqual([])
})
it.each([false,true])('文章の初回と未手直しの読み直しには確認を出さず、結果を手直しした後だけ確かめる（保存済み下書き=%s）',async(savedDraft)=>{
 const first={date:'2099-01-02',closed:true,periods:[]}
 mocks.proposeHours.mockResolvedValue({change:{id:'first',kind:'special_hours',target:{dates:[first.date]},after:[first],summary:'特定日'}})
 function Harness(){
  const [workspace,setWorkspace]=useState(()=>{const w=emptyHoursWorkspace();if(savedDraft)w.draft.days=[{date:'2099-02-01',closed:true,periods:[]}];return w})
  return <><HoursEditPanel panel={{kind:'text'}} data={profile} workspace={workspace} holidays={[]} serviceTypes={[]} onDraft={setWorkspace} onReview={()=>{}} onClose={()=>{}} onEditDates={()=>{}} saving={false} saved disabled={false}/><button onClick={()=>setWorkspace(w=>({...w,draft:{...w.draft,days:w.draft.days.map(d=>d.date===first.date?{...d,closed:false,periods:[{open:'12:00',close:'18:00'}]}:d)}}))}>読み取った結果を手で変更</button></>
 }
 render(<Harness/>);const input=screen.getByRole('textbox',{name:'文章で入力'})
 fireEvent.change(input,{target:{value:'最初の文章'}});fireEvent.click(screen.getByRole('button',{name:'変更案を作る'}))
 await screen.findByRole('heading',{name:'読み取った変更案'});expect(mocks.proposeHours).toHaveBeenCalledTimes(1)
 fireEvent.change(input,{target:{value:'二度目の文章'}});fireEvent.click(screen.getByRole('button',{name:'変更案を作る'}))
 await waitFor(()=>expect(mocks.proposeHours).toHaveBeenCalledTimes(2));await screen.findByRole('heading',{name:'読み取った変更案'})
 expect(screen.queryByRole('dialog',{name:'文章を読み直しますか？'})).toBeNull()
 fireEvent.click(screen.getByRole('button',{name:'読み取った結果を手で変更'}))
 fireEvent.change(input,{target:{value:'三度目の文章'}});fireEvent.click(screen.getByRole('button',{name:'変更案を作る'}))
 expect(await screen.findByRole('dialog',{name:'文章を読み直しますか？'})).toBeTruthy()
 expect(mocks.proposeHours).toHaveBeenCalledTimes(2)
 fireEvent.click(screen.getByRole('button',{name:'読み直す',exact:true}))
 await waitFor(()=>expect(mocks.proposeHours).toHaveBeenCalledTimes(3))
})
