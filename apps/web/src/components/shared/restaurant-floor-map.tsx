'use client'
import {useRef,type CSSProperties,type PointerEvent} from 'react'
import {Cigarette,CigaretteOff,Footprints,TriangleAlert} from 'lucide-react'
import {floorBoxCorners,floorBoxInside,floorBoxesOverlap,restaurantChairPositions,type RestaurantFloor,type ReservationBoardResource} from '@line-crm/shared'
import styles from './restaurant-floor-map.module.css'
import {readableFloorDetails,floorMarkCount,type FloorDetailsPlacement} from './restaurant-floor-details'
type Box={x:number;y:number;width:number;height:number}
export type FixtureLabelPlacement={x:number;y:number;text:string;box:Box}
export type FloorTableLiveState={
 status:'active'|'reserved'|'attention'|'hold'
 timeLabel?:string
 customerLabel?:string
 warningTone?:'danger'|'caution'
}
const CAPTION_FONT_SIZE=12
const LABEL_LINE_HEIGHT=18
const LABEL_PAD_X=4
const STROKE_INSET=1
const FIXTURE_GAP=Math.round(CAPTION_FONT_SIZE/2)
const MIN_TWO_LINE_WIDTH=CAPTION_FONT_SIZE*3+LABEL_PAD_X*2
const MIN_TWO_LINE_HEIGHT=LABEL_LINE_HEIGHT*2+STROKE_INSET*2
const TWO_LINE_INK_HALF=LABEL_LINE_HEIGHT-(LABEL_LINE_HEIGHT-CAPTION_FONT_SIZE)/2
const SINGLE_LINE_INK_HALF=CAPTION_FONT_SIZE/2+STROKE_INSET

function axisOffsets(center:number,min:number,max:number,step:number):number[] {
 if(min>max)return []
 const clamped=Math.min(max,Math.max(min,center))
 const out=[clamped]
 for(let delta=step;clamped-delta>=min||clamped+delta<=max;delta+=step){
  if(clamped-delta>=min)out.push(clamped-delta)
  if(clamped+delta<=max)out.push(clamped+delta)
 }
 return out
}

/** 卓名が隣の卓や椅子に重なるときだけ省略する。卓自体は動かさない。 */
export function floorTableCaptionFits(floor:RestaurantFloor,table:RestaurantFloor['tables'][number]):boolean {
 const angle=table.rotation*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle)
 const centerX=table.width/2,centerY=table.height+24
 const rotatedX=centerX+(centerX-table.width/2)*c-(centerY-table.height/2)*s
 const rotatedY=table.height/2+(centerX-table.width/2)*s+(centerY-table.height/2)*c
 const caption={x:table.x+rotatedX-table.width/2,y:table.y+rotatedY-9,width:table.width,height:18,rotation:table.rotation}
 return !floor.tables.some(other=>other.id!==table.id&&other.visibleOnMap!==false&&floorBoxesOverlap(caption,{x:other.x-12,y:other.y-12,width:other.width+24,height:other.height+24,rotation:other.rotation}))
}

