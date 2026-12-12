// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import RestaurantFloorViewer, { floorViewGeometry, initialFloorView } from './restaurant-floor-viewer'
import { readableFloorDetails } from './restaurant-floor-details'
import {floorBoxesOverlap} from '@line-crm/shared'
import type { RestaurantFloor } from '@line-crm/shared'
const floor: RestaurantFloor = { id: 'f', storeId: 's', name: '1階', width: 1600, height: 1200, version: 1, outline: [], fixtures: [], tables: [
 { id: 'a', x: 80, y: 80, width: 100, height: 80, rotation: 0, shape: 'rectangle', smokingPolicy: 'smoking', shoesAllowed: false },
 { id: 'b', x: 1200, y: 900, width: 100, height: 80, rotation: 0, shape: 'rectangle', smokingPolicy: 'non_smoking', shoesAllowed: true },
] }
const labels = [{ id: 'a', label: 'T1', capacity: 2, active: true }, { id: 'b', label: 'T2', capacity: 4, active: true }]
afterEach(() => { cleanup(); vi.restoreAllMocks() })
it('初期倍率は幅に合わせても12pxの文字・15pxの印を縮小しない', () => {
 expect(floorViewGeometry(floor, 600, 400, initialFloorView).scale).toBeGreaterThanOrEqual(1)
 const compact = { ...floor, width: 4000, tables: [floor.tables[0]] }
 const geometry = floorViewGeometry(compact, 600, 400, initialFloorView)
 expect(geometry.width).toBeLessThan(4000)
 expect(geometry.width * geometry.scale).toBeGreaterThanOrEqual(600)
})
it('全体表示は縦長も枠の縦横に収める', () => {
 const geometry = floorViewGeometry({...floor,width:500,height:1800}, 600, 400, { scale: null, fit: true, full: true })
 expect(geometry.width * geometry.scale).toBeLessThanOrEqual(600)
 expect(geometry.height * geometry.scale).toBeLessThanOrEqual(400)
})
it('拡大・縮小・全体表示は表示だけを変え、拡大後も押した卓を返す', () => {
 const select = vi.fn()
 render(<RestaurantFloorViewer floor={floor} labels={labels} onSelect={select}/>)
 const frame = screen.getByRole('region', { name: '座席表の表示範囲' })
 const scale = () => Number(frame.getAttribute('data-floor-scale'))
 const initial = scale()
 fireEvent.click(screen.getByRole('button', { name: '拡大' }))
 expect(scale()).toBeGreaterThan(initial)
 fireEvent.click(screen.getByRole('button', { name: 'T2・4人卓' }))
 expect(select).toHaveBeenLastCalledWith('b')
 fireEvent.click(screen.getByRole('button', { name: '縮小' }))
 expect(scale()).toBeCloseTo(initial)
 fireEvent.click(screen.getByRole('button', { name: '全体を表示' }))
 expect(scale()).toBeLessThan(initial)
 expect(floor.tables[1].x).toBe(1200)
})
it('新しいfloorオブジェクトで再描画されても選んだ倍率を保つ', () => {
 const props = { floor, labels, onSelect: vi.fn() }
 const view = render(<RestaurantFloorViewer {...props}/>)
 fireEvent.click(screen.getByRole('button', { name: '拡大' }))
 const before = screen.getByRole('region', { name: '座席表の表示範囲' }).getAttribute('data-floor-scale')
 view.rerender(<RestaurantFloorViewer {...props} floor={{...floor, tables:[...floor.tables]}}/>)
 expect(screen.getByRole('region', { name: '座席表の表示範囲' }).getAttribute('data-floor-scale')).toBe(before)
})
it('Ctrlホイールで地図だけを拡大し、通常ホイールは奪わない', () => {
 render(<RestaurantFloorViewer floor={floor} labels={labels} onSelect={vi.fn()}/>)
 const frame=screen.getByRole('region',{name:'座席表の表示範囲'})
 const before=Number(frame.getAttribute('data-floor-scale'))
 const event=new WheelEvent('wheel',{deltaY:-100,bubbles:true,cancelable:true})
 Object.defineProperty(event,'ctrlKey',{value:true})
 fireEvent(frame,event)
 expect(event.defaultPrevented).toBe(true)
 expect(Number(frame.getAttribute('data-floor-scale'))).toBeGreaterThan(before)
 const ordinary=new WheelEvent('wheel',{deltaY:100,bubbles:true,cancelable:true})
 fireEvent(frame,ordinary)
 expect(ordinary.defaultPrevented).toBe(false)
})
it('卓からドラッグした後のclickを抑え、次の通常クリックは受け付ける', () => {
 const select=vi.fn()
 render(<RestaurantFloorViewer floor={floor} labels={labels} onSelect={select}/>)
 const frame=screen.getByRole('region',{name:'座席表の表示範囲'})
 const table=screen.getByRole('button',{name:'T2・4人卓'})
 fireEvent.pointerDown(table,{button:0,pointerId:1,buttons:1,clientX:180,clientY:100})
 fireEvent.pointerMove(frame,{pointerId:1,buttons:1,clientX:100,clientY:50})
 fireEvent.pointerUp(frame,{pointerId:1})
 fireEvent.click(table)
 expect(select).not.toHaveBeenCalled()
 fireEvent.pointerDown(table,{button:0,pointerId:2,clientX:100,clientY:50})
 fireEvent.pointerUp(frame,{pointerId:2})
 fireEvent.click(table)
 expect(select).toHaveBeenCalledWith('b')
})
it('閲覧用で喫煙・土足の印を描き、未設定を禁煙と決めつけない', () => {
 const f={...floor,tables:[...floor.tables,{...floor.tables[0],id:'unknown',smokingPolicy:undefined,shoesAllowed:undefined}]}
 render(<RestaurantFloorViewer floor={f} labels={labels} onSelect={vi.fn()}/>)
 const smoking=screen.getByRole('button',{name:'T1・2人卓'})
 expect(smoking.querySelector('.lucide-cigarette')).not.toBeNull()
 expect(smoking.querySelector('[aria-label="土足不可"]')).not.toBeNull()
 expect(screen.getByRole('button',{name:'unknown'}).querySelector('.lucide-cigarette-off')).toBeNull()
})

