'use client'
import { compareInstant } from '@/lib/instant-order'
import {useEffect,useRef,useState} from 'react'
import {ChevronDown} from 'lucide-react'
import {withHonorific,type ReservationBoardEntry} from '@line-crm/shared'
import {formatDate} from '@/lib/format'
import ActionMenu,{type ActionMenuItem} from './action-menu'
import {classifyApiFailure,describeApiFailure,isSaveConflict} from './api-error-message'
import Button from './button'
import {ReservationSource} from './booking-presentation'
import {reservationBookingState,reservationStatusLabel} from './booking-state'
import StatusBadge from './status-badge'
import {notifyToast} from './toast'
import TruncatedText from './truncated-text'
import {usePermissionLockReason} from './use-permission-lock-reason'
import styles from './reservation-unassigned.module.css'

/** その予約の時間と人数で使える卓。並びは、人数に近い小さな卓から。 */
export type ReservationFreeTable={id:string;label:string;maxCapacity:number;tableIds?:string[]}
type Load={state:'failed'}|{state:'ready';tables:ReservationFreeTable[]}
const SHOWN=3
const hm=(iso:string)=>formatDate(iso,{style:'time'})
/** 盤の日付の翌日の時刻は「翌0:30」と書く（盤の目盛りと同じ）。 */
const clock=(iso:string,day?:string)=>{const time=hm(iso);return day&&Date.parse(iso)>=Date.parse(`${day}T00:00:00+09:00`)+86_400_000?`翌${Number(time.slice(0,2))}${time.slice(2)}`:time}
const rangeOf=(entry:ReservationBoardEntry,day?:string)=>`${clock(entry.startsAt,day)}〜${clock(entry.endsAt,day)}`
const settled=(entry:ReservationBoardEntry)=>Boolean(entry.departedAt||entry.holdExpiresAt||['no_show','cancelled'].includes(entry.status))
/** 決められなかった理由。結果が分からないときは「元のまま」と言い切らない。 */
function unassignedFailure(error:unknown):string{
 if(isSaveConflict(error,'availability_conflict'))return 'その卓を使うと、ほかの卓が決まっていない予約が入れなくなります。別の卓を選んでください。'
 if(isSaveConflict(error,'table_conflict'))return 'その卓には先に別の予約が入りました。空いている卓を選び直してください。'
 if(isSaveConflict(error))return '卓を決められませんでした。予約か卓の内容が変わっています。最新の予約を確かめて、選び直してください。'
 if(classifyApiFailure(error)==='forbidden')return describeApiFailure(error,'保存')
 return '卓が決まったか確認できませんでした。最新の予約を確かめてください。'
}

