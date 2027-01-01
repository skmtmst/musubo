// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from 'vitest'
import {cleanup,fireEvent,render,screen} from '@testing-library/react'
import {floorBoxesOverlap} from '@line-crm/shared'
import RestaurantFloorEditor from './restaurant-floor-editor'
import RestaurantFloorMap,{fixtureLabelPosition,floorTableAccessibleLabel,floorTableTextLayout,floorTableViewBox,placeFixtureLabels} from './restaurant-floor-map'
const api=vi.hoisted(()=>({floors:vi.fn(),saveFloor:vi.fn(),createFloor:vi.fn()}))
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn()})}))
vi.mock('@/lib/api/helpers/reservation-board',()=>({reservationBoardApi:api}))
const floor={id:'f',storeId:'s',name:'1階',width:500,height:300,version:7,outline:[],fixtures:[],tables:[{id:'t',x:50,y:50,width:80,height:60,rotation:0,shape:'rectangle' as const}]}
const props={accountId:'a',storeId:'s',resources:[{id:'t',label:'T1',active:true,capacity:2}],onSelect:vi.fn(),canEdit:true}
afterEach(()=>{cleanup();vi.resetAllMocks()})
it('＋／−は表示倍率だけを変え、配置は保存しない',async()=>{
 api.floors.mockResolvedValue({data:[floor]});render(<RestaurantFloorEditor {...props}/>)
 const map=await screen.findByRole('group',{name:'1階の座席表'})
 const initial=map.getAttribute('viewBox')??''
 const [, ,initialWidth,initialHeight]=initial.split(' ').map(Number)
 expect(initialWidth).toBe(initialHeight)
 fireEvent.click(screen.getByRole('button',{name:'拡大'}))
 const [, ,zoomedWidth,zoomedHeight]=(map.getAttribute('viewBox')??'').split(' ').map(Number)
 expect(zoomedWidth).toBe(zoomedHeight)
 expect(zoomedWidth).toBeLessThan(initialWidth)
 fireEvent.click(screen.getByRole('button',{name:'縮小'}))
 expect(map.getAttribute('viewBox')).toBe(initial)
 expect(api.saveFloor).not.toHaveBeenCalled()
})
it('全体表示は拡大後の表示範囲を元に戻し、配置は保存しない',async()=>{
 api.floors.mockResolvedValue({data:[floor]});render(<RestaurantFloorEditor {...props}/>)
 const map=await screen.findByRole('group',{name:'1階の座席表'})
 const initial=map.getAttribute('viewBox')
 fireEvent.click(screen.getByRole('button',{name:'拡大'}))
 expect(map.getAttribute('viewBox')).not.toBe(initial)
 fireEvent.click(screen.getByRole('button',{name:'全体表示'}))
 expect(map.getAttribute('viewBox')).toBe(initial)
 expect(api.saveFloor).not.toHaveBeenCalled()
 for(const name of ['卓に合わせて表示','全体を表示','外形を線で描く','つまんで置く'])expect(screen.queryByRole('button',{name})).toBeNull()
})
it('拡大後のトラックパッド操作で座席図を横へ動かせる',async()=>{
 api.floors.mockResolvedValue({data:[floor]});render(<RestaurantFloorEditor {...props}/>)
 const map=await screen.findByRole('group',{name:'1階の座席表'})
 const frame=map.closest('[class*="mapFrame"]') as HTMLElement
 vi.spyOn(frame,'getBoundingClientRect').mockReturnValue({width:604,height:604,left:0,right:604,top:0,bottom:604,x:0,y:0,toJSON:()=>({})})
 // 枠に収まる図は真ん中から動かさない。枠より大きく見せてから送る。
 for(let i=0;i<15;i++)fireEvent.click(screen.getByRole('button',{name:'拡大'}))
 const before=Number(map.getAttribute('viewBox')?.split(' ')[0])
 fireEvent.wheel(frame,{deltaX:50,deltaY:0})
 expect(Number(map.getAttribute('viewBox')?.split(' ')[0])).toBeGreaterThan(before)
 expect(api.saveFloor).not.toHaveBeenCalled()
})
it('回転した卓の表示範囲の計算は維持する',()=>{
 const [x,y,w,h]=floorTableViewBox({...floor,tables:[{...floor.tables[0],rotation:90}]}).split(' ').map(Number)
 expect(x).toBeLessThanOrEqual(60);expect(y).toBeLessThanOrEqual(40)
 expect(x+w).toBeGreaterThanOrEqual(120);expect(y+h).toBeGreaterThanOrEqual(120)
})
it('広いフロアの縮小表示ではマークと椅子を隠し、編集図のaria-label・titleに人数を残す',()=>{
 const wide={...floor,width:4000,height:4000,tables:[{...floor.tables[0],smokingPolicy:'non_smoking' as const,shoesAllowed:false,maxCapacity:2}]}
 const view=render(<RestaurantFloorMap floor={wide} labels={props.resources} onSelect={props.onSelect} viewport="0 0 4000 4000" penTableStyle/>)
 const table=screen.getByRole('button',{name:'T1・2人卓'})
 expect(table.querySelector('.lucide-cigarette-off')).toBeNull()
 expect(table.querySelector('rect[class*="chair"]')).toBeNull()
 expect(table.querySelector('title')?.textContent).toBe('T1・2人卓')
 view.rerender(<RestaurantFloorMap floor={wide} labels={props.resources} onSelect={props.onSelect} viewport="0 0 500 500" penTableStyle/>)
 expect(screen.getByRole('button',{name:'T1・2人卓'}).querySelector('.lucide-cigarette-off')).toBeTruthy()
})
it('丸卓の座席図も椅子を円周に沿って配置する',()=>{
 const round={...floor,tables:[{...floor.tables[0],shape:'circle' as const,width:80,height:80,maxCapacity:4,chairArrangement:'all' as const}]}
 render(<RestaurantFloorMap floor={round} labels={props.resources} onSelect={props.onSelect} viewport="0 0 500 500" penTableStyle/>)
 const chairs=screen.getByRole('button',{name:'T1・2人卓'}).querySelectorAll('rect[class*="chair"]')
 expect(chairs).toHaveLength(4)
 expect([...chairs].map(chair=>chair.getAttribute('transform'))).toEqual(expect.arrayContaining([expect.stringContaining('rotate(0 '),expect.stringContaining('rotate(90 '),expect.stringContaining('rotate(180 '),expect.stringContaining('rotate(270 ')]))
})
it('四角卓の座席図は指定した側へ椅子を並べ、方向未保存の4人卓は上下の従来配置を保つ',()=>{
 const rightOnly={...floor,tables:[{...floor.tables[0],shape:'rectangle' as const,width:80,height:80,maxCapacity:3,chairArrangement:'one' as const,chairSide:'right' as const}]}
 const view=render(<RestaurantFloorMap floor={rightOnly} labels={props.resources} onSelect={props.onSelect} viewport="0 0 500 500" penTableStyle/>)
 const rightChairs=[...screen.getByRole('button',{name:'T1・2人卓'}).querySelectorAll('rect[class*="chair"]')]
 expect(rightChairs).toHaveLength(3)
 expect(rightChairs.every(chair=>Number(chair.getAttribute('x'))>80)).toBe(true)
 const rightSpans=rightChairs.map(chair=>({top:Number(chair.getAttribute('y')),bottom:Number(chair.getAttribute('y'))+Number(chair.getAttribute('height'))})).sort((a,b)=>a.top-b.top)
 expect(rightSpans[1].top).toBeGreaterThan(rightSpans[0].bottom)
 expect(rightSpans[2].top).toBeGreaterThan(rightSpans[1].bottom)

 const legacy={...floor,tables:[{...floor.tables[0],shape:'rectangle' as const,width:80,height:80,maxCapacity:4,chairArrangement:'both' as const}]}
 view.rerender(<RestaurantFloorMap floor={legacy} labels={props.resources} onSelect={props.onSelect} viewport="0 0 500 500" penTableStyle/>)
 const legacyChairs=[...screen.getByRole('button',{name:'T1・2人卓'}).querySelectorAll('rect[class*="chair"]')]
 expect(legacyChairs).toHaveLength(4)
 expect(legacyChairs.filter(chair=>Number(chair.getAttribute('y'))<0)).toHaveLength(2)
 expect(legacyChairs.filter(chair=>Number(chair.getAttribute('y'))>80)).toHaveLength(2)
})
it('初期表示は卓と設備の全体を含み、保存した配置を変えない',async()=>{
 const wide={...floor,width:660,height:420,fixtures:[{id:'toilet',kind:'toilet' as const,x:16,y:16,width:80,height:60},{id:'kitchen',kind:'kitchen' as const,x:470,y:16,width:170,height:90}],tables:[{...floor.tables[0],x:130,y:110},{...floor.tables[0],id:'t2',x:500,y:190}]}
 const original=JSON.stringify(wide)
 api.floors.mockResolvedValue({data:[wide]})
 render(<RestaurantFloorEditor {...props} resources={[...props.resources,{id:'t2',label:'T2',active:true,capacity:2}]}/> )
 const map=await screen.findByRole('group',{name:'1階の座席表'})
 const [x,y,width,height]=(map.getAttribute('viewBox')??'').split(' ').map(Number)
 for(const item of [...wide.fixtures,...wide.tables]){
  expect(x).toBeLessThanOrEqual(item.x);expect(y).toBeLessThanOrEqual(item.y)
  expect(x+width).toBeGreaterThanOrEqual(item.x+item.width);expect(y+height).toBeGreaterThanOrEqual(item.y+item.height)
 }
 expect(JSON.stringify(wide)).toBe(original)
 expect(api.saveFloor).not.toHaveBeenCalled()
})