function tryFixtureLabel(floor:Pick<RestaurantFloor,'width'|'height'|'tables'|'fixtures'>,fixture:RestaurantFloor['fixtures'][number],text:string,occupiedLabels:Box[]):FixtureLabelPlacement|null {
 const labelW=Math.max(LABEL_LINE_HEIGHT,text.length*CAPTION_FONT_SIZE+LABEL_PAD_X*2)
 const labelH=LABEL_LINE_HEIGHT
 const halfW=labelW/2,halfH=labelH/2
 const cx=fixture.x+fixture.width/2,cy=fixture.y+fixture.height/2
 const clampX=(v:number)=>Math.min(floor.width-halfW,Math.max(halfW,v))
 const clampY=(v:number)=>Math.min(floor.height-halfH,Math.max(halfH,v))
 const visibleTables=floor.tables.filter(t=>t.visibleOnMap!==false)
 const otherFixtures=floor.fixtures.filter(other=>other.id!==fixture.id)
 const makePlacement=(x:number,y:number,allowOwn:boolean):FixtureLabelPlacement|null=>{
  const box={x:x-halfW,y:y-halfH,width:labelW,height:labelH}
  const rotatedBox={...box,rotation:0}
  if(!floorBoxInside(rotatedBox,floor.width,floor.height))return null
  if(!allowOwn&&floorBoxesOverlap(rotatedBox,{...fixture,rotation:0}))return null
  if(visibleTables.some(t=>floorBoxesOverlap(rotatedBox,t)))return null
  if(otherFixtures.some(other=>floorBoxesOverlap(rotatedBox,{...other,rotation:0})))return null
  if(occupiedLabels.some(prev=>floorBoxesOverlap(rotatedBox,{...prev,rotation:0})))return null
  return {x,y,text,box}
 }
 if(fixture.width>=labelW&&fixture.height>=labelH){
  const inside=makePlacement(clampX(cx),clampY(cy),true)
  if(inside)return inside
 }
 if(fixture.height<labelH&&fixture.width>=fixture.height){
  const inwardBelow=cy<=floor.height/2
  const inwardY=inwardBelow?fixture.y+fixture.height+FIXTURE_GAP+halfH:fixture.y-FIXTURE_GAP-halfH
  const outwardY=inwardBelow?fixture.y-FIXTURE_GAP-halfH:fixture.y+fixture.height+FIXTURE_GAP+halfH
  const xs=axisOffsets(cx,Math.max(halfW,fixture.x+halfW),Math.min(floor.width-halfW,fixture.x+fixture.width-halfW),labelW)
  for(const y of [inwardY,outwardY])for(const x of xs){const hit=makePlacement(x,y,false);if(hit)return hit}
  for(const x of [fixture.x-FIXTURE_GAP-halfW,fixture.x+fixture.width+FIXTURE_GAP+halfW]){const hit=makePlacement(x,clampY(cy),false);if(hit)return hit}
  return null
 }
 if(fixture.width<labelW&&fixture.height>fixture.width){
  const inwardRight=cx<=floor.width/2
  const inwardX=inwardRight?fixture.x+fixture.width+FIXTURE_GAP+halfW:fixture.x-FIXTURE_GAP-halfW
  const outwardX=inwardRight?fixture.x-FIXTURE_GAP-halfW:fixture.x+fixture.width+FIXTURE_GAP+halfW
  const ys=axisOffsets(cy,Math.max(halfH,fixture.y+halfH),Math.min(floor.height-halfH,fixture.y+fixture.height-halfH),labelH)
  for(const x of [inwardX,outwardX])for(const y of ys){const hit=makePlacement(x,y,false);if(hit)return hit}
  for(const y of [fixture.y-FIXTURE_GAP-halfH,fixture.y+fixture.height+FIXTURE_GAP+halfH]){const hit=makePlacement(clampX(cx),y,false);if(hit)return hit}
  return null
 }
 for(const [x,y] of [[clampX(cx),fixture.y+fixture.height+FIXTURE_GAP+halfH],[clampX(cx),fixture.y-FIXTURE_GAP-halfH],[fixture.x+fixture.width+FIXTURE_GAP+halfW,clampY(cy)],[fixture.x-FIXTURE_GAP-halfW,clampY(cy)]]){const hit=makePlacement(x,y,false);if(hit)return hit}
 return null
}

/** 細い窓や壁のラベルが帯本体・卓・他設備ラベルと重ならない位置を返す。長名が入らなければ先頭1文字を試し、置けなければ null。 */
export function fixtureLabelPosition(floor:Pick<RestaurantFloor,'width'|'height'|'tables'|'fixtures'>,fixture:RestaurantFloor['fixtures'][number],labelText='窓',occupiedLabels:Box[]=[]):FixtureLabelPlacement|null {
 const full=tryFixtureLabel(floor,fixture,labelText,occupiedLabels)
 if(full)return full
 const clean=labelText.replace(/^⋮⋮\s*/,'')
 if(clean&&clean!==labelText){
  const withoutHandle=tryFixtureLabel(floor,fixture,clean,occupiedLabels)
  if(withoutHandle)return withoutHandle
 }
 const compact=clean.slice(0,1)
 if(compact&&compact!==clean)return tryFixtureLabel(floor,fixture,compact,occupiedLabels)
 return null
}

/** 図面内の設備ラベルを順に配置し、ラベル同士の重なりを避ける。縮めた設備・図内に置けない設備は下の一覧へ回す。 */
export function placeFixtureLabels(floor:Pick<RestaurantFloor,'width'|'height'|'tables'|'fixtures'>,fixtures:RestaurantFloor['fixtures'],labelOf:(fixture:RestaurantFloor['fixtures'][number])=>string):{placed:Map<string,FixtureLabelPlacement>;unplaced:string[];legendItems:string[]} {
 const allFixtures=floor.fixtures===fixtures?fixtures:[...floor.fixtures,...fixtures.filter(f=>!floor.fixtures.some(existing=>existing.id===f.id))]
 const collisionFloor=allFixtures===floor.fixtures?floor:{...floor,fixtures:allFixtures}
 const occupied:Box[]=[]
 const placed=new Map<string,FixtureLabelPlacement>()
 const unplaced:string[]=[]
 const legendItems:string[]=[]
 for(const fixture of fixtures){
  const labelText=labelOf(fixture)
  const cleanFull=labelText.replace(/^⋮⋮\s*/,'')
  const hit=fixtureLabelPosition(collisionFloor,fixture,labelText,occupied)
  if(hit){
   placed.set(fixture.id,hit)
   occupied.push(hit.box)
   if(hit.text!==labelText&&hit.text!==cleanFull)legendItems.push(`${hit.text}＝${cleanFull}`)
  }else{
   unplaced.push(cleanFull)
   legendItems.push(cleanFull)
  }
 }
 return {placed,unplaced,legendItems}
}

