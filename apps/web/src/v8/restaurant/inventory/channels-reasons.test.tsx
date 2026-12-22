// @vitest-environment happy-dom
import React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
const calls=vi.hoisted(()=>({fetch:vi.fn(),addresses:vi.fn()}))
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn(),replace:vi.fn()})}))
vi.mock('@/lib/api',async original=>({...await original<typeof import('@/lib/api')>(),fetchApi:calls.fetch}))
vi.mock('@/lib/restaurant-test-api',()=>({restaurantTestApi:{listIntakeAddresses:calls.addresses}}))
vi.mock('@/lib/staff-role',()=>({useStaffRole:()=> 'owner'}))
vi.mock('@/components/shared/use-permission-lock-reason',()=>({usePermissionLockReason:()=>undefined}))
vi.mock('@/components/shared/date-time-field',()=>({default:({onChange,invalid,...props}:Omit<React.InputHTMLAttributes<HTMLInputElement>,'onChange'>&{invalid?:boolean;onChange:(value:string)=>void})=><input {...props} aria-invalid={invalid||undefined} onChange={event=>onChange(event.target.value)}/>}))
import ChannelsBoard from './channels'
beforeEach(()=>{calls.fetch.mockReset();calls.addresses.mockResolvedValue({data:[]})})
afterEach(cleanup)
function show(reason:string|null='media_unknown'){
 calls.fetch.mockImplementation(async(url:string,options?:{method?:string})=>options?.method==='POST'?{success:true}:url.includes('inbound-emails')?{data:[{id:'mail',storeId:'s',receivedAt:'2026-12-21T01:00:00Z',status:'quarantined',reason,mediaCode:null,mediaName:null}],total:1}:{data:[]})
 return render(<ChannelsBoard accountId="a" storeId="s" date="2026-12-21" canEdit />)
}
it.each([
 ['media_unknown','予約サイトを判別できませんでした。予約サイトの転送設定を確認してください。'],
 ['unprocessed:visit_datetime_or_year_missing','来店の日時（年を含む）を読み取れませんでした。'],
 ['unprocessed:parse_failed','予約メールの内容を読み取れませんでした。'],
 ['future_private_value','読めなかった理由を確認できません。予約サイトの管理画面で予約内容を確認してください。'],
 [null,'読めなかった理由を確認できません。予約サイトの管理画面で予約内容を確認してください。'],
])('一覧と詳細で%sの理由を日本語で伝える',async(reason,label)=>{
 show(reason)
 expect(await screen.findByText(new RegExp(label))).toBeTruthy()
 if(reason)expect(screen.queryByText(new RegExp(reason))).toBeNull()
 fireEvent.click(screen.getByRole('button',{name:'詳しく見る'}))
 const dialog=screen.getByRole('dialog',{name:'読めなかったメール'})
 expect(within(dialog).getByText(label)).toBeTruthy()
 if(reason)expect(dialog.textContent).not.toContain(reason)
})
it('来店日時を必須と示し、空欄は送らず日時を入れると日本時間で取り込む',async()=>{
 show()
 fireEvent.click(await screen.findByRole('button',{name:'手で直して取り込む'}))
 const dialog=screen.getByRole('dialog',{name:'手で直して取り込む'})
 const label=dialog.querySelector('label[for="rs-import-at"]')!
 expect(label.parentElement!.textContent).toContain('必須')
 expect(label.parentElement!.textContent).not.toContain('任意')
 expect(dialog.querySelector('#rs-import-at')?.getAttribute('aria-required')).toBe('true')
 fireEvent.change(within(dialog).getByLabelText('お客さまのお名前'),{target:{value:'見本客'}})
 fireEvent.click(within(dialog).getByRole('button',{name:'台帳へ取り込む'}))
 expect(await within(dialog).findByText('来店の日時を入れてください。')).toBeTruthy()
 expect(calls.fetch.mock.calls.filter(([,options])=>options?.method==='POST')).toHaveLength(0)
 fireEvent.change(within(dialog).getByLabelText('来店の日時'),{target:{value:'2026-12-21T19:00'}})
 fireEvent.click(within(dialog).getByRole('button',{name:'台帳へ取り込む'}))
 await waitFor(()=>expect(calls.fetch.mock.calls.filter(([,options])=>options?.method==='POST')).toHaveLength(1))
 const [url,options]=calls.fetch.mock.calls.find(([,options])=>options?.method==='POST')!
 expect(url).toContain('/inbound-emails/mail/manual-import?account_id=a')
 expect(JSON.parse(options.body)).toMatchObject({customerName:'見本客',guestCount:2,startsAt:'2026-12-21T10:00:00.000Z'})
})