function UnassignedRow({entry,day,canWrite,busy,tableName,onOpen,loadFreeTables,onAssign}:{
 day?:string;entry:ReservationBoardEntry;canWrite:boolean;busy:boolean;tableName:(id:string)=>string|undefined;onOpen:(id:string)=>void
 loadFreeTables?:(entry:ReservationBoardEntry)=>Promise<ReservationFreeTable[]>;onAssign?:(entry:ReservationBoardEntry,tableId:string)=>Promise<void>
}){
 const range=(value:ReservationBoardEntry)=>rangeOf(value,day)
 const [open,setOpen]=useState(false),[load,setLoad]=useState<Load>({state:'failed'}),[reading,setReading]=useState(false),[saving,setSaving]=useState(false),[failure,setFailure]=useState('')
 const anchor=useRef<HTMLButtonElement>(null),request=useRef(0)
 const locked=usePermissionLockReason(canWrite,'feature')
 useEffect(()=>()=>{request.current+=1},[])
 const name=withHonorific(entry.customerName)
 const label=(table:ReservationFreeTable)=>(table.tableIds?.length?table.tableIds:[table.id]).map(id=>tableName(id)).filter(Boolean).join('＋')||table.label
 const read=async()=>{
  if(!loadFreeTables)return
  const ticket=++request.current
  /* 調べ終わってから開く。開いた時に選べる項目があるので、キーボードでもすぐ選べる。 */
  setReading(true)
  let next:Load={state:'failed'}
  try{next={state:'ready',tables:await loadFreeTables(entry)}}catch{/* 一覧の中で知らせて、調べ直せるようにする。 */}
  if(ticket!==request.current)return
  setLoad(next);setReading(false);setOpen(true)
 }
 const assign=async(table:ReservationFreeTable)=>{
  if(!onAssign||saving)return
  setSaving(true);setFailure('')
  try{await onAssign(entry,table.id);notifyToast(`${name}の卓を ${label(table)} に決めました`,{tone:'success'})}
  catch(error){setFailure(unassignedFailure(error))}
  finally{setSaving(false)}
 }
 const items:ActionMenuItem[]=load.state==='failed'?[{id:'failed',label:'空いている卓を読み込めませんでした',icon:null,disabled:true},{id:'retry',label:'もう一度調べる',icon:null,onSelect:()=>{window.setTimeout(()=>void read())}}]
  :load.tables.length?load.tables.map((table,index)=>({id:table.id,label:label(table),icon:null,emphasis:index===0,count:index===0?`おすすめ・${table.maxCapacity}名まで`:`${table.maxCapacity}名まで`,onSelect:()=>void assign(table)}))
  :[{id:'none',label:'この時間に空いている卓がありません',icon:null,disabled:true},{id:'detail',label:'予約の内容を見る',icon:null,onSelect:()=>onOpen(entry.id)}]
 return <li className={styles.row}>
  <span className={styles.time}>{range(entry)}</span>
  <span className={styles.count}>{`${entry.guestCount}名`}</span>
  <span className={styles.guest}><Button presentation="restaurant" variant="text" textTone="ink" size="inline" aria-label={`${entry.customerName}・${range(entry)}・${entry.guestCount}名`} onClick={()=>onOpen(entry.id)}><TruncatedText value={name}/></Button></span>
  <span className={styles.facts}>{entry.status==='pending'&&!entry.holdExpiresAt?<StatusBadge size="compact" tone="caution">承認待ち</StatusBadge>:null}<span className={styles.source}><ReservationSource value={entry.source} entryPoint={entry.entryPoint}/></span></span>
  <span className={styles.action}>{settled(entry)?<span className={styles.settled}>{entry.holdExpiresAt?'仮押さえ':reservationStatusLabel(entry,reservationBookingState(entry))}</span>
   :loadFreeTables&&onAssign?<><Button ref={anchor} aria-haspopup="menu" aria-expanded={open} aria-label={`${name}の卓を決める`} lockedReason={locked} disabled={busy||!canWrite&&!locked} busy={saving||reading} busyLabel={saving?'決めています…':'調べています…'} widthReserve="idle" onClick={()=>open?setOpen(false):void read()}>卓を決める<ChevronDown size={16} aria-hidden="true"/></Button>
    <ActionMenu open={open} onClose={()=>setOpen(false)} anchorRef={anchor} ariaLabel={`${range(entry)}に空いている卓`} choiceHeading={`${range(entry)}に空いている卓`} items={items}/></>:null}</span>
  {failure?<p className={styles.failure} role="alert">{failure}</p>:null}
 </li>
}

/** 卓が決まっていない予約。予約ごとに、その場で空いている卓を選べる。 */
export default function ReservationUnassigned({entries,resources,resourceNames,paper=false,...row}:{
 /** 紙では全件を出し、押すものを出さない。 */
 paper?:boolean
 /** 盤の日付。翌日の予約の時刻に「翌」を付ける。 */
 day?:string
 entries:ReservationBoardEntry[];resources:Array<{id:string;label:string}>;resourceNames?:Record<string,string>
 canWrite:boolean;busy:boolean;onOpen:(id:string)=>void
 loadFreeTables?:(entry:ReservationBoardEntry)=>Promise<ReservationFreeTable[]>;onAssign?:(entry:ReservationBoardEntry,tableId:string)=>Promise<void>
}){
 const [all,setAll]=useState(false)
 if(!entries.length)return null
 const sorted=[...entries].sort((a,b)=>Number(settled(a))-Number(settled(b))||compareInstant(a.startsAt, b.startsAt)),waiting=sorted.filter(entry=>!settled(entry)).length
 const shown=all||paper?sorted:sorted.slice(0,SHOWN)
 return <section className={styles.panel} aria-label="未配席の予約">
  <h3 className={styles.heading}>卓が決まっていない予約（未配席）{' '}{waiting?<><span className={styles.total}>{`${waiting}件`}</span>{' '}<StatusBadge size="compact" tone="caution">要確認</StatusBadge></>:null}</h3>
  <ul className={styles.rows}>{shown.map(entry=><UnassignedRow key={entry.id} entry={entry} tableName={id=>resourceNames?.[id]||resources.find(resource=>resource.id===id)?.label} {...row}/>)}</ul>
  {sorted.length>SHOWN&&!paper?<div className={styles.more}><Button variant="text" size="inline" aria-expanded={all} onClick={()=>setAll(!all)}>{all?'閉じる':`ほか${sorted.length-SHOWN}件を見る`}</Button></div>:null}
 </section>
}