/** 卓の名前と人数（停止中を含む）を1つの読み上げ文にまとめる。卓名に同じ人数表記が含まれるときは重複させない。 */
export function floorTableAccessibleLabel(resource:Pick<ReservationBoardResource,'label'|'capacity'|'active'>|undefined,fallbackId:string):string {
 if(!resource)return fallbackId
 const capacityLabel=`${resource.capacity}人卓`
 const stopped=resource.active===false?'・停止中':''
 return resource.label.includes(capacityLabel)?`${resource.label}${stopped}`:`${resource.label}・${capacityLabel}${stopped}`
}

/** 座席表の卓の中に文字を収める枠を計算する。狭い卓や小さい円卓では1行にして全文を aria-label・title に残す。 */
export function floorTableTextLayout(table:Pick<RestaurantFloor['tables'][number],'width'|'height'|'shape'>):{x:number;width:number;labelY:number;capacityY:number|null} {
 if(table.shape==='circle'){
  const diameter=Math.min(table.width,table.height),radius=Math.max(1,diameter/2-STROKE_INSET)
  const twoLineChord=radius>TWO_LINE_INK_HALF?Math.floor(2*Math.sqrt(radius*radius-TWO_LINE_INK_HALF*TWO_LINE_INK_HALF)):0
  if(diameter>=MIN_TWO_LINE_HEIGHT&&twoLineChord>=MIN_TWO_LINE_WIDTH)return {x:(table.width-twoLineChord)/2,width:twoLineChord,labelY:table.height/2-LABEL_LINE_HEIGHT,capacityY:table.height/2}
  const singleLineChord=radius>SINGLE_LINE_INK_HALF?Math.max(LABEL_LINE_HEIGHT,Math.floor(2*Math.sqrt(radius*radius-SINGLE_LINE_INK_HALF*SINGLE_LINE_INK_HALF))):Math.max(LABEL_LINE_HEIGHT,Math.floor(diameter))
  const width=Math.min(table.width,singleLineChord)
  return {x:(table.width-width)/2,width,labelY:table.height/2-LABEL_LINE_HEIGHT/2,capacityY:null}
 }
 if(table.width>=MIN_TWO_LINE_WIDTH&&table.height>=MIN_TWO_LINE_HEIGHT)return {x:0,width:table.width,labelY:table.height/2-LABEL_LINE_HEIGHT,capacityY:table.height/2}
 return {x:0,width:table.width,labelY:table.height/2-LABEL_LINE_HEIGHT/2,capacityY:null}
}

/** 表示の縮尺だけを変える。保存する座標・寸法は変えない。 */
export function floorTableViewBox(floor:RestaurantFloor):string {
 const points=floor.tables.flatMap(floorBoxCorners)
 if(!points.length)return `0 0 ${floor.width} ${floor.height}`
 const left=Math.max(0,Math.min(...points.map(p=>p.x))-24),top=Math.max(0,Math.min(...points.map(p=>p.y))-24)
 const width=Math.min(floor.width,Math.max(160,Math.max(...points.map(p=>p.x))+24-left))
 const height=Math.min(floor.height,Math.max(120,Math.max(...points.map(p=>p.y))+24-top))
 return `${Math.min(left,floor.width-width)} ${Math.min(top,floor.height-height)} ${width} ${height}`
}
/** 保存済みの入口がない座席編集で表示する仮の入口。 */
export const DEFAULT_FLOOR_ENTRANCE = {id:'map-entrance',kind:'entrance' as const,x:16,y:16,width:84,height:32}

