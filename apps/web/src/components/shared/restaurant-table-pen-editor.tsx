'use client'
import {useState} from 'react'
import type {RestaurantFloor} from '@line-crm/shared'
import {restaurantChairPositions} from '@line-crm/shared'
import {SaveErrorField} from '@/components/shared/save-form-errors'
import EntitySelect from './entity-select'
import Toggle from './toggle'
import SegmentedControl from './segmented'
import styles from './restaurant-table-pen-editor.module.css'

export type ChairSideChoice = 'top'|'right'|'bottom'|'left'
export type Draft = {
  code: string; label: string; seatType: string; minCapacity: string; maxCapacity: string
  floorX: string; floorY: string; joinGroup: string; floorId: string
  shape: 'rectangle'|'circle'|'long'; orientation: 'horizontal'|'vertical'; smokingPolicy: 'non_smoking'|'smoking'|'heated_tobacco'; partition: 'open'|'semi_private'|'private'; shoesAllowed: boolean; isActive: boolean; visibleOnMap: boolean; chairArrangement: 'both'|'one'|'all'; chairSide: ChairSideChoice | null
  seatDetailType: 'table'|'counter'|'horigotatsu'|'zashiki'|'private_room'|'terrace'
}

type Props={draft:Draft;onChange:(draft:Draft)=>void;floors:RestaurantFloor[];errors:Partial<Record<keyof Draft,string>>;onCapacity:(field:'minCapacity'|'maxCapacity',value:string)=>void;count:number;onCount:(count:number)=>void;canBatch?:boolean;guided?:boolean;/** 卓の詳細の欄では1列に並べ、席の条件も畳まずに出す。 */layout?:'panel';/** 席の条件の最後に置く欄（つながる卓など）。 */conditionExtra?:React.ReactNode}
const seatTypes:[Draft['seatDetailType'],string][]=[['table','テーブル'],['counter','カウンター'],['horigotatsu','掘りごたつ'],['zashiki','座敷']]
const SIDE_LABEL: Record<ChairSideChoice, string> = { top: '上', right: '右', bottom: '下', left: '左' }
function Choice<T extends string>({items,value,onChange}:{items:[T,string][];value:T;onChange:(value:T)=>void}){return <div className={styles.choiceRow}>{items.map(([key,label])=><button key={key} type="button" className={value===key?styles.choiceActive:styles.choice} aria-pressed={value===key} onClick={()=>onChange(key)}>{label}</button>)}</div>}
function Badge(){return <span className={styles.required}>必須</span>}
function Label({children,required=false}:{children:React.ReactNode;required?:boolean}){return <span className={styles.label}>{children}{required?<Badge/>:null}</span>}
export function defaultChairSideForDraft(draft: Pick<Draft, 'seatType' | 'shape' | 'orientation' | 'maxCapacity' | 'chairArrangement'>): ChairSideChoice {
  if (draft.seatType === 'counter') return draft.orientation === 'vertical' ? 'left' : 'bottom'
  if (draft.shape === 'circle') return 'top'
  if (draft.chairArrangement === 'one') return draft.orientation === 'vertical' ? 'left' : 'top'
  return draft.orientation === 'vertical' || (draft.shape === 'rectangle' && Number(draft.maxCapacity) <= 2) ? 'left' : 'top'
}
export function usesChairArrangement(draft: Pick<Draft, 'seatType'>): boolean {
  return draft.seatType !== 'counter'
}
export function usesChairSide(draft: Pick<Draft, 'seatType' | 'shape' | 'chairArrangement'>): boolean {
  return draft.seatType === 'counter'
    || (draft.shape === 'long' && draft.chairArrangement === 'one')
    || ((draft.shape === 'rectangle' || draft.shape === 'circle') && draft.chairArrangement !== 'all')
}
export function resolvedChairSideForSave(draft: Pick<Draft, 'seatType' | 'shape' | 'chairArrangement' | 'chairSide'>): ChairSideChoice | null {
  if (!usesChairSide(draft)) return null
  if (draft.chairSide !== null) return draft.chairSide
  if (draft.seatType !== 'counter' && draft.shape === 'circle' && draft.chairArrangement === 'both') return 'top'
  return null
}
function isAutoChairLayout(draft: Pick<Draft, 'seatType' | 'shape' | 'chairArrangement' | 'chairSide'>): boolean {
  if (draft.seatType === 'counter') return draft.chairSide === null
  if (draft.shape === 'circle') return draft.chairArrangement === 'all'
  return draft.chairArrangement === 'both' && draft.chairSide === null
}
export function chairPreviewSummary(draft: Pick<Draft, 'seatType' | 'shape' | 'orientation' | 'maxCapacity' | 'chairArrangement' | 'chairSide'>, chairCount: number): string {
  if (isAutoChairLayout(draft)) return `椅子${chairCount}席を自動配置`
  const side = draft.chairSide ?? defaultChairSideForDraft(draft)
  if (draft.seatType === 'counter') return `椅子${chairCount}席を${SIDE_LABEL[side]}に配置`
  if (draft.shape === 'circle') {
    return draft.chairArrangement === 'one'
      ? `椅子${chairCount}席を片側（${SIDE_LABEL[side]}）に配置`
      : `椅子${chairCount}席を向かい合わせ（${SIDE_LABEL[side]}）に配置`
  }
  if (draft.chairArrangement === 'all') return `椅子${chairCount}席を四方に配置`
  if (draft.chairArrangement === 'one') return `椅子${chairCount}席を片側（${SIDE_LABEL[side]}）に配置`
  return `椅子${chairCount}席を両側（${side === 'left' || side === 'right' ? '左右' : '上下'}）に配置`
}