it('小卓の注記を隣卓に重ねず、円卓と回転卓も外側に正対して置く',()=>{
 const compact={...floor,tables:[
  {...floor.tables[0],id:'a',x:80,y:80,width:36,height:36,shape:'circle' as const},
  {...floor.tables[0],id:'b',x:126,y:80,width:36,height:36,shape:'circle' as const},
  {...floor.tables[0],id:'c',x:250,y:250,width:60,height:60,shape:'circle' as const,rotation:90},
  {...floor.tables[0],id:'d',x:400,y:400,width:120,height:32},
 ]}
 const placements=readableFloorDetails(compact)
 const external=[...placements.values()].filter(p=>p.kind==='external')
 for(const p of external)for(const t of compact.tables)expect(floorBoxesOverlap({...p,rotation:0},t)).toBe(false)
 for(let i=0;i<external.length;i++)for(let j=i+1;j<external.length;j++)expect(floorBoxesOverlap({...external[i],rotation:0},{...external[j],rotation:0})).toBe(false)
 expect(placements.get('c')?.kind).toBe('external')
 expect(placements.get('d')?.kind).toBe('inline')
})
it('スクロールバーと枠外リリースをドラッグとして扱わず、余白で選択を解除する',()=>{
 const clear=vi.fn(),select=vi.fn()
 render(<RestaurantFloorViewer floor={floor} labels={labels} onSelect={select} onClearSelection={clear}/>)
 const frame=screen.getByRole('region',{name:'座席表の表示範囲'})
 Object.defineProperty(frame,'clientWidth',{value:100})
 Object.defineProperty(frame,'clientHeight',{value:100})
 vi.spyOn(frame,'getBoundingClientRect').mockReturnValue({left:0,top:0,width:115,height:115} as DOMRect)
 fireEvent.pointerDown(frame,{button:0,pointerId:1,buttons:1,clientX:110,clientY:20})
 fireEvent.pointerMove(frame,{pointerId:1,buttons:1,clientX:20,clientY:20})
 expect(frame.scrollLeft).toBe(0)
 fireEvent.pointerDown(frame,{button:0,pointerId:2,buttons:1,clientX:80,clientY:20})
 fireEvent.pointerMove(frame,{pointerId:2,buttons:0,clientX:20,clientY:20})
 fireEvent.pointerMove(frame,{pointerId:2,buttons:1,clientX:0,clientY:20})
 expect(frame.scrollLeft).toBe(0)
 fireEvent.click(frame)
 expect(clear).toHaveBeenCalledOnce()
})
it('同じ店舗の別の階では倍率を保ち、店舗が変わると初期倍率へ戻す',()=>{
 const props={floor,labels,onSelect:vi.fn()}
 const v=render(<RestaurantFloorViewer {...props}/>)
 const scale=()=>screen.getByRole('region',{name:'座席表の表示範囲'}).getAttribute('data-floor-scale')
 const initial=scale()
 fireEvent.click(screen.getByRole('button',{name:'拡大'}))
 const zoomed=scale()
 v.rerender(<RestaurantFloorViewer {...props} floor={{...floor,id:'f2'}}/>)
 expect(scale()).toBe(zoomed)
 v.rerender(<RestaurantFloorViewer {...props} floor={{...floor,id:'f3',storeId:'other'}}/>)
 expect(scale()).toBe(initial)
})
it('加熱式たばこのみを禁煙にせず、卓の説明に残す',()=>{
 render(<RestaurantFloorViewer floor={{...floor,tables:[{...floor.tables[0],smokingPolicy:'heated_tobacco'}]}} labels={labels} onSelect={vi.fn()}/>)
 const table=screen.getByRole('button',{name:'T1・2人卓'})
 expect(table.querySelector('.lucide-cigarette-off')).toBeNull()
 expect(table.querySelector('title')?.textContent).toContain('加熱式たばこのみ')
})