/** 店の保存した寸法で描き、図面の編集と予約盤の読み取りで共用する。 */
export default function RestaurantFloorMap({hideFixtureLegend=false,readableDetails=false,floor,labels,tableStates,onSelect,onClearSelection,onChange,onFloorChange,onPan,canEdit=false,drawing=false,viewport,id,invalid,style,selectedId,penTableStyle=false,fitScreen=false,'aria-describedby':describedBy}:{hideFixtureLegend?:boolean;readableDetails?:boolean;floor:RestaurantFloor;labels:(ReservationBoardResource & {code?:string})[];tableStates?:Readonly<Record<string,FloorTableLiveState>>;onSelect:(id:string)=>void;onClearSelection?:()=>void;onChange?:(tables:RestaurantFloor['tables'])=>void;onFloorChange?:(floor:RestaurantFloor)=>void;onPan?:(dx:number,dy:number)=>void;canEdit?:boolean;drawing?:boolean;viewport?:string;id?:string;invalid?:boolean;style?:CSSProperties;selectedId?:string;penTableStyle?:boolean;fitScreen?:boolean;'aria-describedby'?:string}) {
 const svg=useRef<SVGSVGElement>(null),drag=useRef<{id:string;fixture:boolean;x:number;y:number;ox:number;oy:number}|null>(null),pan=useRef<{x:number;y:number;scale:number}|null>(null)
 const point=(e:{clientX:number;clientY:number})=>{const matrix=svg.current!.getScreenCTM()!;const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());return {x:Math.round(p.x/10)*10,y:Math.round(p.y/10)*10}}
 const move=(id:string,fixture:boolean,x:number,y:number)=>{
  const fixtureItem=fixture?floor.fixtures.find(t=>t.id===id)??(id==='map-entrance'?entrance:undefined):undefined
  const moving=fixtureItem??(!fixture?floor.tables.find(t=>t.id===id):undefined);if(!moving)return
  const next={...moving,x:Math.min(floor.width-moving.width,Math.max(0,x)),y:Math.min(floor.height-moving.height,Math.max(0,y))}
  if(!floorBoxInside(next,floor.width,floor.height)||(!fixture&&floor.tables.some(t=>t.id!==id&&floorBoxesOverlap(next,t))))return
  if(fixture&&fixtureItem)onFloorChange?.({...floor,fixtures:floor.fixtures.some(t=>t.id===id)?floor.fixtures.map(t=>t.id===id?{...t,x:next.x,y:next.y}:t):[...floor.fixtures,{...fixtureItem,x:next.x,y:next.y}]})
  else onChange?.(floor.tables.map(t=>t.id===id?{...t,x:next.x,y:next.y}:t))
 }
 const start=(e:PointerEvent<SVGGElement>,id:string,fixture:boolean,t:Box)=>{if(!canEdit||drawing)return;e.stopPropagation();const p=point(e);drag.current={id,fixture,...p,ox:t.x,oy:t.y};e.currentTarget.setPointerCapture(e.pointerId)}
 const readablePlacements=readableDetails?readableFloorDetails(floor):null
 const groups=[...new Set(floor.tables.map(t=>t.joinGroup).filter(Boolean))]
 const view=(viewport??`0 0 ${floor.width} ${floor.height}`).split(' ').map(Number)
 const entrance=floor.fixtures.find(f=>f.kind==='entrance')??DEFAULT_FLOOR_ENTRANCE
 const fixtureList=penTableStyle&&!floor.fixtures.some(f=>f.kind==='entrance')?[...floor.fixtures,entrance]:floor.fixtures
 const fixtureLabelOf=(f:RestaurantFloor['fixtures'][number])=>f.kind==='entrance'&&penTableStyle?'⋮⋮ 入口':({wall:'壁',entrance:'入口',kitchen:'厨房',toilet:'トイレ',window:'窓'}[f.kind])
 const {placed:fixtureLabels,legendItems:fixtureLegendItems}=placeFixtureLabels({...floor,fixtures:fixtureList},fixtureList,fixtureLabelOf)
 return <><svg id={id} style={style} data-fit-screen={fitScreen&&!penTableStyle?'true':undefined} aria-invalid={invalid||undefined} aria-describedby={describedBy} tabIndex={canEdit?0:undefined} ref={svg} className={`${styles.map} ${readableDetails?styles.readable:''} ${penTableStyle?styles.penMode:''} ${fitScreen&&!penTableStyle?styles.fitScreen:''}`} viewBox={viewport??`0 0 ${floor.width} ${floor.height}`} role="group" aria-label={`${floor.name}の座席表`}
 onClick={e=>{if(canEdit&&drawing&&onFloorChange){const p=point(e);if(p.x>=0&&p.y>=0&&p.x<=floor.width&&p.y<=floor.height)onFloorChange({...floor,outline:[...floor.outline,p]});return}if(!drawing)onClearSelection?.()}}
 onPointerDown={e=>{if(!onPan||e.target!==e.currentTarget)return;const box=e.currentTarget.getBoundingClientRect();pan.current={x:e.clientX,y:e.clientY,scale:view[2]/box.width};e.currentTarget.setPointerCapture(e.pointerId)}}
 onPointerMove={e=>{const panning=pan.current;if(panning){onPan?.((e.clientX-panning.x)*panning.scale,(e.clientY-panning.y)*panning.scale);panning.x=e.clientX;panning.y=e.clientY;return}const d=drag.current;if(!d)return;const p=point(e);move(d.id,d.fixture,d.ox+p.x-d.x,d.oy+p.y-d.y)}} onPointerUp={()=>{drag.current=null;pan.current=null}} onPointerCancel={()=>{drag.current=null;pan.current=null}}>
 {!penTableStyle?(floor.outline.length>2?<polygon className={styles.outline} points={floor.outline.map(p=>`${p.x},${p.y}`).join(' ')}/>:<rect className={styles.outline} x="1" y="1" width={floor.width-2} height={floor.height-2}/>):null}
 {drawing?<polyline className={styles.outline} points={floor.outline.map(p=>`${p.x},${p.y}`).join(' ')}/>:null}
 {/* 外周に接する細い窓・壁でも文字を切らず、帯・卓・他ラベルに重ねない。置けない設備は下の一覧に出す。 */}
 {fixtureList.map(f=>{const fixtureLabel=fixtureLabelOf(f);const placement=fixtureLabels.get(f.id);return <g key={f.id} className={penTableStyle&&f.kind==='entrance'?styles.entrance:undefined} role={canEdit?'button':undefined} tabIndex={canEdit?0:undefined} aria-label={f.kind==='entrance'?'入口を移動':fixtureLabel} onClick={e=>{if(!drawing){if(onClearSelection&&!canEdit){e.stopPropagation();onClearSelection()}else onSelect('fixture:'+f.id)}}} onPointerDown={e=>start(e,f.id,true,f)} onKeyDown={e=>{if(canEdit&&e.key.startsWith('Arrow')){e.preventDefault();move(f.id,true,f.x+(e.key==='ArrowLeft'?-10:e.key==='ArrowRight'?10:0),f.y+(e.key==='ArrowUp'?-10:e.key==='ArrowDown'?10:0))}}}><rect className={styles.fixture} x={f.x} y={f.y} width={f.width} height={f.height} rx={f.kind==='entrance'?6:0}/><title>{fixtureLabel}</title>{placement?<text x={placement.x} y={placement.y}>{placement.text}</text>:null}</g>})}
 {groups.flatMap(group=>{const ts=floor.tables.filter(t=>t.joinGroup===group);return ts.slice(1).map(t=><line key={group+'-'+t.id} className={styles.join} x1={ts[0].x+ts[0].width/2} y1={ts[0].y+ts[0].height/2} x2={t.x+t.width/2} y2={t.y+t.height/2}/>)})}
 {penTableStyle?floor.tables.filter(t=>t.visibleOnMap!==false&&selectedId===t.id).map(t=><rect key={`selection-${t.id}`} className={styles.selection} transform={`translate(${t.x} ${t.y}) rotate(${t.rotation} ${t.width/2} ${t.height/2})`} x={-17} y={-18} width={t.width+34} height={t.height+32} rx={7}/>):null}
 {floor.tables.filter(t=>t.visibleOnMap!==false).map(t=>{const r=labels.find(l=>l.id===t.id);const liveState=tableStates?.[t.id];const liveMode=Boolean(tableStates);const compactLiveTable=t.shape==='circle'&&Math.min(t.width,t.height)<56||t.width<58||t.height<54;const screenSize=Math.min(t.width,t.height)*604/Math.max(1,view[2]);const showChairs=!penTableStyle||screenSize>=36;const showCapacity=!penTableStyle||screenSize>=42;const showMarks=!penTableStyle||screenSize>=54;const showCaption=(!penTableStyle||showCapacity)&&(screenSize>=38||selectedId===t.id)&&(!penTableStyle||floorTableCaptionFits(floor,t));const chairs=penTableStyle&&showChairs?restaurantChairPositions({capacity:t.maxCapacity??r?.capacity??0,shape:t.seatType==='counter'?'counter':t.shape,orientation:t.width<t.height?'vertical':'horizontal',arrangement:t.chairArrangement,side:t.chairSide}):[];const labelText=r?.label??t.id;const capacityText=r?`${r.capacity}人卓${r.active===false?'・停止中':''}`:'—';const textLayout=floorTableTextLayout(t);const compactCode=penTableStyle&&!showCapacity?r?.code:undefined;const fullTableLabel=floorTableAccessibleLabel(compactCode&&r&&compactCode!==r.label?{...r,label:`${compactCode}・${r.label}`}:r,t.id);const compactTitle=textLayout&&textLayout.capacityY===null?fullTableLabel:labelText;return <g key={t.id} data-floor-table={onClearSelection?t.id:undefined} data-selected={onClearSelection&&selectedId===t.id?'true':undefined} data-live-status={liveMode?(liveState?.status??'empty'):undefined} className={`${r?.active===false?styles.stopped:styles.table} ${penTableStyle?styles.penTable:''} ${selectedId===t.id?styles.selectedTable:''}`} transform={`translate(${t.x} ${t.y}) rotate(${t.rotation} ${t.width/2} ${t.height/2})`} role="button" tabIndex={0} aria-label={fullTableLabel} onClick={e=>{if(!drawing){if(onClearSelection)e.stopPropagation();onSelect(t.id)}}} onPointerDown={e=>start(e,t.id,false,t)} onKeyDown={e=>{
 if(e.key==='Enter'||e.key===' '){e.preventDefault();onSelect(t.id)}
 if(e.key==='Escape'&&selectedId===t.id&&onClearSelection){e.preventDefault();onClearSelection()}
 if(canEdit&&e.key.startsWith('Arrow')){e.preventDefault();move(t.id,false,t.x+(e.key==='ArrowLeft'?-10:e.key==='ArrowRight'?10:0),t.y+(e.key==='ArrowUp'?-10:e.key==='ArrowDown'?10:0))}
 }}>
 {chairs.map((chair,index)=>{if(chair.angle!==undefined){const radians=chair.angle*Math.PI/180;const radius=Math.min(t.width,t.height)/2+8;const cx=t.width/2+Math.cos(radians)*radius;const cy=t.height/2+Math.sin(radians)*radius;const chairWidth=20*(chair.scale??1)*Math.min(1,radius/38);return <rect key={index} className={styles.chair} x={cx-chairWidth/2} y={cy-3} width={chairWidth} height={6} rx="3" transform={`rotate(${chair.angle+90} ${cx} ${cy})`}/>};const horizontal=chair.side==='top'||chair.side==='bottom';const sideCount=chairs.filter(item=>item.side===chair.side).length;const sideSpan=horizontal?t.width:t.height;const chairLen=Math.max(6,Math.min(20,Math.floor(sideSpan/(sideCount+1)-3)));const x=horizontal?chair.offset*t.width-chairLen/2:chair.side==='left'?-10:t.width+4;const y=horizontal?chair.side==='top'?-10:t.height+4:chair.offset*t.height-chairLen/2;return <rect key={index} className={styles.chair} x={x} y={y} width={horizontal?chairLen:6} height={horizontal?6:chairLen} rx="3"/>})}
 {t.shape==='circle'?<circle cx={t.width/2} cy={t.height/2} r={Math.min(t.width,t.height)/2}/>:<rect width={t.width} height={t.height} rx={penTableStyle?10:t.shape==='counter'?t.height/2:8}/>}
 {liveMode&&(t.width<54||t.height<54)?<rect x={(t.width-Math.max(54,t.width))/2} y={(t.height-Math.max(54,t.height))/2} width={Math.max(54,t.width)} height={Math.max(54,t.height)} style={{fill:'transparent',stroke:'none'}} aria-hidden="true"/>:null}
 {liveMode&&selectedId===t.id?(t.shape==='circle'?<circle className={styles.liveSelectRing} cx={t.width/2} cy={t.height/2} r={Math.min(t.width,t.height)/2+4}/>:<rect className={styles.liveSelectRing} x={-3.5} y={-3.5} width={t.width+7} height={t.height+7} rx={11.5}/>):null}
 <title>{readableDetails?[fullTableLabel,t.smokingPolicy==='heated_tobacco'?'加熱式たばこのみ':t.smokingPolicy==='smoking'?'喫煙':t.smokingPolicy==='non_smoking'?'禁煙':null,t.shoesAllowed===false?'土足不可':t.shoesAllowed===true?'土足可':null].filter(Boolean).join('・'):fullTableLabel}</title>
 {liveMode&&liveState&&!compactLiveTable?<LiveTableOverlay table={t} label={r?.code??labelText} state={liveState}/>:liveMode&&liveState&&compactLiveTable?<CompactLiveTableOverlay table={t} placement={readablePlacements?.get(t.id)??null} label={r?.code??labelText} capacity={capacityText} state={liveState}/>:readableDetails?<ReadableTableDetails table={t} placement={readablePlacements!.get(t.id)!} label={r?.code??labelText} capacity={capacityText}/>:penTableStyle?<>
  {!showCapacity?<foreignObject x={textLayout.x} y={(t.height-LABEL_LINE_HEIGHT)/2} width={textLayout.width} height={LABEL_LINE_HEIGHT}><div className={styles.tableLabel} title={fullTableLabel}>{compactCode||labelText}</div></foreignObject>:null}
  {showCapacity?<text x={t.width/2} y={showMarks?t.height/2-8:t.height/2}>{r?`${t.minCapacity??1}〜${t.maxCapacity??r.capacity}名`:'—'}</text>:null}
  {showMarks?<g transform={`translate(${t.width/2-21.5} ${t.height/2+2})`} className={styles.seatMarks}>
   <rect className={t.smokingPolicy==='smoking'?styles.seatMarkBox:styles.seatMarkBoxProhibited} x={0.5} y={0.5} width={19} height={19} rx={2}/>
   {t.smokingPolicy==='smoking'?<Cigarette x={2.5} y={2.5} width={15} height={15} stroke="#9fa5aa"/>:<CigaretteOff x={2.5} y={2.5} width={15} height={15} stroke="#9fa5aa"/>}
   {t.smokingPolicy!=='smoking'?<line className={styles.seatMarkSlash} x1={1} y1={19} x2={19} y2={1}/>:null}
   <rect className={t.shoesAllowed===false?styles.seatMarkBoxProhibited:styles.seatMarkBox} x={23.5} y={0.5} width={19} height={19} rx={2}/>
   <Footprints x={25.5} y={2.5} width={15} height={15} stroke="#9fa5aa"/>
   {t.shoesAllowed===false?<line className={styles.seatMarkSlash} x1={24} y1={19} x2={42} y2={1}/>:null}
  </g>:null}
  {showCaption?<foreignObject x={0} y={t.height+15} width={t.width} height={LABEL_LINE_HEIGHT}><div className={`${styles.tableLabel} ${styles.tableCaption}`} title={labelText}>{labelText}</div></foreignObject>:null}
 </>:textLayout?<>
  <foreignObject x={textLayout.x} y={textLayout.labelY} width={textLayout.width} height={LABEL_LINE_HEIGHT}><div className={styles.tableLabel} title={compactTitle}>{labelText}</div></foreignObject>
  {textLayout.capacityY!==null?<foreignObject x={textLayout.x} y={textLayout.capacityY} width={textLayout.width} height={LABEL_LINE_HEIGHT}><div className={styles.tableLabel} title={capacityText}>{capacityText}</div></foreignObject>:null}
 </>:null}
 </g>})}</svg>{!hideFixtureLegend&&fixtureLegendItems.length>0?(()=>{const legend=`設備：${[...new Set(fixtureLegendItems)].join('・')}`;return <p className={penTableStyle?styles.penFixtureLegend:styles.fixtureLegend} title={legend}>{legend}</p>})():null}</>
}