export default function TablePenEditor({draft,onChange,floors,errors,onCapacity,count,onCount,canBatch=true,guided=false,layout,conditionExtra}:Props){
 const [showConditions,setShowConditions]=useState(false)
 const change=<K extends keyof Draft>(key:K,value:Draft[K])=>onChange({...draft,[key]:value})
 const showArrangement=usesChairArrangement(draft)
 const showSide=usesChairSide(draft)
 const isPairSide=draft.seatType!=='counter'&&draft.shape==='rectangle'&&draft.chairArrangement==='both'
 const effectiveSide=draft.chairSide??defaultChairSideForDraft(draft)
 const sideValue:ChairSideChoice=isPairSide?(effectiveSide==='left'||effectiveSide==='right'?'left':'top'):effectiveSide
 const previewSide=!showSide?undefined:draft.chairSide??(draft.seatType!=='counter'&&draft.shape==='circle'&&draft.chairArrangement==='both'?'top':undefined)
 const chairs=restaurantChairPositions({capacity:Number(draft.maxCapacity),shape:draft.seatType==='counter'?'counter':draft.shape,orientation:draft.orientation,arrangement:showArrangement?draft.chairArrangement:'both',side:previewSide})
 const previewSize=draft.shape==='long'?(draft.orientation==='vertical'?{w:43,h:85}:{w:125,h:43}):{w:72,h:72}
 const chairCounts={top:0,right:0,bottom:0,left:0}
 for(const chair of chairs)chairCounts[chair.side]+=1
 const straightChairLength=(side:'top'|'right'|'bottom'|'left')=>{
  const span=side==='top'||side==='bottom'?previewSize.w:previewSize.h
  return Math.max(5,Math.min(16,Math.floor(span/(chairCounts[side]+1)-3)))
 }
 const basicFields=<>
   <div className={styles.two}>
    <label><Label required>卓番</Label><SaveErrorField names={['code']}><input aria-label="卓番" required value={draft.code} aria-invalid={!!errors.code} onChange={e=>change('code',e.target.value)} placeholder="例：3"/></SaveErrorField>{errors.code&&<small>{errors.code}</small>}</label>
    <label><Label required>表示名</Label><SaveErrorField names={['label']}><input aria-label="表示名" required value={draft.label} aria-invalid={!!errors.label} onChange={e=>change('label',e.target.value)} placeholder="例：テーブル3"/></SaveErrorField>{errors.label&&<small>{errors.label}</small>}</label>
    <label><Label required>最小人数</Label><SaveErrorField names={['minCapacity','min_capacity']}><input aria-label="最小人数" aria-required="true" required type="number" min="1" value={draft.minCapacity} aria-invalid={!!errors.minCapacity} onChange={e=>onCapacity('minCapacity',e.target.value)}/></SaveErrorField>{errors.minCapacity&&<small>{errors.minCapacity}</small>}</label>
    <label><Label required>最大人数</Label><SaveErrorField names={['maxCapacity','max_capacity']}><input aria-label="最大人数" aria-required="true" required type="number" min="1" value={draft.maxCapacity} aria-invalid={!!errors.maxCapacity} onChange={e=>onCapacity('maxCapacity',e.target.value)}/></SaveErrorField>{errors.maxCapacity&&<small>{errors.maxCapacity}</small>}</label>
   </div>
   <div className={styles.block}><Label required>階・エリア</Label><EntitySelect aria-label="階・エリア" size="full" invalid={!!errors.floorId} value={draft.floorId} onChange={value=>change('floorId',value)} options={floors.map(f=>({value:f.id,label:f.kind==='area'&&f.parentFloorId?`${floors.find(p=>p.id===f.parentFloorId)?.name??''} / ${f.name}`:f.name}))}/>{errors.floorId&&<small>{errors.floorId}</small>}</div>
  </>
 const seatType=<>
   <div className={styles.field}><Label required>席タイプ</Label><Choice items={draft.seatDetailType==='private_room'?[...seatTypes,['private_room','個室']]:draft.seatDetailType==='terrace'?[...seatTypes,['terrace','テラス']]:seatTypes} value={draft.seatDetailType} onChange={v=>{const nextSeatType=v==='counter'?'counter':v==='private_room'||v==='terrace'?v:'table';const switchedCounter=(draft.seatType==='counter')!==(nextSeatType==='counter');onChange({...draft,seatDetailType:v,seatType:nextSeatType,...(switchedCounter?{chairSide:null}:{})})}}/></div>
  </>
 const shapeFields=<>
   <div className={styles.field}><Label required>卓の形</Label><div className={styles.shapes}>{([['rectangle','四角'],['circle','丸'],['long','長方形']] as [Draft['shape'],string][]).map(([value,label])=><button type="button" key={value} className={draft.shape===value?styles.shapeActive:styles.shape} onClick={()=>{if(value!==draft.shape)onChange({...draft,shape:value,chairArrangement:value==='circle'?'all':'both',chairSide:null})}} aria-pressed={draft.shape===value}><span className={styles.shapeIcon}><i className={styles[value]}/></span><span>{label}</span></button>)}</div></div>
   {draft.shape==='long'?<div className={styles.field}><Label>配置する向き</Label><Choice items={[[ 'horizontal','横長'],['vertical','縦長']]} value={draft.orientation} onChange={v=>change('orientation',v)}/></div>:null}
  </>
 const preview=<div className={styles.preview}><strong>椅子の配置プレビュー</strong><p className={styles.previewSummary}>最大{draft.maxCapacity||'0'}名 × {draft.shape==='long'?'長方形':draft.seatType==='counter'?'カウンター':draft.shape==='circle'?'丸':'四角'}の卓 → {chairPreviewSummary(draft,chairs.length)}</p><div className={styles.previewCanvas}><div className={styles.previewTable} data-shape={draft.shape} data-orientation={draft.orientation}>{chairs.map((chair,index)=>{const chairStyle:Record<string,string|number>=chair.angle===undefined?{'--offset':chair.offset,'--chair-len':`${straightChairLength(chair.side)}px`}:{'--offset':chair.offset,'--chair-x':`${50+55*Math.cos(chair.angle*Math.PI/180)}%`,'--chair-y':`${50+55*Math.sin(chair.angle*Math.PI/180)}%`,'--chair-angle':`${chair.angle+90}deg`,'--chair-scale':chair.scale??1};return <i key={index} className={styles.previewChair} data-side={chair.side} data-round={chair.angle!==undefined||undefined} style={chairStyle as React.CSSProperties}/>})}<span>{draft.minCapacity}〜{draft.maxCapacity}名</span></div></div></div>
 const chairFields=<>
   {showArrangement?<div className={styles.field}><Label>椅子の配置</Label><SegmentedControl aria-label="椅子の配置" size="small" fit="content" value={draft.chairArrangement} onChange={value=>change('chairArrangement',value)} options={draft.shape==='circle'?[{value:'all',label:'まわりに均等'},{value:'one',label:'片側'},{value:'both',label:'向かい合わせ'}]:[{value:'both',label:'両側'},{value:'one',label:'片側'},{value:'all',label:'四方'}]}/></div>:null}
   {showSide?<div className={styles.field}><Label>椅子を置く側</Label><SegmentedControl aria-label="椅子を置く側" size="small" fit="content" value={sideValue} onChange={value=>change('chairSide',value)} options={isPairSide?[{value:'top',label:'上下'},{value:'left',label:'左右'}]:[{value:'top',label:'上'},{value:'right',label:'右'},{value:'bottom',label:'下'},{value:'left',label:'左'}]}/></div>:null}
  </>
 const seatConditions=<>
   <div className={styles.field}><Label required>禁煙・喫煙</Label><Choice items={[[ 'non_smoking','禁煙'],['smoking','喫煙'],['heated_tobacco','加熱式たばこのみ']]} value={draft.smokingPolicy} onChange={v=>change('smokingPolicy',v)}/></div>
   <div className={styles.field}><Label>間仕切り</Label><Choice items={[[ 'open','オープン'],['semi_private','半個室'],['private','個室']]} value={draft.partition} onChange={v=>change('partition',v)}/></div>
   <div className={styles.field}><Label>土足</Label><Choice items={[[ 'yes','土足可'],['no','土足不可']]} value={draft.shoesAllowed?'yes':'no'} onChange={v=>change('shoesAllowed',v==='yes')}/></div>
  </>
 const acceptance=<>
   <div className={styles.field}><Label>予約受付</Label><Choice items={[[ 'yes','受付中'],['no','停止中']]} value={draft.isActive?'yes':'no'} onChange={v=>change('isActive',v==='yes')}/></div>
  </>
 const visibility=<>
   <div className={styles.field}><Label>座席表に表示</Label><div className={styles.switchRow}><Toggle className={styles.switchControl} checked={draft.visibleOnMap} onChange={value=>change('visibleOnMap',value)} label="座席表に表示"/><span>表示する</span></div><p>座席表での表示を切り替えます。予約可否は「予約受付」で管理します。</p></div>
  </>
 if(layout==='panel')return <div className={styles.panel}>
  <section className={styles.col}><h3>基本情報</h3>{basicFields}{acceptance}</section>
  <section className={styles.col}><h3>椅子の位置と数</h3>{preview}{chairFields}{shapeFields}</section>
  <section className={styles.col}><h3>席の条件</h3>{seatType}{seatConditions}{conditionExtra}{visibility}</section>
 </div>
 return <div className={styles.columns} data-guided-conditions={guided && showConditions || undefined}>
  <section className={styles.col}><h3>基本情報</h3>
   {basicFields}{seatType}{shapeFields}
  </section>
  <section className={styles.col}>
   <div className={showConditions?styles.conditionSummaryExpanded:styles.conditionSummary}><strong>席の条件</strong>{!showConditions?<p>{draft.smokingPolicy==='non_smoking'?'禁煙':draft.smokingPolicy==='smoking'?'喫煙':'加熱式たばこのみ'} · {draft.partition==='open'?'オープン':draft.partition==='private'?'個室':'半個室'} · {draft.shoesAllowed?'土足可':'土足不可'}<br/>{draft.isActive?'予約受付中':'停止中'} · {draft.visibleOnMap?'座席表に表示':'座席表で非表示'}</p>:null}<button type="button" data-table-conditions="" aria-expanded={showConditions} onClick={()=>setShowConditions(v=>!v)}>{showConditions?'プレビューへ戻る':'席の条件を変更 ›'}</button></div>
   {!showConditions?preview:null}
   {!showConditions?chairFields:null}
   {!showConditions&&canBatch?<div className={`${styles.field} ${styles.countField}`}><Label>作成する数</Label><div className={styles.stepper}><button type="button" aria-label="作成する数を減らす" onClick={()=>onCount(Math.max(1,count-1))}>−</button><output aria-label="作成する数">{count}</output><button type="button" aria-label="作成する数を増やす" onClick={()=>onCount(Math.min(100,count+1))}>＋</button></div></div>:null}
   {showConditions?<div className={styles.conditionFields}>
   {seatConditions}{acceptance}{visibility}
   </div>:null}
  </section>
 </div>
}
