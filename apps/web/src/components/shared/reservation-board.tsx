'use client'
import { compareInstant } from '@/lib/instant-order'
import { DetailFields, DetailSection } from './detail-content'
import ReservationAllergyNotice, { resolveBoardEntryAllergyNotice, resolveBoardEntryWarningText } from './reservation-allergy-notice'

import { jstCalendar as japanCalendar } from '@/lib/jst-datetime'
import { jstDate as japanDate } from '@/lib/jst-datetime'

import { jstDate } from '@/lib/jst-datetime'
import {Fragment,isValidElement,useCallback,useEffect,useId,useLayoutEffect,useMemo,useRef,useState,type CSSProperties,type ReactNode,type DragEvent} from 'react'
import {ChevronLeft,ChevronRight,Printer,TriangleAlert,Ellipsis} from 'lucide-react'
import {createPortal,flushSync} from 'react-dom'
import {reservationOccupies} from '@line-crm/shared'
import type {ReservationAxis,ReservationBoardEntry,ReservationBoardMove,ReservationBoardResource,RestaurantClosure,RestaurantFloor} from '@line-crm/shared'
import IconButton from './icon-button'
import ActionMenu from './action-menu'
import Button from './button'
import Card from './card'
import TruncatedText from './truncated-text'
import SegmentedControl from './segmented'
import Notice from './notice'
import {BookingBlock,BookingSlot} from './booking-controls'
import {emptyValue} from './empty-value'
import {BookingVisibleLegend,BookingLegendHelp,BookingLegendItem,BookingStatus,BookingCardContent,ReservationSource,BookingNowLine,BookingGap,BookingDetail} from './booking-presentation'
import {bookingStateLabels,reservationBookingState,reservationStatusLabel,reservationGapMinutes,type BookingState} from './booking-state'
export {ReservationSource} from './booking-presentation'
import {DataTable,TableHeadRow,Th,Td,Tr,RowNameButton} from './table'
import StatusBadge from './status-badge'
import {formatDate} from '@/lib/format'
import RestaurantFloorMap,{floorTableAccessibleLabel,type FloorTableLiveState} from './restaurant-floor-map'
import RestaurantFloorViewer,{initialFloorView} from './restaurant-floor-viewer'
import ReservationMonth from './reservation-month'
import CalendarPeriod from './calendar-period'
import { ListToolbarFrame, ListToolbarRow, ListToolbarEnd, ListToolbarOptional } from './list-toolbar'
import ReservationPeopleGrid from './reservation-people-grid'
import ReservationUnassigned,{type ReservationFreeTable} from './reservation-unassigned'
import {collectResourcePaperBoxes,computePaperTimelinePlan,type PaperOpeningHoursInput} from './reservation-board-paper'
import styles from './reservation-board.module.css'
const hm=(iso:string)=>formatDate(iso,{style:'time'})
const civil=(iso:string)=>japanCalendar(new Date(Date.parse(iso)))
const dayKey=(iso:string)=>japanDate(new Date(iso))
const minutes=(iso:string)=>civil(iso).getUTCHours()*60+civil(iso).getUTCMinutes()
/** 盤の日付から数えた分。日をまたいだ予約は24時より後ろに置く。 */
const minutesFrom=(date:string,iso:string)=>Math.round((Date.parse(iso)-Date.parse(date+'T00:00:00+09:00'))/60000)
/** 日をまたいだ時刻は「翌0:00」。 */
const hourLabel=(minute:number)=>minute<0?`前日${Math.floor(minute/60)+24}:00`:minute>=24*60?`翌${Math.floor(minute/60)-24}:00`:`${Math.floor(minute/60)}:00`
/** これより狭いと、2時間の予約でも名前が読めない。狭くなる店・画面だけ、1時間の幅を保って盤の中を横に動かす。 */
const HOUR_READABLE=42,HOUR_WIDE=88,HOUR_PHONE=60,RESOURCE_WIDTH=120,RESOURCE_WIDTH_PHONE=88,TRACK_END=24,BOARD_MIN_HEIGHT=280,BOARD_PAGE_GAP=24
const state=(s:string)=>({confirmed:'予約あり',requested:'承認待ち',pending:'承認待ち',visited:'来店中',seated:'着席中',completed:'完了',late:'遅れ',expiring:'期限間近',cancelled:'取消',no_show:'無断取消'}[s]??s)
const axisName={resource:'時間',floor:'座席表',list:'一覧',month:'月'}
/** 印刷の日付。「2026年12月23日（水）」。 */
const paperDate=(date:string)=>new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',year:'numeric',month:'long',day:'numeric',weekday:'short'}).format(new Date(`${date}T00:00:00+09:00`)).replace(/\(/,'（').replace(/\)/,'）')
export function ReservationDetailsActions({children}:{children:ReactNode}){return <div className={styles.detailActions}>{children}</div>}
/** 既存の凡例の入口も状態だけを表す。 */
export function ReservationLegend({items,label='予約の状態'}:{items:Array<{label:string;tone:'info'|'warning'|'success'|'neutral'|'danger'}>;label?:string}){return <span className={styles.legendInline} role="list" aria-label={label}>{items.map(item=><span key={item.label} role="listitem"><BookingLegendItem state={item.tone==='success'?'active':item.tone==='warning'?'pending':item.tone==='danger'?'attention':item.tone==='neutral'?'completed':'confirmed'}>{item.label}</BookingLegendItem></span>)}</span>}
export function ReservationFacts({items,presentation}:{items:Array<{label:string;value:ReactNode}>;presentation?:'detail'}){
 if(presentation==='detail')return <DetailFields>{items.map(item=><div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</DetailFields>
 return <dl className={styles.facts}>{items.map(item=><div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>
}
function paperAllergySummary(e: ReservationBoardEntry): string {
 const notice = resolveBoardEntryAllergyNotice(e)
 const allergyPart =
  notice.kind === 'danger'
   ? `アレルギー：${notice.combinedValues.join('・')}${notice.hasCourseOverlap ? '（コースと重なり）' : ''}${notice.unreadableText ? `（${notice.unreadableText}）` : ''}`
   : notice.kind === 'friend_caution'
    ? `アレルギー：なし（${notice.friendCautionText}${notice.hasCourseOverlap ? '・コースと重なり' : ''}）`
    : notice.kind === 'unreadable'
     ? `アレルギー：${notice.reservationState === 'none' ? 'なし・' : ''}${notice.unreadableText}`
     : notice.kind === 'none'
      ? 'アレルギー：なし'
      : ''
 return [
  allergyPart,
  e.dining?.anniversary ? `記念日：${e.dining.anniversary}` : '',
  e.dining?.seatPreference ? `席の好み：${e.dining.seatPreference}` : '',
 ].filter(Boolean).join(' ／ ') || '—'
}
export function ReservationDining({entry,dense=false,presentation,title='飲食',omitAllergy=false}:{entry:ReservationBoardEntry;dense?:boolean;presentation?:'detail';title?:string;omitAllergy?:boolean}) {
 const notice = resolveBoardEntryAllergyNotice(entry)
 if(dense){
 const facts=<ReservationFacts presentation={presentation} items={[...(omitAllergy?[]:[{label:'アレルギー',value:<ReservationAllergyNotice notice={notice} variant="detail-value"/>}]),{label:'記念日',value:entry.dining?.anniversary?.trim()||emptyValue('unknown')},...(entry.dining?.seatPreference?.trim()?[{label:'席の好み',value:entry.dining.seatPreference}]:[]),...(entry.dining?.courseAllergens?.length||entry.courseAllergens?.length?[{label:'コースの注意',value:(entry.courseAllergens?.length?entry.courseAllergens:entry.dining?.courseAllergens??[]).join('・')}]:[])]}/>
 return presentation==='detail'?<DetailSection title={title}>{facts}</DetailSection>:<div className={styles.denseDining}><strong>飲食（顧客情報と同じ段）</strong>{facts}</div>
 }
 return <div className={styles.dining}><strong>{title}</strong><dl>
 {omitAllergy?null:<div><dt>アレルギー</dt><dd><ReservationAllergyNotice notice={notice} variant="detail-value"/></dd></div>}
 <div><dt>記念日</dt><dd>{entry.dining?.anniversary?.trim()?entry.dining.anniversary:emptyValue('unknown')}</dd></div>
 <div><dt>席の好み</dt><dd>{entry.dining?.seatPreference?.trim()?entry.dining.seatPreference:emptyValue('unknown')}</dd></div>
 <div><dt>コースの注意</dt><dd>{(entry.courseAllergens?.length?entry.courseAllergens:entry.dining?.courseAllergens)?.join('・')||emptyValue('unknown')}</dd></div>
 </dl><p className="text-body">予約時点の注意情報（店舗で確認してください）</p></div>
}
export type ReservationBoardSlot={resourceId:string;startsAt:string;href?:string}
/** 盤を載せて縦に動く入れ物。画面そのものが動く形（スマホ・店のiPad）では、上の帯の下から始まる本文。 */
function scrollParent(node:Element|null):Element|null{
 for(let at=node?.parentElement??null;at&&at!==document.body&&at!==document.documentElement;at=at.parentElement)if(/auto|scroll/.test(getComputedStyle(at).overflowY)&&at.clientHeight>0)return at
 return node?.closest('main')??null
}
/** 画面の上の帯を除いて、いちどに見えている高さ。画面そのものが動く形では、帯の下から窓の下端までを数える。 */
const visibleHeight=(page:Element|null)=>page?Math.min(page.clientHeight,window.innerHeight-page.getBoundingClientRect().top-window.scrollY):window.innerHeight
/**
 * 表の高さ。開いた時の位置のまま、表の下端まで画面に収める。
 * 表の上が長くて読める高さが残らない画面だけ、日付の段まで送った時に1画面で収まる高さにする。
 */
function boardMaxHeight(node:Element,frame:Element,page:Element|null){
 const top=node.getBoundingClientRect().top,visible=visibleHeight(page)-BOARD_PAGE_GAP
 const opened=visible-(top-(page?page.getBoundingClientRect().top:0)+(page?page.scrollTop:window.scrollY))
 return Math.floor(opened>=BOARD_MIN_HEIGHT?opened:Math.max(BOARD_MIN_HEIGHT,visible-(top-frame.getBoundingClientRect().top)))
}
/** 保存先による違いは表示型と変更契約に閉じ、すべての入口を同じ盤で描く。 */
export default function ReservationBoard({entries,resources,axis:controlledAxis='resource',onAxis,canWrite=false,busy=false,onOpen,onMove,loadFreeTables,paper=false,actions,menus,toolbar,trailingToolbar,legend,notice,floor,floors,onFloorChange,selectedFloorTableId,onSelectFloorTable,fitFloorScreen=false,floorStatusLegend=false,floorTableStates,loadPrintEntries,printContext,title='予約台帳',compact=false,dates,slots,onSlot,kind:requestedKind,columns='standard',diningContentColumns=false,monthNamePresentation,onMonthDay,timeDirection,keepFrame,renderBody,renderList,formatListDateTime,selectedId,breaks,closures,openingHours,singleRowToolbar=false,nextDayEntries,printAroundEntries,resourceNames,hideAxisSwitch=false,hideMonthAxis=false,hidePrint=false}: {
 hideAxisSwitch?:boolean;
 hideMonthAxis?:boolean;
 hidePrint?:boolean;
 floorStatusLegend?:boolean;
 floorTableStates?:Readonly<Record<string,FloorTableLiveState>>;
 /** 印刷の写しだけで使う。背景の設定に頼らない罫線の盤（見出しは各ページにくり返す）で描く。 */
 paper?:boolean;
 resourceNames?:Record<string,string>;
 singleRowToolbar?:boolean;
 /** 日をまたいで営業する店の、翌日の明け方までの予約。盤の24時より後ろに続けて出す。 */
 nextDayEntries?:ReservationBoardEntry[];
 /** 紙にだけ使う、前の夜から続く予約と翌日の明け方の予約。画面を絞り込んでも紙は全件にする時に渡す。 */
 printAroundEntries?:ReservationBoardEntry[];
 breaks?:Record<string,ReadonlyArray<{weekday:number;start_time:string;end_time:string}>>;
 closures?:ReadonlyArray<RestaurantClosure>;
 openingHours?:PaperOpeningHoursInput;
 selectedId?:string;
 timeDirection?: 'vertical';
 renderBody?:(body:ReactNode)=>ReactNode;
 /** 中身を差し替えている間も盤の枠を保つ。枠が替わると操作の列まで作り直され、開いている日付の窓が閉じる。 */
 keepFrame?:boolean;
 renderList?:()=>ReactNode;
 formatListDateTime?:(value:string)=>string;
 columns?:'standard'|'dining'|'today';
 /** 指定した飲食の一覧だけ、補助列を中身で測り名前へ残り幅を配る。 */
 diningContentColumns?:boolean;
 monthNamePresentation?:'readable';
 onMonthDay?:(date:string)=>void;
 kind?:'people'|'seats';entries:ReservationBoardEntry[];resources:ReservationBoardResource[];axis?:ReservationAxis;onAxis?:(axis:ReservationAxis)=>void;
 canWrite?:boolean;busy?:boolean;onOpen:(id:string)=>void;onMove?:(id:string,move:ReservationBoardMove)=>Promise<void>;
  /** 未配席の予約に使える卓。渡した盤だけ、その場で卓を決められる。 */
  loadFreeTables?:(entry:ReservationBoardEntry)=>Promise<ReservationFreeTable[]>;
  menus?:(entry:ReservationBoardEntry)=>ReactNode; actions?:(entry:ReservationBoardEntry)=>ReactNode;toolbar?:ReactNode;trailingToolbar?:ReactNode;/** 操作列の外に置く凡例。 */legend?:ReactNode;notice?:ReactNode;floor?:RestaurantFloor;
 floors?:RestaurantFloor[];onFloorChange?:(floorId:string)=>void;selectedFloorTableId?:string;onSelectFloorTable?:(tableId:string)=>void;fitFloorScreen?:boolean;
 loadPrintEntries?:()=>Promise<ReservationBoardEntry[]>;printContext?:string;title?:string;compact?:boolean;dates?:string[];slots?:ReservationBoardSlot[];
 onSlot?:(resourceId:string,startsAt:string)=>void;
}) {
 const [floorView,setFloorView]=useState(initialFloorView)
 const [now,setNow]=useState(()=>new Date())
 useEffect(()=>{const timer=setInterval(()=>setNow(new Date()),60000);return()=>clearInterval(timer)},[])
 const [localAxis,setLocalAxis]=useState(controlledAxis),[error,setError]=useState(''),[printLoading,setPrintLoading]=useState(false),[printSheet,setPrintSheet]=useState<{kind:'rows';rows:ReservationBoardEntry[]}|{kind:'reload-required'}|null>(null),[localSelectedFloorTableId,setLocalSelectedFloorTableId]=useState('')
 const printing=printLoading
 const printRows=printSheet?.kind==='rows'?printSheet.rows:null
 const axisAnchor=useRef<HTMLButtonElement|null>(null),[axisMenu,setAxisMenu]=useState(false)
 const drag=useRef<ReservationBoardEntry|null>(null)
 const axis=onAxis?controlledAxis:localAxis
 useEffect(()=>{setLocalAxis(controlledAxis)},[controlledAxis])
 const entriesRef=useRef(entries),hasPrintLoaderRef=useRef(Boolean(loadPrintEntries)),printRunRef=useRef(0),printFrameRef=useRef(0),printStageRef=useRef<'idle'|'preparing'|'invoked'|'seen-beforeprint'>('idle')
 entriesRef.current=entries
 hasPrintLoaderRef.current=Boolean(loadPrintEntries)
 const clearPrintSheet=useCallback(()=>{
  cancelAnimationFrame(printFrameRef.current)
  printStageRef.current='idle'
  setPrintSheet(null)
 },[])
 useEffect(()=>{
  if(paper)return
  const start=()=>flushSync(()=>{
   const stage=printStageRef.current
   if(stage==='preparing'||stage==='invoked'){printStageRef.current='seen-beforeprint';return}
   printStageRef.current='seen-beforeprint'
   setPrintSheet(hasPrintLoaderRef.current?{kind:'reload-required'}:{kind:'rows',rows:entriesRef.current})
  })
  const end=()=>flushSync(()=>{cancelAnimationFrame(printFrameRef.current);printStageRef.current='idle';setPrintSheet(null)})
  // afterprint が来ないブラウザでも古い紙を残さないよう、次の操作・離脱で片づける。
  const onInteract=()=>{if(printStageRef.current==='invoked'||printStageRef.current==='seen-beforeprint')clearPrintSheet()}
  const onPageHide=()=>{if(printStageRef.current!=='idle')flushSync(clearPrintSheet)}
  window.addEventListener('beforeprint',start);window.addEventListener('afterprint',end)
  window.addEventListener('pointerdown',onInteract,true);window.addEventListener('keydown',onInteract,true)
  window.addEventListener('pagehide',onPageHide)
  return ()=>{
   printRunRef.current+=1;cancelAnimationFrame(printFrameRef.current);printStageRef.current='idle'
   window.removeEventListener('beforeprint',start);window.removeEventListener('afterprint',end)
   window.removeEventListener('pointerdown',onInteract,true);window.removeEventListener('keydown',onInteract,true)
   window.removeEventListener('pagehide',onPageHide)
  }
 },[paper,clearPrintSheet])
 useEffect(()=>{
  if(printStageRef.current==='invoked'||printStageRef.current==='seen-beforeprint')clearPrintSheet()
 },[entries,axis,printContext,clearPrintSheet])
 const change=(value:ReservationAxis)=>{setLocalAxis(value);onAxis?.(value)}
 const kind=requestedKind??entries[0]?.kind??'seats'
 /* 前の日の夜から続いている予約は、日にちが変わっても盤に残す（1日だけを見る飲食の盤）。 */
 const boardDay=dates?.length===1?dates[0]:''
 const carried=(e:ReservationBoardEntry)=>kind==='seats'&&!!boardDay&&dayKey(e.startsAt)<boardDay&&Date.parse(e.endsAt)>Date.parse(boardDay+'T00:00:00+09:00')
 const from=Math.min(kind==='people'?9*60:17*60,...entries.map(e=>carried(e)?Math.floor(minutesFrom(boardDay,e.startsAt)/60)*60:Math.floor(minutes(e.startsAt)/60)*60))
 const to=Math.max(kind==='people'?18*60:23*60,...(nextDayEntries??[]).map(e=>24*60+Math.ceil((minutes(e.startsAt)+(Date.parse(e.endsAt)-Date.parse(e.startsAt))/60000)/60)*60),...entries.filter(e=>!carried(e)).map(e=>Math.ceil((minutes(e.startsAt)+(Date.parse(e.endsAt)-Date.parse(e.startsAt))/60000)/60)*60))
 const hours=useMemo(()=>Array.from({length:Math.max(1,(to-from)/60)},(_,i)=>from+i*60),[from,to])
 const scrollable=kind==='seats'&&!paper
 const scroller=useRef<HTMLDivElement|null>(null),[boardWidth,setBoardWidth]=useState(0),[scrollerNode,setScrollerNode]=useState<HTMLDivElement|null>(null),[boardMax,setBoardMax]=useState(0),[tall,setTall]=useState(false)
 const measureRef=useCallback((node:HTMLDivElement|null)=>{scroller.current=node;setScrollerNode(node)},[])
 useLayoutEffect(()=>{const node=scrollerNode;if(!node||!scrollable)return;const frameNode=node.closest('[data-reservation-board]'),page=scrollParent(frameNode)
  /* 上の段の数が変わっても測り直す。 */
  const measure=()=>{setBoardWidth(node.clientWidth);if(!frameNode)return;const max=boardMaxHeight(node,frameNode,page);setBoardMax(max);setTall(node.scrollHeight>max)}
  measure();const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(measure)
  observer?.observe(node);if(frameNode)observer?.observe(frameNode);if(page)observer?.observe(page);window.addEventListener('resize',measure)
  return()=>{observer?.disconnect();window.removeEventListener('resize',measure)}
 },[scrollable,scrollerNode])
 const resourceWidth=boardWidth>0&&boardWidth<480?RESOURCE_WIDTH_PHONE:RESOURCE_WIDTH
 const wide=scrollable&&boardWidth>0&&(boardWidth-RESOURCE_WIDTH-TRACK_END)/hours.length<HOUR_READABLE
 /* 段の共通部品は子を1つずつ数えて折り返す。まとめて渡された道具はほどいて渡す。 */
 const toolbarItems=isValidElement<{children?:ReactNode}>(toolbar)&&toolbar.type===Fragment?toolbar.props.children:toolbar
 const phoneBoard=boardWidth>0&&boardWidth<480
 const hourWidth=resourceWidth===RESOURCE_WIDTH_PHONE?HOUR_PHONE:HOUR_WIDE
 const gridWidth=resourceWidth+hours.length*hourWidth+TRACK_END
 const labelStep=wide?1:kind==='seats'?Math.max(1,Math.ceil(hours.length/8)):1
 const days=dates?.length?dates:[...new Set(entries.map(e=>dayKey(e.startsAt)))].sort()
 const renderedDays=days.length?days:[jstDate()]
 const hatchRawId=useId()
 const hatchId=`paper-cut-${hatchRawId.replace(/[^A-Za-z0-9_-]/g,'')}`
 const overBooked=(e:ReservationBoardEntry,rows:ReservationBoardEntry[],resource:ReservationBoardResource)=>{if(e.status==='closed')return false;const overlapping=rows.filter(other=>other.id!==e.id&&other.status!=='closed'&&other.resourceIds.includes(resource.id)&&reservationOccupies(other.status,other.holdExpiresAt,now.getTime(),other.departedAt??null)&&Date.parse(other.startsAt)<Date.parse(e.endsAt)&&Date.parse(other.endsAt)>Date.parse(e.startsAt));return reservationOccupies(e.status,e.holdExpiresAt,now.getTime(),e.departedAt??null)&&overlapping.length>=(kind==='seats'?1:Math.max(1,resource.capacity))}
 /* 色の見本は、表に出ている状態だけ（ふつう2〜3個）。全部は「印の見本」の小さな窓で見る。 */
 const shownStates=(()=>{const shown=axis==='month'?entries.filter(e=>dayKey(e.startsAt).startsWith(renderedDays[0].slice(0,7))):[...entries.filter(e=>renderedDays.includes(dayKey(e.startsAt))||axis==='resource'&&carried(e)),...(axis==='resource'?nextDayEntries??[]:[])];const set=new Set<BookingState>(shown.map(e=>reservationBookingState(e)));if(axis==='resource'&&shown.some(e=>e.resourceIds.some(id=>{const resource=resources.find(r=>r.id===id);return resource?overBooked(e,boardDay?shown:shown.filter(other=>dayKey(other.startsAt)===dayKey(e.startsAt)),resource):false})))set.add('attention');return [...set]})()
 const shownDate=renderedDays[0],shownNow=minutesFrom(shownDate,now.toISOString()),/* 日付が変わっても、今の時刻が盤にある間は「今」を見せる。 */todayShown=shownDate===japanDate(now)||shownNow>=24*60&&shownNow<to
 /* 送りの終わりを待つ値を返すと、共通のボタンが保存中の見た目になる。移るだけなので何も返さない。 */
 const moveTo=(minute:number,smooth=true)=>{scroller.current?.scrollTo({left:Math.max(0,(minute-from)/60*hourWidth),behavior:smooth&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches?'smooth':'auto'})}
 const firstAt=entries.length?Math.min(...entries.map(e=>minutesFrom(shownDate,e.startsAt))):from
 const startAt=todayShown?Math.floor((shownNow-90)/30)*30:firstAt-30
 const placed=useRef(''),frame=useRef(0)
 useEffect(()=>()=>cancelAnimationFrame(frame.current),[])
 /* 利用者が動かすまでは、今日は今の1〜2時間前、ほかの日は最初の予約の少し前を見せる。動かした後は、読み直しで表の始まりが変わっても同じ時刻を見せ続ける。 */
 const touched=useRef(''),lastFrom=useRef(from)
 const touch=()=>{touched.current=shownDate}
 useLayoutEffect(()=>{
  if(!wide){placed.current='';touched.current='';lastFrom.current=from;return}
  const key=[shownDate,entries.length>0,from,to].join()
  if(placed.current===key)return
  placed.current=key
  const kept=touched.current===shownDate?(scroller.current?.scrollLeft??0)/hourWidth*60+lastFrom.current:null
  lastFrom.current=from
  const target=kept??startAt
  moveTo(target,false)
  /* 表は切り替えの部品が後から描くので、広がった次の描画でも合わせる。 */
  cancelAnimationFrame(frame.current)
  frame.current=requestAnimationFrame(()=>{frame.current=requestAnimationFrame(()=>moveTo(target,false))})
 })
 const step=(direction:1|-1)=>{const node=scroller.current;touch();if(node)moveTo(from+node.scrollLeft/hourWidth*60+direction*Math.max(1,Math.floor((node.clientWidth-resourceWidth)/hourWidth)-1)*60)}
 const timeNav=wide&&axis==='resource'?<div className={styles.timeNav} role="group" aria-label="見る時間"><Button size="compact" presentation="restaurant" onClick={()=>step(-1)} aria-label="前の時間"><ChevronLeft size={16} aria-hidden="true"/><span>前<span className={styles.timeNavWord}>の時間</span></span></Button>{todayShown?<Button size="compact" presentation="restaurant" onClick={()=>moveTo(startAt)}>今の時刻へ</Button>:null}<Button size="compact" presentation="restaurant" onClick={()=>step(1)} aria-label="後の時間"><span>後<span className={styles.timeNavWord}>の時間</span></span><ChevronRight size={16} aria-hidden="true"/></Button></div>:null
 /* 紙にも、前の夜から続く予約と翌日の明け方の予約を画面と同じに出す。 */
 const printBase=printRows??entries
 const printAround=axis==='resource'?(printAroundEntries??[...entries.filter(carried),...(nextDayEntries??[])]).filter(e=>!printBase.some(row=>row.id===e.id)):[]
 const printNext=printAround.filter(e=>!carried(e)),printBoard=[...printAround.filter(carried),...printBase],printList=[...printBoard,...printNext]
 const launchPrint=(runId:number,rows:ReservationBoardEntry[])=>{
  cancelAnimationFrame(printFrameRef.current)
  printStageRef.current='preparing'
  setPrintSheet({kind:'rows',rows})
  printFrameRef.current=requestAnimationFrame(()=>{
   printFrameRef.current=requestAnimationFrame(()=>{
    if(printRunRef.current!==runId)return
    printStageRef.current='invoked'
    try{window.print()}
    catch{if(printRunRef.current===runId)clearPrintSheet()}
   })
  })
 }
 const print=async()=>{
  if(printLoading)return
  const runId=++printRunRef.current
  cancelAnimationFrame(printFrameRef.current)
  setError('')
  if(!loadPrintEntries){launchPrint(runId,entries);return}
  printStageRef.current='idle';setPrintLoading(true);setPrintSheet(null)
  try{
   const loaded=await loadPrintEntries()
   if(printRunRef.current!==runId)return
   setPrintLoading(false);launchPrint(runId,loaded)
  }catch{
   if(printRunRef.current!==runId)return
   setError('印刷する予約を読み込めませんでした。もう一度試してください。');setPrintLoading(false);clearPrintSheet()
  }
 }
 const drop=async(resourceId:string,date:string,event:DragEvent<HTMLDivElement>)=>{
  event.preventDefault();const entry=drag.current;drag.current=null;if(!entry||!canWrite||busy||!onMove)return
  const rect=event.currentTarget.getBoundingClientRect();if(rect.width<=0||!Number.isFinite(event.clientX))return;const minute=Math.max(from,Math.min(to-30,from+Math.round(((event.clientX-rect.left)/rect.width*(to-from))/30)*30))
  const startsAt=new Date(Date.parse(date+'T00:00:00+09:00')+minute*60000).toISOString()
  const endsAt=new Date(Date.parse(startsAt)+Date.parse(entry.endsAt)-Date.parse(entry.startsAt)).toISOString()
  setError('');try{await onMove(entry.id,entry.kind==='seats'?{kind:'seats',expectedVersion:entry.version,startsAt,endsAt,tableId:resourceId}:{kind:'people',expectedVersion:entry.version,startsAt,staffId:resourceId})}
  catch{setError('移動できませんでした。予約は元のままです。最新の予約を読み込んでください。')}
 }
 const list=(rows:ReservationBoardEntry[],paper=false)=>{
  const dining=columns==='dining'||paper&&kind==='seats',today=columns==='today'&&!paper
  return <DataTable className={diningContentColumns&&dining&&!paper?styles.contentCols:undefined} columnSizing={diningContentColumns&&dining&&!paper?'content':undefined} grid={!paper?{columns:today?'60px 124px 48px 64px 100px 100px'+(actions&&canWrite?' 80px':'')+(menus&&canWrite?' 32px':''):dining?'78px 96px minmax(80px,1fr) 40px 96px 96px 80px 84px'+(actions&&canWrite?' 32px':''):'72px minmax(90px,1fr) 40px 80px 90px 90px'+(actions&&canWrite?' 100px':''),compactColumns:undefined,gap:'6px',padding:today?'7px 16px':'8px 16px',rowHeight:dining?'56px':'50px',headPadding:'10px 16px'}:undefined}><thead><TableHeadRow><Th>時刻</Th>{dining?<Th>予約元</Th>:null}<Th grow={diningContentColumns&&dining}>{today?'名前':'お客さま'}</Th><Th>人数</Th><Th>{dining||today?'卓':'卓・担当'}</Th>{dining?<><Th>コース</Th><Th>注意事項</Th></>:<Th>{today?'経路':'予約元'}</Th>}<Th>状態</Th>{actions&&canWrite&&!paper?<Th>{dining?'':'来店'}</Th>:null}{menus&&canWrite&&!paper?<Th/>:null}</TableHeadRow></thead><tbody>{rows.map(e=><Tr key={e.kind+e.id} selected={selectedId?e.id===selectedId:undefined}>
   <Td>{formatListDateTime ? <span data-list-date-time>{formatListDateTime(e.startsAt)}</span> : paper||renderedDays.length>1||dining?`${dayKey(e.startsAt).slice(5).replace('-','/')} ${hm(e.startsAt)}`:hm(e.startsAt)}</Td>
   {dining?<Td><ReservationSource value={e.source} entryPoint={e.entryPoint} note={e.note}/></Td>:null}
   <Td grow={diningContentColumns&&dining}>{paper?e.customerName:<><>{diningContentColumns&&dining?<RowNameButton title={e.customerName} onClick={()=>onOpen(e.id)}>{e.customerName}</RowNameButton>:<Button presentation="restaurant" variant="text" textTone="ink" size="inline" onClick={()=>onOpen(e.id)}>{e.customerName}</Button>}</>{dining&&e.contactLabel?<span className={styles.contact}>{e.contactLabel}</span>:null}</>}</Td>
   <Td>{e.guestCount}</Td><Td>{e.resourceIds.length?(paper?e.resourceIds.map(id=>resources.find(r=>r.id===id)?.label??e.resourceLabel??id).join('＋'):<TruncatedText value={e.resourceIds.length>1?e.resourceIds.map(id=>resources.find(r=>r.id===id)?.label??id).join('＋'):e.resourceLabel??resources.find(r=>r.id===e.resourceIds[0])?.label??'—'}/>):<StatusBadge tone="warning">未配席</StatusBadge>}</Td>
   {dining?<><Td>{paper?`${e.courseName??'席のみ'}${(e.courseAllergens?.length?e.courseAllergens:e.dining?.courseAllergens)?.length?'（含む：'+(e.courseAllergens?.length?e.courseAllergens:e.dining?.courseAllergens)!.join('・')+'）':''}`:<TruncatedText value={e.courseName??'席のみ'}/>}</Td><Td>{paper?paperAllergySummary(e):<ReservationAllergyNotice notice={resolveBoardEntryAllergyNotice(e)} variant="list" singleLine={diningContentColumns}/>}</Td></>:<Td><ReservationSource value={e.source} entryPoint={e.entryPoint} note={e.note}/></Td>}
   <Td>{paper?(e.holdExpiresAt?'押さえ':e.status==='confirmed'?'予約確定':(e.departedAt?'退店済み':state(e.status))):<BookingStatus state={reservationBookingState(e)}>{e.holdExpiresAt?'押さえ':e.status==='confirmed'?(dining?'予約確定':'予約中'):(e.departedAt?'退店済み':state(e.status))}</BookingStatus>}</Td>{actions&&canWrite&&!paper?<Td>{actions(e)}</Td>:null}{menus&&canWrite&&!paper?<Td>{menus(e)}</Td>:null}
  </Tr>)}</tbody></DataTable>
 }
 const assign=async(entry:ReservationBoardEntry,tableId:string)=>{
  if(!onMove)return
  setError('')
  await onMove(entry.id,{kind:'seats',expectedVersion:entry.version,startsAt:entry.startsAt,endsAt:entry.endsAt,tableId})
 }
 const unassigned=(rows:ReservationBoardEntry[],day?:string)=>{
  const waiting=rows.filter(e=>!e.resourceIds.length)
  if(kind==='people')return waiting.map(e=><Button presentation="restaurant" key={e.id} onClick={()=>onOpen(e.id)}>{`${e.customerName}・未配席`}</Button>)
  return <ReservationUnassigned day={day} entries={waiting} resources={resources} resourceNames={resourceNames} canWrite={canWrite} busy={busy} onOpen={onOpen} loadFreeTables={loadFreeTables} onAssign={loadFreeTables?assign:undefined} paper={paper}/>
 }
 /** 盤の日付から見た時刻。飲食の盤だけ、日をまたいだ時刻に「翌」を付ける。 */
 const dayTime=(date:string,iso:string)=>kind==='seats'&&minutesFrom(date,iso)>=24*60?`翌${Number(hm(iso).slice(0,2))}${hm(iso).slice(2)}`:hm(iso)
 /* 印刷の盤。格子・予約・省略帯は背景ではなく罫線と線画で描き、ブラウザの「背景のグラフィック」が切れていても白黒で読める。 */
 const paperTimeline=(date:string)=>{
  const rows=[...entries.filter(e=>dayKey(e.startsAt)===date||carried(e)),...(renderedDays.length===1?nextDayEntries??[]:[])]
  const dayClosures=(closures??[]).filter(c=>c.startDate<=date&&date>=c.startDate&&date<=c.endDate)
  const visibleResources=resources.filter(r=>r.active||rows.some(e=>e.resourceIds.includes(r.id))||dayClosures.some(c=>c.tableIds.includes(r.id)))
  const allResourceIds=visibleResources.map(r=>r.id)
  const plan=computePaperTimelinePlan({date,entries:rows,closures:dayClosures,breaks,openingHours,defaultFrom:kind==='people'?9*60:17*60,defaultTo:kind==='people'?18*60:23*60})
  const firstPageRows=Math.max(1,Math.min(visibleResources.length,9)),labelRowIndex=Math.floor((firstPageRows-1)/2),labelAtBottom=firstPageRows>1&&firstPageRows%2===0
  const laneHeightPt=visibleResources.length===1&&plan.omitted.length>0?76:51
  return <div key={date} className={styles.paperDay}>
   <svg className={styles.paperDefs} aria-hidden="true"><defs><pattern id={hatchId} width="8.5" height="8.5" patternUnits="userSpaceOnUse"><path d="M-2.125,2.125 L2.125,-2.125 M0,8.5 L8.5,0 M6.375,10.625 L10.625,6.375" stroke="#cfcfcf" strokeWidth="1.1"/></pattern></defs></svg>
   {date===renderedDays[0]?<p className={styles.paperLegend} data-paper-legend>{[['confirmed','確定'],['hold','押さえ・承認待ち'],['cancelled','取消・休み'],['attention','重なり・無断取消']].map(([state,label])=><span key={state}><i data-state={state} aria-hidden="true"/>{label}</span>)}<span>太い縦線＝1時間・細い縦線＝30分</span></p>:null}
   {renderedDays.length>1?<h3 className={styles.paperDate}>{paperDate(date)}{plan.omittedSummary?` ／ ${plan.omittedSummary}`:''}</h3>:null}
   {unassigned(rows,date)}
   <table className={styles.paperBoard} data-board-paper data-kind={kind}>
    <thead><tr><th scope="col" className={styles.paperCorner}>{kind==='seats'?'卓':'担当'}</th><th scope="col" className={styles.paperAxis}><div className={styles.paperTrack}>
     {plan.omitted.length>0?<svg className={styles.paperCutAxisSvg} aria-hidden="true">{plan.omitted.map(band=><g key={band.from}><rect x={`${band.leftPct}%`} y="0" width={`${band.widthPct}%`} height="100%" fill="#ffffff"/><rect x={`${band.leftPct}%`} y="0" width={`${band.widthPct}%`} height="100%" fill={`url(#${hatchId})`}/><line x1={`${band.leftPct}%`} y1="0" x2={`${band.leftPct}%`} y2="100%" stroke="#444444" strokeWidth="1.5" strokeDasharray="3 2"/><line x1={`${band.leftPct+band.widthPct}%`} y1="0" x2={`${band.leftPct+band.widthPct}%`} y2="100%" stroke="#444444" strokeWidth="1.5" strokeDasharray="3 2"/></g>)}</svg>:null}
     {plan.axisMarks.map(mark=><span key={mark.key} className={styles.paperTime} data-edge={mark.align==='start'?'start':mark.align==='end'?'end':undefined} data-long-edge={(mark.align==='start'||mark.align==='end')&&mark.label.length>=6?mark.align:undefined} data-cut-align={mark.align==='before-cut'||mark.align==='after-cut'?mark.align:undefined} style={{left:`${mark.leftPct}%`}}>{mark.label}</span>)}
    </div></th></tr></thead>
    <tbody>{visibleResources.map((resource,rowIndex)=>{
     const {items,laneCount}=collectResourcePaperBoxes({date,kind,resource,allResourceIds,rows,closures:dayClosures,breaks,plan,nowMs:now.getTime(),warningOf:resolveBoardEntryWarningText})
     const cellHeightPt=laneCount>1?6+laneCount*47:laneHeightPt
     const showCutLabel=rowIndex===labelRowIndex
     return <tr key={resource.id}>
      <th scope="row" className={styles.paperResource}><span>{resourceNames?.[resource.id]||resource.label}</span>{kind==='seats'?<small>{`${resource.capacity}名`}</small>:null}{resource.groupLabel?<small>{resource.groupLabel}</small>:null}</th>
      <td className={styles.paperCell} style={{height:`${cellHeightPt}pt`}}><div className={styles.paperTrack}>
       {plan.gridLines.map(line=><i key={line.key} aria-hidden="true" className={styles.paperGrid} data-grid={line.kind} style={{left:`${line.leftPct}%`}}/>)}
       {plan.omitted.map(band=><div key={`cut-${band.from}`} className={styles.paperCut} data-paper-cut data-has-label={showCutLabel||undefined} data-last-row={rowIndex===visibleResources.length-1||undefined} style={{left:`${band.leftPct}%`,width:`${band.widthPct}%`}}>
        <svg className={styles.paperCutSvg} aria-hidden="true"><rect width="100%" height="100%" fill="#ffffff"/><rect width="100%" height="100%" fill={`url(#${hatchId})`}/></svg>
        {showCutLabel?<span className={styles.paperCutLabel} data-paper-cut-label data-anchor={labelAtBottom?'bottom':undefined}><svg className={styles.paperCutLabelBg} aria-hidden="true"><rect width="100%" height="100%" fill="#ffffff"/></svg><span className={styles.paperCutText}>{band.label}<br/>予約なし・省略</span></span>:null}
       </div>)}
       {items.map(box=><div key={box.id} className={styles.paperBooking} data-state={box.state} style={{left:`${box.leftPct}%`,width:`${box.widthPct}%`,...(laneCount>1?{top:`${3+box.lane*47}pt`,bottom:'auto',height:'45pt'}:{})}}>
        <strong><span className={styles.paperCustomer}>{box.title}</span>{box.guestLabel?<span className={styles.paperGuests}>{` ${box.guestLabel}`}</span>:null}</strong>
        <span>{box.timeLabel}{box.statusLabel?`・${box.statusLabel}`:''}</span>
        {box.detailLabel?<span>{box.detailLabel}</span>:null}
        {box.warningLabel?<span data-paper-warning>{`⚠ ${box.warningLabel}`}</span>:null}
       </div>)}
      </div></td></tr>})}</tbody>
   </table></div>
 }
 const timeline=(date:string)=>{
  if(paper)return paperTimeline(date)
  if(kind==='people'&&timeDirection==='vertical')return <ReservationPeopleGrid key={date} breaks={breaks} date={date} entries={entries} resources={resources} slots={slots} canWrite={canWrite} busy={busy} onOpen={onOpen} onMove={onMove} onSlot={onSlot} onError={setError}/>
  const rows=[...entries.filter(e=>dayKey(e.startsAt)===date||carried(e)),...(nextDayEntries??[])]
  const at=(iso:string)=>minutesFrom(date,iso)
  const nowAt=at(now.toISOString()),nowShown=nowAt>=from&&nowAt<to&&(date===japanDate(now)||nowAt>=24*60)
  const spoken=(iso:string)=>`${kind==='seats'&&at(iso)<0?'前日':''}${clock(iso)}`
  const clock=(iso:string)=>dayTime(date,iso)
  const dayHeading=renderedDays.length>1?<h3 className={styles.day}>{date}</h3>:null
  const board=<div className={styles.timeline} key={date} data-wide={wide||undefined} style={wide?{inlineSize:gridWidth}:undefined}>{kind==='seats'?null:dayHeading}
  <div className={styles.timeHead} role="group" aria-label="時間の目盛り">{hours.map((m,i)=><span key={m}>{i%labelStep===0&&to-m>=labelStep*60?hourLabel(m):null}</span>)}{kind==='seats'?<span className={styles.timeEnd}>{hourLabel(to)}</span>:null}{scrollable&&nowShown?<div className={styles.nowHead}><BookingNowLine decorative labelPosition="above" time={hm(now.toISOString())} style={{left:`${(nowAt-from)/(to-from)*100}%`}}/></div>:null}</div>
  {resources.filter(r=>r.active||rows.some(e=>e.resourceIds.includes(r.id))).map(resource=><div className={styles.resource} key={resource.id}><strong title={[resourceNames?.[resource.id]||resource.label,kind==='seats'?`${resource.capacity}名`:null,resource.groupLabel].filter(Boolean).join("・")}>{resourceNames?.[resource.id]||resource.label}{kind==='seats'?<><span className="sr-only">・</span><small className={styles.resourceCapacity}>{`${resource.capacity}名`}</small></>:null}{resource.groupLabel?<small className={styles.resourceGroup}>{resource.groupLabel}</small>:null}</strong><div className={styles.track} data-resource-id={resource.id} style={{backgroundSize:`${100/hours.length}% 100%`}} onDragOver={e=>{if(canWrite&&onMove)e.preventDefault()}} onDrop={e=>void drop(resource.id,date,e)}>
  {canWrite&&!busy?(slots??(onSlot?hours.map(m=>({resourceId:resource.id,startsAt:new Date(Date.parse(date+'T00:00:00+09:00')+m*60000).toISOString(),href:undefined})):[])).filter(s=>s.resourceId===resource.id&&dayKey(s.startsAt)===date).map(s=><div className={styles.emptySlot} data-empty-slot="" key={s.startsAt} style={{left:`${(minutes(s.startsAt)-from)/(to-from)*100}%`,width:`${(slots?30:60)/(to-from)*100}%`}}>{s.href?<Button presentation="restaurant" href={s.href} aria-label={`${resource.label}${kind === 'seats' ? ` ${resource.capacity}名` : ''} ${hm(s.startsAt)}に予約を入れる`}>あき ＋</Button>:<BookingSlot placement="timeline" onClick={()=>onSlot?.(resource.id,s.startsAt)} aria-label={`${resource.label}${kind === 'seats' ? ` ${resource.capacity}名` : ''} ${hm(s.startsAt)}に予約を入れる`}>{slots ? '＋ 空き' : '＋ 予約追加'}</BookingSlot>}</div>):null}
  {rows.filter(e=>e.resourceIds.includes(resource.id)).map(e=>{const left=(at(e.startsAt)-from)/(to-from)*100,width=Math.max(2,(Date.parse(e.endsAt)-Date.parse(e.startsAt))/60000/(to-from)*100);const over=overBooked(e,rows,resource),actualState=reservationBookingState(e);const warning=resolveBoardEntryWarningText(e);const detail=[e.customerName,`${clock(e.startsAt)}〜${clock(e.endsAt)}`,e.courseName??'予約',`${e.guestCount}名`,reservationStatusLabel(e,actualState),e.source==='phone'?'電話':null,over?bookingStateLabels.attention:null,warning?`注意：${warning}`:null].filter(Boolean).join(' ');return <div key={e.id} className={styles.booking} data-compact={width<=4||undefined} style={{left:`${left}%`,width:`${Math.min(width,100-left)}%`}}>
  <BookingBlock placement="timeline" state={over?'attention':reservationBookingState(e)} source={e.source} title={detail} aria-description={[reservationStatusLabel(e,actualState),`${spoken(e.startsAt)}〜${clock(e.endsAt)} ${e.courseName??'予約'} ${e.guestCount}名`,over?bookingStateLabels.attention:null,warning?`注意：${warning}`:null].filter(Boolean).join('。')} draggable={canWrite&&!!onMove&&!busy} onDragStart={()=>{drag.current=e}} onDragEnd={()=>{drag.current=null}} onClick={()=>onOpen(e.id)} aria-label={kind==='people'?`${e.customerName} ${hm(e.startsAt)} ${e.courseName??'予約'}の詳細`:`${e.customerName} ${e.guestCount}名 ${spoken(e.startsAt)} ${(e.departedAt?'退店済み':state(e.status))}`}><BookingCardContent name={e.customerName} time={`${clock(e.startsAt)}〜${clock(e.endsAt)}`} compactStart={kind==='seats'?clock(e.startsAt):undefined} menu={e.courseName??'予約'} source={e.source} sourceNote={e.note} state={actualState} statusLabel={reservationStatusLabel(e,actualState)} attention={over}>{kind==='seats'?<BookingDetail data-booking-guests title={`${e.guestCount}名`}><span data-booking-count data-many={e.guestCount>=10||undefined}>{e.guestCount}</span>{e.guestCount>=10?<Ellipsis data-booking-count-overflow size={8} aria-hidden="true"/>:null}<span data-booking-count-unit>名</span></BookingDetail>:null}{warning?<BookingDetail data-booking-warning title={`⚠ ${warning}`} aria-hidden="true"><span data-booking-warning-text>{`⚠ ${warning}`}</span><TriangleAlert data-booking-warning-mark size={8} aria-hidden="true"/></BookingDetail>:null}</BookingCardContent></BookingBlock></div>})}
  {rows.filter(e=>e.resourceIds.includes(resource.id)&&!['completed','attention','no_show'].includes(reservationBookingState(e))).sort((a,b)=>compareInstant(a.startsAt, b.startsAt)).map((e,i,ordered)=>{const next=ordered[i+1];if(!next)return null;const gap=reservationGapMinutes(e,next);if(gap<15||ordered.some(other=>other.id!==e.id&&other.id!==next.id&&Date.parse(other.startsAt)<Date.parse(next.startsAt)&&Date.parse(other.endsAt)>Date.parse(e.endsAt)))return null;return <BookingGap key={`gap-${e.id}`} minutes={gap} style={{left:`${(at(e.endsAt)-from)/(to-from)*100}%`,width:`${gap/(to-from)*100}%`}}/>})}
  </div></div>)}{nowShown?<div className={styles.nowTrack}><BookingNowLine labelPosition="above" time={hm(now.toISOString())} style={{left:`${(nowAt-from)/(to-from)*100}%`}}/></div>:null}{kind==='seats'?null:unassigned(rows)}</div>
  const grid=scrollable?<div key={date} ref={measureRef} className={styles.scroller} onPointerDown={wide?touch:undefined} onWheel={wide?touch:undefined} onKeyDown={wide?touch:undefined} data-wide={wide||undefined} data-board-scroll="" tabIndex={wide||tall?0:undefined} role={wide||tall?'group':undefined} aria-label={wide||tall?`時間と卓の表。${wide&&tall?'縦と横':wide?'横':'縦'}に動かせます`:undefined} style={{'--tpl-board-resource-w':`${wide?resourceWidth:RESOURCE_WIDTH}px`,maxBlockSize:boardMax||undefined} as CSSProperties}>{board}</div>:board
  // 未配席は、卓の数が多い店でも開いてすぐ気づけるよう先に置く。表とは別の囲みにし、位置を時刻と読み違えないようにする。
  return kind==='seats'?<div key={date}>{dayHeading}{unassigned(rows,date)}{grid}</div>:grid
 }
 const activeFloorTableId=onSelectFloorTable?(selectedFloorTableId??''):localSelectedFloorTableId
 const selectedFloorTable=axis==='floor'?resources.find(r=>r.id===activeFloorTableId)??null:null
 const hasFloorShell=Boolean(onSelectFloorTable||(floors&&floors.length>1))
 const floorBody=floor?<>{kind==='seats'?unassigned(entries.filter(e=>renderedDays.includes(dayKey(e.startsAt))),boardDay||undefined):null}{floors&&floors.length>1?<div className={styles.floorTabs} onClick={onSelectFloorTable?e=>e.stopPropagation():undefined}><SegmentedControl fit="content" size="medium" aria-label="階・エリア" value={floor.id} onChange={id=>{onSelectFloorTable?.('');onFloorChange?.(id)}} options={floors.map(f=>({value:f.id,label:f.name}))}/></div>:null}{kind==='people'?<RestaurantFloorMap floor={floor} labels={resources} tableStates={floorTableStates} selectedId={selectedFloorTable?.id} fitScreen={fitFloorScreen} onClearSelection={onSelectFloorTable?()=>onSelectFloorTable(''):undefined} onSelect={id=>{if(id.startsWith('fixture:')){onSelectFloorTable?.('');return}if(onSelectFloorTable){onSelectFloorTable(id);return}setLocalSelectedFloorTableId(id);const e=entries.find(e=>e.resourceIds.includes(id));if(e)onOpen(e.id)}}/>:<RestaurantFloorViewer view={floorView} onViewChange={setFloorView} statusLegend={floorStatusLegend} floor={floor} labels={resources} tableStates={floorTableStates} selectedId={selectedFloorTable?.id} fitScreen={fitFloorScreen} onClearSelection={onSelectFloorTable?()=>onSelectFloorTable(''):undefined} onSelect={id=>{if(id.startsWith('fixture:')){onSelectFloorTable?.('');return}if(onSelectFloorTable){onSelectFloorTable(id);return}setLocalSelectedFloorTableId(id);const e=entries.find(e=>e.resourceIds.includes(id));if(e)onOpen(e.id)}}/>}{!onSelectFloorTable&&selectedFloorTable?<p className={styles.floorSelected} role="status">{`選択中の卓：${floorTableAccessibleLabel(selectedFloorTable,selectedFloorTable.id)}`}</p>:null}{kind==='seats'?null:unassigned(entries.filter(e=>renderedDays.includes(dayKey(e.startsAt))))}</>:null
 const boardBody = axis==='floor'&&floor ? (hasFloorShell ? <div className={styles.floorArea} onClick={onSelectFloorTable?e=>{if(e.target===e.currentTarget)onSelectFloorTable('')}:undefined}>{floorBody}</div> : floorBody) : axis==='list'||compact ? renderList?.()??list(entries) : axis==='month' ? <ReservationMonth resources={resources} key={onMonthDay ? renderedDays[0].slice(0,7) : undefined} onDayLedger={onMonthDay} month={renderedDays[0].slice(0,7)} entries={entries} onOpen={onOpen} readableNames={monthNamePresentation==='readable'}/> : <>{renderedDays.map(timeline)}</>
 /* 操作が1行の台帳は［印の見方］を操作の行に置き、印の見方だけの行を作らない。 */
 const legendInToolbar=!!singleRowToolbar&&!compact&&axis!=='list'
 /* 確定だけの日は、印を見分ける相手が無いので出さない。全部の見方は「？」で開ける。 */
 const legendNeeded=shownStates.some(state=>state!=='confirmed')
 const basePrintContext=printContext??[...new Set((printRows??entries).map(e=>e.scopeId))].join('・')
 const singleDayPaperSummary=printSheet?.kind==='rows'&&axis==='resource'&&renderedDays.length===1?computePaperTimelinePlan({date:renderedDays[0],entries:printList,closures:(closures??[]).filter(c=>c.startDate<=renderedDays[0]&&renderedDays[0]<=c.endDate),breaks,openingHours,defaultFrom:kind==='people'?9*60:17*60,defaultTo:kind==='people'?18*60:23*60}).omittedSummary:null
 const fullPrintContext=singleDayPaperSummary?(basePrintContext?`${basePrintContext} ／ ${singleDayPaperSummary}`:singleDayPaperSummary):basePrintContext
 const axisOptions=[{value:'resource' as const,label:kind==='people'?'時間×担当':'時間×卓'},...(floor?[{value:'floor' as const,label:'座席表'}]:[]),{value:'list' as const,label:'一覧'},...(hideMonthAxis?[]:[{value:'month' as const,label:'月'}])]
 const printAction=hidePrint?null:<Button size="compact" presentation="restaurant" busyLabel="印刷" doneLabel="印刷" widthReserve="idle" busy={printing} onClick={()=>void print()} title="印刷" aria-label="印刷"><Printer size={16}/><span className={styles.printLabel}>印刷</span></Button>
 const contents = <>
 {singleRowToolbar&&hideAxisSwitch ? <ListToolbarFrame singleRow={!phoneBoard}><ListToolbarRow data-control-row>{toolbarItems}{legendInToolbar?<BookingLegendHelp compact/>:null}<ListToolbarEnd><ListToolbarOptional label="ほかの操作" collapse="overflow">{trailingToolbar}{printAction}</ListToolbarOptional></ListToolbarEnd></ListToolbarRow></ListToolbarFrame> : singleRowToolbar ? <ListToolbarFrame singleRow><ListToolbarRow data-control-row>{toolbar}{!hideAxisSwitch?<SegmentedControl fit="content" size={kind==='seats'?'medium':'small'} equalWidth={kind!=='seats'} aria-label="予約の軸" value={axis} onChange={change} options={axisOptions}/>:null}{legendInToolbar?<BookingLegendHelp compact/>:null}<ListToolbarEnd><ListToolbarOptional label="ほかの操作" collapse="overflow">{trailingToolbar}{printAction}</ListToolbarOptional></ListToolbarEnd></ListToolbarRow></ListToolbarFrame> :  <div className={styles.toolbar} data-control-row>{toolbar}{columns==='today'?<>{!hidePrint?<IconButton title="印刷" aria-label="印刷" onClick={()=>void print()} disabled={printing}><Printer size={16}/></IconButton>:null}<button ref={axisAnchor} type="button" className={styles.axisButton} aria-label={`予約の軸：${axisName[axis]}`} aria-haspopup="menu" aria-expanded={axisMenu} onClick={()=>setAxisMenu(!axisMenu)}>{axisName[axis]}</button><ActionMenu open={axisMenu} anchorRef={axisAnchor} onClose={()=>setAxisMenu(false)} items={(['list','resource',...(floor?['floor']:[]),...(hideMonthAxis?[]:['month'])] as ReservationAxis[]).map(value=>({id:value,label:axisName[value],onSelect:()=>change(value)}))}/></>:!compact&&!hideAxisSwitch?<SegmentedControl fit="content" size={kind==='seats'?'medium':'small'} equalWidth={kind!=='seats'} aria-label="予約の軸" value={axis} onChange={change} options={axisOptions}/>:null}{kind==='seats'?<div className={styles.toolbarEnd}>{trailingToolbar}{columns!=='today'?printAction:null}</div>:<>{trailingToolbar}{columns!=='today'&&!hidePrint?<Button presentation="restaurant" busyLabel="印刷" doneLabel="印刷" widthReserve="idle" busy={printing} onClick={()=>void print()} title="印刷" aria-label="印刷"><Printer size={16}/><span className={styles.printLabel}>印刷</span></Button>:null}</>}{kind==='seats'&&!legend&&!notice&&!compact&&axis!=='list'&&shownStates.length===0?<BookingVisibleLegend dense states={shownStates}/>:null}</div>}
 {legend||(!compact&&axis!=='list'&&axis!=='floor'&&!(kind==='seats'&&shownStates.length===0)&&!(legendInToolbar&&!legendNeeded))||(!floorStatusLegend&&axis==='floor'&&!compact&&!(kind==='seats'&&shownStates.length===0)&&!(legendInToolbar&&!legendNeeded))?<div className={styles.stateLegend}>{legend?<span className={styles.sourceLegend}>{legend}</span>:null}{!compact&&axis!=='list'?<BookingVisibleLegend dense states={shownStates} inline={!!legend} help={!legendInToolbar}/>:null}{timeNav}</div>:timeNav?<div className={styles.stateLegend}>{timeNav}</div>:null}
 {error?<Notice tone="danger">{error}</Notice>:null}{notice&&kind==='seats'&&!legend&&!compact&&axis!=='list'&&shownStates.length===0&&!legendInToolbar?<div className={styles.noticeWithLegend}>{notice}<BookingVisibleLegend dense states={shownStates}/></div>:notice&&legendInToolbar&&!legendNeeded&&!timeNav?<div className={styles.noticeBelowToolbar}>{notice}</div>:notice}
 <div className={styles.screen}><CalendarPeriod period={axis==='month'?renderedDays[0].slice(0,7):axis==='resource'?renderedDays[0]:''} scope={axis} bleed={axis!=='list'}>{renderBody?renderBody(boardBody):boardBody}</CalendarPeriod></div>
 {printSheet?createPortal(<div data-reservation-print data-theme="v8" className={styles.print}>{printSheet.kind==='reload-required'?<p className={styles.printReloadNotice} data-print-reload-notice>この紙には予約を出していません。画面の［印刷］を押すと、全部の予約と最新のアレルギーを読み直して印刷します。</p>:<><h2>{title}（{axisName[axis]}）</h2><p className="text-body">{fullPrintContext}</p><p className="text-body" data-print-period>{axis==='month'?`${Number(renderedDays[0].slice(0,4))}年${Number(renderedDays[0].slice(5,7))}月`:renderedDays.length>1?`${paperDate(renderedDays[0])}〜${paperDate(renderedDays.at(-1)!)}`:paperDate(renderedDays[0])}</p>{axis!=='list'?<ReservationBoard paper kind={kind} entries={printBoard} nextDayEntries={printNext} breaks={breaks} closures={closures} openingHours={openingHours} resources={resources} resourceNames={resourceNames} axis={axis} floor={floor} dates={renderedDays} onOpen={()=>{}} title={title}/>:null}{list(printList,true)}</>}</div>,document.body):null}
 </>
 const props={className:styles.board,'data-kind':kind,'data-columns':columns,'aria-label':title,'data-reservation-board':true,'data-list-skeleton':axis==='list'||compact?true:undefined,'data-print-active':printSheet?'true':undefined,'data-axis':axis}
 return renderBody&&!keepFrame||compact||kind==='people'&&timeDirection==='vertical'?<section {...props}>{contents}</section>:<Card frame="inset" overflow="hidden" {...props}>{contents}</Card>
}
