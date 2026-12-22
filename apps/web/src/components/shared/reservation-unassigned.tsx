'use client'
import {useEffect,useRef,useState} from 'react'
import {ChevronDown} from 'lucide-react'
import {withHonorific,type ReservationBoardEntry} from '@line-crm/shared'
import {formatDate} from '@/lib/format'
import ActionMenu,{type ActionMenuItem} from './action-menu'
import {classifyApiFailure,describeApiFailure,isSaveConflict} from './api-error-message'
import Button from './button'
import {ReservationSource} from './booking-presentation'
import {reservationBookingState,reservationStatusLabel} from './booking-state'
import Notice from './notice'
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
const range=(entry:ReservationBoardEntry)=>`${hm(entry.startsAt)}〜${hm(entry.endsAt)}`
const settled=(entry:ReservationBoardEntry)=>Boolean(entry.departedAt||entry.holdExpiresAt||['no_show','cancelled'].includes(entry.status))
/** 決められなかった理由。結果が分からないときは「元のまま」と言い切らない。 */
function unassignedFailure(error:unknown):string{
 if(isSaveConflict(error,'availability_conflict'))return 'その卓を使うと、ほかの卓が決まっていない予約が入れなくなります。別の卓を選んでください。'
 if(isSaveConflict(error,'table_conflict'))return 'その卓には先に別の予約が入りました。空いている卓を選び直してください。'
 if(isSaveConflict(error))return '卓を決められませんでした。予約か卓の内容が変わっています。最新の予約を確かめて、選び直してください。'
 if(classifyApiFailure(error)==='forbidden')return describeApiFailure(error,'保存')
 return '卓が決まったか確認できませんでした。最新の予約を確かめてください。'
}

function UnassignedRow({entry,canWrite,busy,tableName,onOpen,loadFreeTables,onAssign,onFailure}:{
 onFailure:(message:string)=>void
 entry:ReservationBoardEntry;canWrite:boolean;busy:boolean;tableName:(id:string)=>string|undefined;onOpen:(id:string)=>void
 loadFreeTables?:(entry:ReservationBoardEntry)=>Promise<ReservationFreeTable[]>;onAssign?:(entry:ReservationBoardEntry,tableId:string)=>Promise<void>
}){
 const [open,setOpen]=useState(false),[load,setLoad]=useState<Load>({state:'failed'}),[reading,setReading]=useState(false),[saving,setSaving]=useState(false)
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
  setSaving(true);onFailure('')
  try{await onAssign(entry,table.id);notifyToast(`${name}の卓を ${label(table)} に決めました`,{tone:'success'})}
  catch(error){onFailure(`${name}：${unassignedFailure(error)}`)}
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
 </li>
}

/** 卓が決まっていない予約。予約ごとに、その場で空いている卓を選べる。 */
export default function ReservationUnassigned({entries,resources,resourceNames,paper=false,...row}:{
 /** 紙では全件を出し、押すものを出さない。 */
 paper?:boolean
 entries:ReservationBoardEntry[];resources:Array<{id:string;label:string}>;resourceNames?:Record<string,string>
 canWrite:boolean;busy:boolean;onOpen:(id:string)=>void
 loadFreeTables?:(entry:ReservationBoardEntry)=>Promise<ReservationFreeTable[]>;onAssign?:(entry:ReservationBoardEntry,tableId:string)=>Promise<void>
}){
 const [all,setAll]=useState(false),[failure,setFailure]=useState('')
 if(!entries.length)return null
 const sorted=[...entries].sort((a,b)=>Number(settled(a))-Number(settled(b))||a.startsAt.localeCompare(b.startsAt)),waiting=sorted.filter(entry=>!settled(entry)).length
 const shown=all||paper?sorted:sorted.slice(0,SHOWN)
 return <section className={styles.panel} data-waiting={waiting>0||undefined} aria-label="未配席の予約">
  <h3 className={styles.heading}>卓が決まっていない予約（未配席）{' '}{waiting?<span className={styles.total}>{`${waiting}件`}</span>:null}</h3>
  {failure?<div className={styles.failure}><Notice tone="danger" role="alert">{failure}</Notice></div>:null}
  <ul className={styles.rows}>{shown.map(entry=><UnassignedRow key={entry.id} onFailure={setFailure} entry={entry} tableName={id=>resourceNames?.[id]||resources.find(resource=>resource.id===id)?.label} {...row}/>)}</ul>
  {sorted.length>SHOWN&&!paper?<div className={styles.more}><Button variant="text" size="inline" aria-expanded={all} onClick={()=>setAll(!all)}>{all?'3件だけ見る':`ほか${sorted.length-SHOWN}件を見る`}</Button></div>:null}
 </section>
}