it('小さい円卓・小さい四角い卓の文字を枠内1行に収め、aria-labelとtitleに人数を含め、通常の卓は2行を維持する',()=>{
 const diningFloor={
  ...floor,
  width:660,
  height:420,
  tables:[
   {id:'t1',x:130,y:110,width:64,height:64,rotation:0,shape:'rectangle' as const},
   {id:'c1',x:500,y:140,width:36,height:36,rotation:0,shape:'circle' as const},
   {id:'s1',x:500,y:190,width:36,height:36,rotation:0,shape:'rectangle' as const},
  ],
 }
 const resources=[
  {id:'t1',label:'T1',active:true,capacity:2},
  {id:'c1',label:'C1',active:true,capacity:1},
  {id:'s1',label:'S1',active:true,capacity:2},
 ]
 const smallCircleLayout=floorTableTextLayout(diningFloor.tables[1])
 expect(smallCircleLayout.capacityY).toBeNull()
 expect(smallCircleLayout.x).toBeGreaterThan(0)
 expect(smallCircleLayout.x+smallCircleLayout.width).toBeLessThan(36)
 expect(smallCircleLayout.labelY).toBeGreaterThanOrEqual(0)
 expect(smallCircleLayout.labelY+18).toBeLessThanOrEqual(36)

 render(<RestaurantFloorMap floor={diningFloor} labels={resources} onSelect={props.onSelect}/>)
 const c1=screen.getByRole('button',{name:'C1・1人卓'})
 expect(c1.querySelectorAll('foreignObject')).toHaveLength(1)
 expect(c1.querySelector('text')).toBeNull()
 const c1Label=c1.querySelector('foreignObject div')
 expect(c1Label?.textContent).toBe('C1')
 expect(c1Label?.getAttribute('title')).toBe('C1・1人卓')
 expect(c1Label?.className).toContain('tableLabel')

 const s1=screen.getByRole('button',{name:'S1・2人卓'})
 expect(s1.querySelectorAll('foreignObject')).toHaveLength(1)
 expect(s1.querySelector('foreignObject div')?.getAttribute('title')).toBe('S1・2人卓')

 const t1=screen.getByRole('button',{name:'T1・2人卓'})
 expect(t1.querySelectorAll('foreignObject')).toHaveLength(2)
 expect(t1.textContent).toContain('2人卓')
})

