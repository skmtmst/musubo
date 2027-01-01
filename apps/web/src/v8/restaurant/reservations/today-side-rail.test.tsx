// @vitest-environment happy-dom
import React from 'react'
import {afterEach,expect,it,vi} from 'vitest'
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react'
import TodayView from './today'
import {reservation,tables} from '../booking-kit/test-data'
const floor={id:'floor',storeId:'store-1',name:'1階',width:600,height:400,version:1,outline:[],fixtures:[],tables:tables.map((t,i)=>({id:t.id,x:i*90,y:0,width:80,height:64,rotation:0,shape:'rectangle'}))}
vi.mock('@/contexts/account-context',()=>({useAccount:()=>({selectedAccountId:'account-1'})}))
vi.mock('./use-ledger-floor',()=>({useLedgerFloor:()=>({floor,error:null,reload:vi.fn()})}))
vi.mock('@/components/shared/use-side-rail',()=>({useSideRail:()=>true}))
const booking=reservation('unassigned',{customer_name:'未配席のお客さま',table_id:null,starts_at:'2026-10-31T12:00:00Z',ends_at:'2026-10-31T14:00:00Z'})
const props={rows:[booking] as never,later:[],tables,day:new Date('2026-10-31T00:00:00+09:00'),isToday:false,busy:false,canWrite:false,source:'all',onSource:vi.fn(),onDay:vi.fn(),onAdd:vi.fn(),onOpen:vi.fn(),onDetail:vi.fn(),onReload:vi.fn(),storeId:'store-1',onView:vi.fn()}
afterEach(()=>{cleanup();window.localStorage.clear();vi.restoreAllMocks();vi.clearAllMocks()})
it('盤の横に並ぶ幅で畳むと、名前・開くボタン・確認が要る件数だけの細い帯になり、押すと元に戻る',()=>{
 window.localStorage.clear()
 render(<TodayView {...props} rows={[{...booking,status:'pending',allergy_note:'乳'}] as never}/>)
 const side=screen.getByRole('region',{name:'今日の確認'})
 expect(side.hasAttribute('data-today-rail')).toBe(false)
 fireEvent.click(within(side).getByRole('button',{name:'今日の確認を畳む'}))
 const rail=screen.getByRole('region',{name:'今日の確認'})
 expect(rail.hasAttribute('data-today-rail')).toBe(true)
 expect(within(rail).getByLabelText('確認が要るもの 2件')).toBeTruthy()
 expect(within(rail).queryByText('注意 2')).toBeNull()
 const open=within(rail).getByRole('button',{name:'今日の確認を開く'})
 expect(open.getAttribute('aria-expanded')).toBe('false')
 fireEvent.click(open)
 expect(within(screen.getByRole('region',{name:'今日の確認'})).getByRole('button',{name:'気をつけること'})).toBeTruthy()
})

it('スクロールが未完了でも移動ボタンに保存中を出さない',()=>{
 const scroll=vi.fn(()=>new Promise<void>(()=>{}))
 Object.defineProperty(HTMLElement.prototype,'scrollIntoView',{configurable:true,value:scroll})
 render(<TodayView {...props}/>)
 const button=screen.getByRole('button',{name:'今日の確認を見る'})
 fireEvent.click(button)
 expect(scroll).toHaveBeenCalledOnce()
 expect(button.textContent).toBe('今日の確認を見る')
 expect(button.getAttribute('aria-busy')).not.toBe('true')
})