/** 既存の喫煙・土足の印。未設定の条件は推測せず、加熱式は禁煙と区別する。 */
function ReadableSeatMarks({table}:{table:RestaurantFloor['tables'][number]}) {
 const smoking=table.smokingPolicy
 const marks=[...(smoking?[{key:'smoking',label:smoking==='heated_tobacco'?'加熱式たばこのみ':smoking==='smoking'?'喫煙':'禁煙',prohibited:smoking==='non_smoking',icon:smoking==='non_smoking'?CigaretteOff:Cigarette}]:[]),...(table.shoesAllowed!==undefined?[{key:'shoes',label:table.shoesAllowed?'土足可':'土足不可',prohibited:!table.shoesAllowed,icon:Footprints}]:[])]
 return <g className={styles.seatMarks}>{marks.map((mark,index)=><g key={mark.key} transform={`translate(${index*23} 0)`} aria-label={mark.label}><title>{mark.label}</title><rect className={mark.prohibited?styles.seatMarkBoxProhibited:styles.seatMarkBox} x={0.5} y={0.5} width={19} height={19} rx={2}/><mark.icon x={2.5} y={2.5} width={15} height={15}/>{mark.prohibited?<line className={styles.seatMarkSlash} x1={1} y1={19} x2={19} y2={1}/>:null}</g>)}</g>
}
function ReadableTableDetails({table,placement,label,capacity}:{table:RestaurantFloor['tables'][number];placement:FloorDetailsPlacement;label:string;capacity:string}) {
 const count=floorMarkCount(table),marksWidth=count===2?43:20
 const unrotate=`rotate(${-table.rotation} ${table.width/2} ${table.height/2})`
 if(placement.kind==='external')return <>
  <g transform={unrotate}><foreignObject x={(table.width-Math.min(table.width,table.height))/2} y={(table.height-18)/2} width={Math.min(table.width,table.height)} height={18}><div className={styles.tableLabel} title={label}>{label}</div></foreignObject></g>
  <g transform={`${unrotate} translate(${placement.x-table.x} ${placement.y-table.y})`}><foreignObject width={placement.width} height={18}><div className={styles.compactDetails} title={`${label}・${capacity}`}>{label}・{capacity}</div></foreignObject>{count?<g transform="translate(0 20)"><ReadableSeatMarks table={table}/></g>:null}</g>
 </>
 if(placement.kind==='inline')return <><foreignObject x={0} y={(table.height-32)/2} width={table.width-(count?marksWidth+8:0)} height={32}><div className={styles.inlineDetails} title={`${label}・${capacity}`}>{label}<br/>{capacity}</div></foreignObject>{count?<g transform={`translate(${table.width-marksWidth-4} ${(table.height-20)/2})`}><ReadableSeatMarks table={table}/></g>:null}</>
 const top=Math.max(1,(table.height-(count?60:36))/2)
 const textWidth=table.shape==='circle'?Math.min(table.width,Math.sqrt((Math.min(table.width,table.height)/2)**2-30**2)*2):table.width
 return <><foreignObject x={(table.width-textWidth)/2} y={top} width={textWidth} height={18}><div className={styles.tableLabel} title={label}>{label}</div></foreignObject><foreignObject x={(table.width-textWidth)/2} y={top+18} width={textWidth} height={18}><div className={styles.tableLabel} title={capacity}>{capacity}</div></foreignObject>{count?<g transform={`translate(${(table.width-marksWidth)/2} ${top+38})`}><ReadableSeatMarks table={table}/></g>:null}</>
}