it('大きい円卓・細い四角い卓で文字が切れずに枠内へ収まる',()=>{
 const mixedFloor={
  ...floor,
  width:660,
  height:420,
  tables:[
   {id:'big-round',x:40,y:40,width:80,height:80,rotation:0,shape:'circle' as const},
   {id:'wide-narrow',x:160,y:40,width:120,height:32,rotation:0,shape:'rectangle' as const},
   {id:'tall-narrow',x:320,y:40,width:32,height:120,rotation:0,shape:'rectangle' as const},
  ],
 }
 const resources=[
  {id:'big-round',label:'円卓A',active:true,capacity:4},
  {id:'wide-narrow',label:'カウンター',active:true,capacity:2},
  {id:'tall-narrow',label:'C9',active:true,capacity:1},
 ]
 const bigRound=floorTableTextLayout(mixedFloor.tables[0])
 expect(bigRound.capacityY).not.toBeNull()
 expect(bigRound.width).toBeGreaterThanOrEqual(44)
 expect(bigRound.x).toBeGreaterThan(0)
 expect(bigRound.x+bigRound.width).toBeLessThan(80)
 expect(bigRound.labelY).toBeGreaterThanOrEqual(0)
 expect((bigRound.capacityY??0)+18).toBeLessThanOrEqual(80)

 const wideNarrow=floorTableTextLayout(mixedFloor.tables[1])
 expect(wideNarrow.capacityY).toBeNull()
 expect(wideNarrow.width).toBe(120)
 expect(wideNarrow.labelY).toBeGreaterThanOrEqual(0)
 expect(wideNarrow.labelY+18).toBeLessThanOrEqual(32)

 const tallNarrow=floorTableTextLayout(mixedFloor.tables[2])
 expect(tallNarrow.capacityY).toBeNull()
 expect(tallNarrow.width).toBe(32)
 expect(tallNarrow.labelY).toBeGreaterThanOrEqual(0)
 expect(tallNarrow.labelY+18).toBeLessThanOrEqual(120)

 render(<RestaurantFloorMap floor={mixedFloor} labels={resources} onSelect={props.onSelect}/>)
 expect(screen.getByRole('button',{name:'円卓A・4人卓'}).querySelectorAll('foreignObject')).toHaveLength(2)
 expect(screen.getByRole('button',{name:'カウンター・2人卓'}).querySelectorAll('foreignObject')).toHaveLength(1)
 expect(screen.getByRole('button',{name:'C9・1人卓'}).querySelectorAll('foreignObject')).toHaveLength(1)
})

