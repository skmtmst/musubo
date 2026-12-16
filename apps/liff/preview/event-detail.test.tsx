// @vitest-environment happy-dom
import { act } from 'react'
import { screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_CUSTOMER_LOOK, PREVIEW_CONFIG, readPreviewConfig } from '@line-crm/shared'
import { createPreviewTransport } from './transport.js'
import { mountEventBooking } from '../../worker/src/client/event-booking/main.js'
const event={name:'保存した体験教室',description:'持ち物は筆記用具です',image_url:null,venue_name:'見本教室',venue_url:'https://example.invalid/private',requires_approval:1,waitlist_enabled:1,max_bookings_per_friend:2,
  slots:[{id:'actual-slot',starts_at:'2099-01-01T01:00:00Z',ends_at:'2099-01-01T02:00:00Z',capacity:10,remaining:0}]}
const input={type:PREVIEW_CONFIG,kind:'event',accountName:'見本の店',look:DEFAULT_CUSTOMER_LOOK,event}
afterEach(()=>{document.body.innerHTML='';vi.unstubAllGlobals()})
it('実際のLIFF入口が保存した題・説明・日時と満席の待機を表示する',async()=>{
  const config=readPreviewConfig(input)!
  expect(config.event?.slots[0].id).toBe('sample-slot-1')
  expect(JSON.stringify(config)).not.toContain('https://example.invalid/private')
  vi.stubGlobal('fetch',vi.fn(createPreviewTransport(config)))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  document.body.innerHTML='<div id="app"></div>'
  await act(async()=>mountEventBooking(document.getElementById('app')!,{liffId:'sample',lineUserId:'sample',idToken:'sample'},{kind:'detail',eventId:'sample-event'}))
  await screen.findByText('保存した体験教室')
  expect(screen.getByText('持ち物は筆記用具です')).toBeTruthy()
  expect(screen.getByText('日時を選択')).toBeTruthy()
  expect(screen.getByText(/キャンセル待ち/)).toBeTruthy()
  expect(document.querySelectorAll('table')).toHaveLength(0)
  await waitFor(()=>expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0))
  expect(vi.mocked(fetch).mock.calls.every(([,init])=>!init?.method||init.method==='GET')).toBe(true)
})
it.each([
  {...event,slots:[{...event.slots[0],starts_at:'invalid'}]},
  {...event,slots:[{...event.slots[0],capacity:-1}]},
  {...event,slots:[{...event.slots[0],remaining:-1}]},
])('不正な見本データを実画面へ流さない %#',bad=>{
  expect(readPreviewConfig({...input,event:bad})).toBeNull()
})

it.each([-1,'24',{},1.5])('不正なキャンセル期限を拒否する %#',value=>{
 expect(readPreviewConfig({...input,event:{...event,cancel_deadline_hours_before:value}})).toBeNull()
})
it('保存できる題と説明の上限を受け入れ、上限超過を拒否する',()=>{
 expect(readPreviewConfig({...input,event:{...event,name:'あ'.repeat(255),description:'あ'.repeat(20000),venue_name:'あ'.repeat(255)}})).not.toBeNull()
 for(const bad of [{name:'あ'.repeat(256)},{description:'あ'.repeat(20001)},{venue_name:'あ'.repeat(256)}])expect(readPreviewConfig({...input,event:{...event,...bad}})).toBeNull()
})

it('認証も外部URLも含めず、画像データだけを見本へ渡す',()=>{
 const image='data:image/png;base64,AQID'
 expect(readPreviewConfig({...input,event:{...event,image_url:image}})?.event?.image_url).toBe(image)
 expect(readPreviewConfig({...input,event:{...event,image_url:'https://example.invalid/tracker.png'}})?.event?.image_url).toBeNull()
 expect(readPreviewConfig({...input,event:{...event,image_url:'data:image/svg+xml;base64,AQID'}})?.event?.image_url).toBeNull()
})
