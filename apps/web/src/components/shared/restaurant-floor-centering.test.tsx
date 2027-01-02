// @vitest-environment happy-dom
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react'
import type {RestaurantFloor} from '@line-crm/shared'
import RestaurantFloorEditor from './restaurant-floor-editor'
import RestaurantFloorViewer from './restaurant-floor-viewer'
import {floorContentBounds} from './restaurant-floor-map'
const api=vi.hoisted(()=>({floors:vi.fn(),saveFloor:vi.fn()}))
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn()})}))
vi.mock('@/lib/api/helpers/reservation-board',()=>({reservationBoardApi:api}))
// 広い部屋の左上に卓が集まった座席表。部屋の真ん中へ寄せると、図は左上へずれて見える。
const floor:RestaurantFloor={id:'f',storeId:'s',name:'1階',width:1600,height:1400,version:7,outline:[],fixtures:[],tables:[
 {id:'a',x:30,y:80,width:80,height:80,rotation:0,shape:'rectangle'},{id:'b',x:300,y:240,width:80,height:80,rotation:0,shape:'rectangle'},
]}
const labels=[{id:'a',label:'T1',active:true,capacity:2},{id:'b',label:'T2',active:true,capacity:2}]
const middle={x:(floorContentBounds(floor).left+floorContentBounds(floor).right)/2,y:(floorContentBounds(floor).top+floorContentBounds(floor).bottom+50)/2}
const observers:Array<()=>void>=[]
beforeEach(()=>{
 api.floors.mockResolvedValue({data:[floor]})
 vi.stubGlobal('ResizeObserver',class{constructor(run:()=>void){observers.push(run)}observe(){}disconnect(){}unobserve(){}})
})
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.clearAllMocks();observers.length=0})

async function editor(width=604,height=604){
 render(<RestaurantFloorEditor accountId="a" storeId="s" resources={labels} canEdit onSelect={vi.fn()}/>)
 const map=await screen.findByRole('group',{name:'1階の座席表'})
 const frame=map.closest('[class*="mapFrame"]') as HTMLElement
 const size={width,height}
 Object.defineProperty(frame,'clientWidth',{configurable:true,get:()=>size.width})
 Object.defineProperty(frame,'clientHeight',{configurable:true,get:()=>size.height})
 vi.spyOn(frame,'getBoundingClientRect').mockImplementation(()=>({left:0,top:0,right:size.width,bottom:size.height,x:0,y:0,...size,toJSON:()=>({})}) as DOMRect)
 const resize=(w:number,h:number)=>{size.width=w;size.height=h;act(()=>{for(const run of observers)run()})}
 const box=()=>{const [x,y,w,h]=map.getAttribute('viewBox')!.split(' ').map(Number);return {x,y,w,h,cx:x+w/2,cy:y+h/2}}
 return {map,frame,box,resize}
}
const centred=(box:{cx:number;cy:number})=>{expect(box.cx).toBeCloseTo(middle.x,3);expect(box.cy).toBeCloseTo(middle.y,3)}