it('細い窓のラベルを帯本体・窓際の卓と重ならない位置に置き、置けないときは省略してtitleに残す',()=>{
 const openFloor={
  ...floor,
  width:660,
  height:420,
  tables:[],
  fixtures:[
   {id:'window-top',kind:'window' as const,x:160,y:1,width:260,height:8},
   {id:'window-bottom',kind:'window' as const,x:160,y:411,width:260,height:8},
   {id:'window-left',kind:'window' as const,x:1,y:120,width:8,height:120},
   {id:'toilet',kind:'toilet' as const,x:16,y:16,width:80,height:60},
  ],
 }
 const topPos=fixtureLabelPosition(openFloor,openFloor.fixtures[0],'窓')
 expect(topPos).not.toBeNull()
 expect(topPos!.y).toBeGreaterThanOrEqual(1+8+12)
 const bottomPos=fixtureLabelPosition(openFloor,openFloor.fixtures[1],'窓')
 expect(bottomPos!.y).toBeLessThanOrEqual(411-12)
 const leftPos=fixtureLabelPosition(openFloor,openFloor.fixtures[2],'窓')
 expect(leftPos!.x).toBeGreaterThanOrEqual(1+8+12)
 const toiletPos=fixtureLabelPosition(openFloor,openFloor.fixtures[3],'トイレ')
 expect(toiletPos).toMatchObject({x:56,y:46,text:'トイレ'})

 // 窓の中央直下に卓があるときは、卓を避けて窓沿いの空いた位置へ移す
 const windowSideTable={id:'wt1',x:250,y:12,width:84,height:64,rotation:0,shape:'rectangle' as const}
 const withWindowTable={
  ...openFloor,
  tables:[windowSideTable],
  fixtures:[openFloor.fixtures[0]],
 }
 const shiftedPos=fixtureLabelPosition(withWindowTable,openFloor.fixtures[0],'窓')
 expect(shiftedPos).not.toBeNull()
 expect(floorBoxesOverlap({...shiftedPos!.box,rotation:0},windowSideTable)).toBe(false)
 expect(floorBoxesOverlap({...shiftedPos!.box,rotation:0},{...openFloor.fixtures[0],rotation:0})).toBe(false)

 // 帯の内側が卓で塞がれ、帯の外側に余白があるときは外側へ移す
 const midWindow={id:'window-mid',kind:'window' as const,x:160,y:36,width:100,height:8}
 const beneathTable={id:'wt2',x:140,y:46,width:140,height:64,rotation:0,shape:'rectangle' as const}
 const outwardFloor={...openFloor,tables:[beneathTable],fixtures:[midWindow]}
 const outwardPos=fixtureLabelPosition(outwardFloor,midWindow,'窓')
 expect(outwardPos).not.toBeNull()
 expect(outwardPos!.y).toBeLessThan(36)

 // 外周に接した窓・壁の周囲をすべて卓で塞がれたら、図の下に見える一覧「設備：窓・壁」を出す
 const boxedWindow={id:'window-boxed',kind:'window' as const,x:160,y:1,width:80,height:8}
 const boxedWall={id:'wall-boxed',kind:'wall' as const,x:320,y:1,width:80,height:8}
 const boxedFloor={
  ...openFloor,
  fixtures:[boxedWindow,boxedWall],
  tables:[
   {id:'b1',x:120,y:10,width:160,height:64,rotation:0,shape:'rectangle' as const},
   {id:'b2',x:120,y:1,width:38,height:36,rotation:0,shape:'rectangle' as const},
   {id:'b3',x:242,y:1,width:38,height:36,rotation:0,shape:'rectangle' as const},
   {id:'b4',x:282,y:10,width:160,height:64,rotation:0,shape:'rectangle' as const},
   {id:'b5',x:282,y:1,width:36,height:36,rotation:0,shape:'rectangle' as const},
   {id:'b6',x:402,y:1,width:38,height:36,rotation:0,shape:'rectangle' as const},
  ],
 }
 expect(fixtureLabelPosition(boxedFloor,boxedWindow,'窓')).toBeNull()
 render(<RestaurantFloorMap floor={boxedFloor} labels={[]} onSelect={props.onSelect}/>)
 const fixtureGroup=document.querySelector('g[aria-label="窓"]')
 expect(fixtureGroup?.querySelector('text')).toBeNull()
 expect(fixtureGroup?.querySelector('title')?.textContent).toBe('窓')
 expect(screen.getByText('設備：窓・壁')).toBeTruthy()
})