function LiveTableOverlay({table,label,state}:{table:RestaurantFloor['tables'][number];label:string;state:FloorTableLiveState}) {
 const unrotate=`rotate(${-table.rotation} ${table.width/2} ${table.height/2})`
 const lines=[true,Boolean(state.timeLabel),Boolean(state.customerLabel)].filter(Boolean).length
 const blockHeight=lines*18
 const startY=Math.max(3,Math.round((table.height-blockHeight)/2))
 const innerWidth=Math.max(24,table.width-4)
 const warnTone=state.warningTone??(state.status==='attention'?'danger':undefined)
 return <g transform={unrotate}>
  <foreignObject x={2} y={startY} width={innerWidth} height={18}>
   <div className={styles.liveRowHead}>
    <span>{label}</span>
    {warnTone?<TriangleAlert size={14} strokeWidth={2.3} className={warnTone==='danger'?styles.liveWarnDanger:styles.liveWarnCaution} aria-hidden="true"/>:null}
   </div>
  </foreignObject>
  {state.timeLabel?<foreignObject x={2} y={startY+18} width={innerWidth} height={18}><div className={styles.liveRowTime} data-tone={state.status}>{state.timeLabel}</div></foreignObject>:null}
  {state.customerLabel?<foreignObject x={2} y={startY+(state.timeLabel?36:18)} width={innerWidth} height={18}><div className={styles.liveRowCustomer}>{state.customerLabel}</div></foreignObject>:null}
 </g>
}

function CompactLiveTableOverlay({table,placement,label,capacity,state}:{table:RestaurantFloor['tables'][number];placement:FloorDetailsPlacement|null;label:string;capacity:string;state:FloorTableLiveState}) {
 const unrotate=`rotate(${-table.rotation} ${table.width/2} ${table.height/2})`
 const warnTone=state.warningTone??(state.status==='attention'?'danger':undefined)
 const size=Math.min(table.width,table.height)
 return <>
  <g transform={unrotate}>
   <foreignObject x={(table.width-size)/2} y={(table.height-18)/2} width={size} height={18}>
    <div className={styles.liveRowHead}>
     <span>{label}</span>
     {warnTone?<TriangleAlert size={12} strokeWidth={2.3} className={warnTone==='danger'?styles.liveWarnDanger:styles.liveWarnCaution} aria-hidden="true"/>:null}
    </div>
   </foreignObject>
  </g>
  {placement?.kind==='external'?<g transform={`${unrotate} translate(${placement.x-table.x} ${placement.y-table.y})`}><foreignObject width={placement.width} height={18}><div className={styles.compactDetails} title={`${label}・${capacity}`}>{label}・{capacity}</div></foreignObject></g>:null}
 </>
}