it('全体表示のあと、スクロール・縮小・元の大きさへ戻しても、枠より小さい図は真ん中のまま',async()=>{
 const {frame,box}=await editor()
 fireEvent.click(screen.getByRole('button',{name:'全体表示'}));centred(box())
 fireEvent.wheel(frame,{deltaX:80,deltaY:120});centred(box())
 fireEvent.click(screen.getByRole('button',{name:'縮小'}));centred(box())
 fireEvent.wheel(frame,{deltaX:-80,deltaY:-120});centred(box())
 fireEvent.click(screen.getByRole('button',{name:'拡大'}));centred(box())
})
it('拡大して端を見たあとに縮小すると、図は真ん中へ戻る',async()=>{
 const {frame,box}=await editor()
 for(let i=0;i<10;i++)fireEvent.click(screen.getByRole('button',{name:'拡大'}))
 fireEvent.wheel(frame,{deltaX:4000,deltaY:4000})
 expect(box().cx).toBeGreaterThan(middle.x)
 for(let i=0;i<10;i++)fireEvent.click(screen.getByRole('button',{name:'縮小'}))
 centred(box())
})
it('大きく見ている間の拡大は、今見ている所を中心にする',async()=>{
 const {frame,box}=await editor()
 for(let i=0;i<8;i++)fireEvent.click(screen.getByRole('button',{name:'拡大'}))
 fireEvent.wheel(frame,{deltaX:30,deltaY:20})
 const before=box()
 expect(before.cx).not.toBeCloseTo(middle.x,1)
 fireEvent.click(screen.getByRole('button',{name:'拡大'}))
 expect(box().w).toBeLessThan(before.w)
 expect(box().cx).toBeCloseTo(before.cx,3);expect(box().cy).toBeCloseTo(before.cy,3)
})
it('枠の幅が変わっても図は真ん中のまま、縦横の縮尺をゆがめない',async()=>{
 const {box,resize}=await editor()
 resize(900,604)
 centred(box());expect(box().w/box().h).toBeCloseTo(900/604,3)
 resize(520,604)
 centred(box());expect(box().w/box().h).toBeCloseTo(520/604,3)
})
it('座席図が動かない時はページの送りを止めず、座席図が動く時とCtrlの拡大だけを受け取る',async()=>{
 const {frame,map}=await editor()
 const wheel=(init:WheelEventInit,ctrl=false)=>{const e=new WheelEvent('wheel',{bubbles:true,cancelable:true,...init});if(ctrl)Object.defineProperty(e,'ctrlKey',{value:true});fireEvent(frame,e);return e.defaultPrevented}
 expect(wheel({deltaY:100})).toBe(false)
 const before=map.getAttribute('viewBox')
 expect(wheel({deltaY:-100},true)).toBe(true)
 expect(map.getAttribute('viewBox')).not.toBe(before)
 for(let i=0;i<10;i++)fireEvent.click(screen.getByRole('button',{name:'拡大'}))
 expect(wheel({deltaY:20})).toBe(true)
})

function viewer(){
 const size={width:600,height:400}
 const view=render(<RestaurantFloorViewer floor={floor} labels={labels} onSelect={vi.fn()}/>)
 const frame=screen.getByRole('region',{name:'座席表の表示範囲'})
 Object.defineProperty(frame,'clientWidth',{configurable:true,get:()=>size.width})
 Object.defineProperty(frame,'clientHeight',{configurable:true,get:()=>size.height})
 const svg=()=>frame.querySelector('svg')!
 const box=()=>{const [x,y,w,h]=svg().getAttribute('viewBox')!.split(' ').map(Number);return {x,y,w,h}}
 const scale=()=>Number(frame.getAttribute('data-floor-scale'))
 const seen=()=>({x:box().x+(frame.scrollLeft+size.width/2)/scale(),y:box().y+(frame.scrollTop+size.height/2)/scale()})
 const resize=(w:number,h:number)=>{size.width=w;size.height=h;act(()=>{for(const run of observers)run()})}
 return {view,frame,box,scale,seen,resize}
}
it('見るだけの座席表も、拡大中に枠の幅が変わったら今見ている所を中心に残す',()=>{
 const {frame,seen,resize,view}=viewer()
 for(let i=0;i<8;i++)fireEvent.click(screen.getByRole('button',{name:'拡大'}))
 frame.scrollLeft+=90;frame.scrollTop+=40
 const before=seen()
 resize(900,400)
 view.rerender(<RestaurantFloorViewer floor={floor} labels={labels} onSelect={vi.fn()}/>)
 expect(seen().x).toBeCloseTo(before.x,1);expect(seen().y).toBeCloseTo(before.y,1)
})
it('見るだけの座席表は、拡大したまま別の階へ移っても左上ではなく図の真ん中を見せる',()=>{
 const {view,box,seen}=viewer()
 for(let i=0;i<8;i++)fireEvent.click(screen.getByRole('button',{name:'拡大'}))
 view.rerender(<RestaurantFloorViewer floor={{...floor,id:'f2'}} labels={labels} onSelect={vi.fn()}/>)
 expect(seen().x).toBeCloseTo(box().x+box().w/2,1);expect(seen().y).toBeCloseTo(box().y+box().h/2,1)
})