it('複数の設備ラベル同士が重ならないようにずらし、長名が狭いときは先頭1文字へ縮める',()=>{
 const closeFloor={
  ...floor,
  width:660,
  height:420,
  tables:[],
  fixtures:[
   {id:'w1',kind:'window' as const,x:160,y:1,width:32,height:8},
   {id:'w2',kind:'wall' as const,x:194,y:1,width:32,height:8},
   {id:'w3',kind:'window' as const,x:160,y:12,width:10,height:8},
  ],
 }
 const {placed,unplaced}=placeFixtureLabels(closeFloor,closeFloor.fixtures,f=>f.kind==='wall'?'壁':'窓')
 const boxes=[...placed.values()].map(p=>({...p.box,rotation:0}))
 for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){
  expect(floorBoxesOverlap(boxes[i],boxes[j])).toBe(false)
 }
 expect(placed.size+unplaced.length).toBe(closeFloor.fixtures.length)

 // 狭い枠に3文字の「トイレ」が入らない場合は先頭1文字「ト」で図内に残す
 const tightToilet={id:'t-tight',kind:'toilet' as const,x:100,y:1,width:24,height:8}
 const tightFloor={
  ...floor,
  width:660,
  height:420,
  fixtures:[tightToilet],
  tables:[
   {id:'left-block',x:60,y:1,width:38,height:64,rotation:0,shape:'rectangle' as const},
   {id:'right-block',x:126,y:1,width:38,height:64,rotation:0,shape:'rectangle' as const},
  ],
 }
 const compact=fixtureLabelPosition(tightFloor,tightToilet,'トイレ')
 expect(compact).not.toBeNull()
 expect(compact!.text).toBe('ト')
 expect(floorTableAccessibleLabel({label:'2人卓',capacity:2,active:true},'t1')).toBe('2人卓')
 expect(floorTableAccessibleLabel({label:'2人卓',capacity:2,active:false},'t1')).toBe('2人卓・停止中')
 expect(floorTableAccessibleLabel({label:'T1',capacity:2,active:true},'t1')).toBe('T1・2人卓')
})

