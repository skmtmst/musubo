// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import RestaurantFloorViewer, { floorViewGeometry, initialFloorView } from './restaurant-floor-viewer'
import RestaurantFloorMap from './restaurant-floor-map'
import styles from './restaurant-floor-map.module.css'
import { DEFAULT_FLOOR_FRAME, floorFocusView, wholeFloorFocus } from './restaurant-floor-viewport'
import { floorLiveFace, floorTableFace, floorTextScale } from './restaurant-floor-details'
import type { RestaurantFloor } from '@line-crm/shared'
const floor: RestaurantFloor = { id: 'f', storeId: 's', name: '1階', width: 1600, height: 1200, version: 1, outline: [], fixtures: [], tables: [
 { id: 'a', x: 80, y: 80, width: 100, height: 80, rotation: 0, shape: 'rectangle', smokingPolicy: 'smoking', shoesAllowed: false },
 { id: 'b', x: 1200, y: 900, width: 100, height: 80, rotation: 0, shape: 'rectangle', smokingPolicy: 'non_smoking', shoesAllowed: true },
] }
const labels = [{ id: 'a', label: 'T1', capacity: 2, active: true }, { id: 'b', label: 'T2', capacity: 4, active: true }]
afterEach(() => { cleanup(); vi.restoreAllMocks() })
it('開いた時は、広い部屋の隅に集まった卓だけを枠いっぱいに収め、部屋の空きで小さくしない', () => {
 const corner = { ...floor, width: 4000, height: 3000, tables: [floor.tables[0], { ...floor.tables[1], x: 400, y: 300 }] }
 const g = floorViewGeometry(corner, 850, 540, initialFloorView)
 for (const t of corner.tables) {
  expect(t.x).toBeGreaterThan(g.x); expect(t.x + t.width).toBeLessThan(g.x + g.width)
  expect(t.y).toBeGreaterThan(g.y); expect(t.y + t.height).toBeLessThan(g.y + g.height)
 }
 expect(g.scale).toBeGreaterThan(1)
 expect(g.width * g.scale).toBeCloseTo(850)
 expect(g.height * g.scale).toBeCloseTo(540)
})
it('卓が1つだけでも座席・卓管理の最初の表示より大きく広げない', () => {
 const one = { ...floor, tables: [floor.tables[0]] }
 expect(floorViewGeometry(one, 2000, 2000, initialFloorView).scale).toBeCloseTo(604 / floorFocusView(wholeFloorFocus(one), 100, DEFAULT_FLOOR_FRAME).width)
})
it('枠より図が小さい時は、卓と入口の集まりを枠の真ん中に置く', () => {
 const one = { ...floor, fixtures: [{ id: 'door', kind: 'entrance' as const, x: 80, y: 200, width: 100, height: 40 }], tables: [floor.tables[0]] }
 const g = floorViewGeometry(one, 2000, 1500, initialFloorView)
 expect(g.x + g.width / 2).toBeCloseTo(130)
 expect(g.y + g.height / 2).toBeCloseTo(160)
})
it('壁際の卓に部屋の外周の線を重ねず、卓の位置・向き・形・椅子は座席・卓管理と同じに描く', () => {
 const wall = { ...floor, tables: [{ ...floor.tables[0], x: 0, y: 0, maxCapacity: 4 }, { ...floor.tables[1], x: 300, y: 120, rotation: 45, maxCapacity: 2 }] }
 const shapes = () => [...document.querySelectorAll('svg[role="group"] > g[role="button"]')].filter(g => g.querySelector('title')?.textContent?.includes('人卓')).map(g => [g.getAttribute('transform'), ...[...g.querySelectorAll('rect.' + styles.chair + ', :scope > rect')].map(r => ['x', 'y', 'width', 'height', 'rx', 'transform'].map(a => r.getAttribute(a)).join())])
 const view = render(<RestaurantFloorViewer floor={wall} labels={labels} onSelect={vi.fn()}/>)
 const seen = shapes()
 expect(seen).toHaveLength(2)
 expect(document.querySelector('.' + styles.outline)).toBeNull()
 view.unmount()
 render(<RestaurantFloorMap penTableStyle viewport="0 0 600 600" floor={wall} labels={labels} onSelect={vi.fn()}/>)
 expect(seen).toEqual(shapes())
})
it('縮めた図でも卓の文字は画面で12px、等倍より大きい図では一緒に大きくなる', () => {
 for (const scale of [0.25, 0.6, 1]) expect(floorTextScale(scale) * scale * 12).toBeCloseTo(12)
 expect(floorTextScale(2) * 2 * 12).toBe(24)
})
it('停止中は省略せず、狭い卓では人数と別の行、もっと狭い卓では印にする', () => {
 const at = (width: number, height: number, shape: 'rectangle' | 'circle' = 'rectangle') => floorTableFace({ ...floor.tables[0], width, height, shape }, 1, 'T1', '4人卓', true)
 expect(at(140, 80).rows.map(r => r.text)).toEqual(['T1', '4人卓・停止中'])
 expect(at(60, 60).rows.map(r => r.text)).toEqual(['T1', '4人卓', '停止中'])
 expect(at(60, 40).rows.map(r => r.text)).toEqual(['T1', '停止中'])
 expect(at(40, 40, 'circle')).toMatchObject({ rows: [{ text: 'T1' }], stoppedIcon: true })
})
it('予約のある卓は名前を必ず残し、時刻、お客さまの順に入るところまで出す', () => {
 const at = (width: number, height: number, scale = 1) => floorLiveFace({ ...floor.tables[0], width, height }, scale, 'T1', '18:00', '見本').rows.map(r => r.kind)
 expect(at(80, 80)).toEqual(['name', 'time', 'customer'])
 expect(at(60, 40)).toEqual(['name', 'time'])
 expect(at(40, 40)).toEqual(['name'])
 expect(at(80, 80, 0.5)).toEqual(['name'])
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
 fireEvent.click(screen.getByRole('button', { name: '拡大' }))
 fireEvent.click(screen.getByRole('button', { name: '全体表示' }))
 expect(scale()).toBe(initial)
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
 const f={...floor,tables:[floor.tables[0],{...floor.tables[0],id:'unknown',x:240,smokingPolicy:undefined,shoesAllowed:undefined}]}
 render(<RestaurantFloorViewer floor={f} labels={labels} onSelect={vi.fn()}/>)
 const smoking=screen.getByRole('button',{name:'T1・2人卓'})
 expect(smoking.querySelector('.lucide-cigarette')).not.toBeNull()
 expect(smoking.querySelector('[aria-label="土足不可"]')).not.toBeNull()
 expect(screen.getByRole('button',{name:'unknown'}).querySelector('.lucide-cigarette-off')).toBeNull()
})

it('円卓と回した卓の文字の箱は、卓の形からはみ出さない',()=>{
 for(const table of [
  {...floor.tables[0],width:60,height:60,shape:'circle' as const},{...floor.tables[0],width:96,height:96,shape:'circle' as const},
  {...floor.tables[0],width:120,height:60,rotation:30},{...floor.tables[0],width:80,height:80,rotation:45},{...floor.tables[0],width:120,height:60,rotation:90},
 ]){
  const face=floorTableFace(table,1,'T1','4人卓',false),w=face.width/2,h=face.rows.length*face.rowHeight/2
  if(table.shape==='circle'){expect(Math.hypot(w,h)).toBeLessThanOrEqual(table.width/2);continue}
  const a=table.rotation*Math.PI/180
  expect(Math.abs(Math.cos(a))*w+Math.abs(Math.sin(a))*h).toBeLessThanOrEqual(table.width/2)
  expect(Math.abs(Math.sin(a))*w+Math.abs(Math.cos(a))*h).toBeLessThanOrEqual(table.height/2)
 }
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