it('縮めた設備ラベル（トイレ・入口）の全文も図の下の見える一覧へ出す',()=>{
 // 縮めた「トイレ（ト）」「入口（入）」と図内に置けない「窓・壁」が「設備：ト＝トイレ・入＝入口・窓・壁」で出る
 const mixedLegendFloor={
  ...floor,
  width:660,
  height:420,
  fixtures:[
   {id:'t-tight',kind:'toilet' as const,x:100,y:1,width:24,height:8},
   {id:'e-tight',kind:'entrance' as const,x:190,y:1,width:24,height:8},
   {id:'window-boxed',kind:'window' as const,x:320,y:1,width:80,height:8},
   {id:'wall-boxed',kind:'wall' as const,x:480,y:1,width:80,height:8},
  ],
  tables:[
   {id:'tl',x:60,y:1,width:38,height:64,rotation:0,shape:'rectangle' as const},
   {id:'tr',x:126,y:1,width:38,height:64,rotation:0,shape:'rectangle' as const},
   {id:'el',x:150,y:1,width:38,height:64,rotation:0,shape:'rectangle' as const},
   {id:'er',x:216,y:1,width:38,height:64,rotation:0,shape:'rectangle' as const},
   {id:'b1',x:280,y:10,width:160,height:64,rotation:0,shape:'rectangle' as const},
   {id:'b2',x:280,y:1,width:38,height:36,rotation:0,shape:'rectangle' as const},
   {id:'b3',x:402,y:1,width:38,height:36,rotation:0,shape:'rectangle' as const},
   {id:'b4',x:442,y:10,width:160,height:64,rotation:0,shape:'rectangle' as const},
   {id:'b5',x:442,y:1,width:36,height:36,rotation:0,shape:'rectangle' as const},
   {id:'b6',x:562,y:1,width:38,height:36,rotation:0,shape:'rectangle' as const},
  ],
 }
 render(<RestaurantFloorMap floor={mixedLegendFloor} labels={[]} onSelect={props.onSelect}/>)
 expect(document.querySelector('g[aria-label="トイレ"] text')?.textContent).toBe('ト')
 expect(document.querySelector('g[aria-label="入口"] text')?.textContent).toBe('入')
 expect(screen.getByText('設備：ト＝トイレ・入＝入口・窓・壁')).toBeTruthy()
})

it('座席編集で保存済みの入口が無いときも、仮の入口と他設備のラベルを重ねない',()=>{
 const nearEntranceFloor={
  ...floor,
  width:660,
  height:420,
  tables:[],
  fixtures:[{id:'win-top-left',kind:'window' as const,x:16,y:1,width:84,height:8}],
 }
 render(<RestaurantFloorMap floor={nearEntranceFloor} labels={[]} onSelect={props.onSelect} penTableStyle/>)
 const windowText=document.querySelector('g[aria-label="窓"] text')
 expect(windowText).not.toBeNull()
 const wx=Number(windowText!.getAttribute('x'))
 const wy=Number(windowText!.getAttribute('y'))
 const windowLabelBox={x:wx-10,y:wy-9,width:20,height:18,rotation:0}
 const syntheticEntrance={x:16,y:16,width:84,height:32,rotation:0}
 expect(floorBoxesOverlap(windowLabelBox,syntheticEntrance)).toBe(false)
})
it('座席編集で小さい丸卓は名前を中央に表示し、人数付きの全文を残す',()=>{
 const compact={...floor,width:660,height:420,tables:[{...floor.tables[0],id:'c1',x:500,y:140,width:36,height:36,shape:'circle' as const}]}
 render(<RestaurantFloorMap floor={compact} labels={[{id:'c1',code:'C1',label:'カウンター',capacity:1,active:true}]} onSelect={props.onSelect} viewport="0 -120 660 660" penTableStyle/>)
 const table=screen.getByRole('button',{name:'C1・カウンター・1人卓'})
 const label=table.querySelector('foreignObject div')
 expect(label?.textContent).toBe('C1')
 expect(label?.getAttribute('title')).toBe('C1・カウンター・1人卓')
 expect(table.querySelector('title')?.textContent).toBe('C1・カウンター・1人卓')
 expect(table.querySelectorAll('foreignObject')).toHaveLength(1)
})
it('縦長の図は上下の設備を含めて表示し、保存しない',async()=>{
 const tall={...floor,width:500,height:1800,fixtures:[{id:'top',kind:'toilet' as const,x:20,y:10,width:80,height:60},{id:'bottom',kind:'kitchen' as const,x:300,y:1720,width:100,height:60}],tables:[{...floor.tables[0],x:150,y:850}]}
 api.floors.mockResolvedValue({data:[tall]});render(<RestaurantFloorEditor {...props}/>)
 const map=await screen.findByRole('group',{name:'1階の座席表'})
 const [x,y,w,h]=(map.getAttribute('viewBox')??'').split(' ').map(Number)
 for(const item of tall.fixtures){expect(x).toBeLessThanOrEqual(item.x);expect(y).toBeLessThanOrEqual(item.y);expect(x+w).toBeGreaterThanOrEqual(item.x+item.width);expect(y+h).toBeGreaterThanOrEqual(item.y+item.height)}
 expect(api.saveFloor).not.toHaveBeenCalled()
})
it('保存済みの入口がない図でも仮の入口を初期表示に含める',async()=>{
 const far={...floor,width:1200,height:1200,fixtures:[],tables:[{...floor.tables[0],x:900,y:900}]}
 api.floors.mockResolvedValue({data:[far]});render(<RestaurantFloorEditor {...props}/>)
 const map=await screen.findByRole('group',{name:'1階の座席表'})
 const [x,y,w,h]=(map.getAttribute('viewBox')??'').split(' ').map(Number)
 expect(x).toBeLessThanOrEqual(16);expect(y).toBeLessThanOrEqual(16)
 expect(x+w).toBeGreaterThanOrEqual(100);expect(y+h).toBeGreaterThanOrEqual(48)
 expect(api.saveFloor).not.toHaveBeenCalled()
})
