'use client'
import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ArrowDown,ArrowUp,Cigarette,CigaretteOff,Footprints,GripVertical,Minus,Plus,Save,Scan} from 'lucide-react'
import {type RestaurantFloor,type ReservationBoardResource} from '@line-crm/shared'
import {reservationBoardApi} from '@/lib/api/helpers/reservation-board'
import {restaurantTestApi} from '@/lib/restaurant-test-api'
import {useUnsavedGuard} from '@/lib/use-unsaved-guard'
import {UnsavedLeaveDialog} from '@/lib/unsaved-leave-dialog'
import Notice from './notice'
import Dialog from './dialog'
import Button from './button'
import {Field} from './form-controls'
import {TextField} from './text-field'
import RestaurantFloorMap from './restaurant-floor-map'
import {DEFAULT_FLOOR_FRAME,floorFocusView,moveFloorFocus,wholeFloorFocus,type FloorFocus} from './restaurant-floor-viewport'
import {SaveErrorField,SaveErrorScope,useSaveFormErrors} from './save-form-errors'
import EntitySelect from './entity-select'
import styles from './restaurant-floor-editor.module.css'

import {planFloorTables} from './restaurant-floor-placement'
import {refreshFloorDraft} from './restaurant-floor-refresh'
function DuplicateTableMark({capacity,minCapacity=1,smokingPolicy,shoesAllowed}:{capacity:number;minCapacity?:number;smokingPolicy?:string;shoesAllowed?:boolean}){
 return <div className={styles.duplicateTableMark}><span className={styles.duplicateChairLeft}/><div className={styles.duplicateTableFace}><span>{minCapacity}〜{capacity}名</span><div className={styles.duplicateMarks}><span className={smokingPolicy==='smoking'?styles.allowedMark:styles.prohibitedMark}>{smokingPolicy==='smoking'?<Cigarette size={17}/>:<CigaretteOff size={17}/>}</span><span className={shoesAllowed===false?styles.prohibitedMark:styles.allowedMark}><Footprints size={17}/></span></div></div><span className={styles.duplicateChairRight}/></div>
}
export default function RestaurantFloorEditor({accountId,storeId,resources,canEdit,onSelect,onFloorSwitch,onCreate,refreshKey,onCreated,onFloorsChange,selectedId,duplicateRequest,existingCodes=[]}:{accountId:string;storeId:string;resources:(ReservationBoardResource & {code?:string})[];canEdit:boolean;onSelect:(id:string)=>void;/** 別の階・エリアの図へ切り替えた時。 */onFloorSwitch?:()=>void;onCreate?:(floorId:string)=>void;refreshKey?:string;onCreated?:()=>Promise<void>;onFloorsChange?:(floors:RestaurantFloor[])=>void;selectedId?:string;duplicateRequest?:number;existingCodes?:string[]}){
 const [floors,setFloors]=useState<RestaurantFloor[]>([]),[draft,setDraft]=useState<RestaurantFloor|null>(null),[selected,setSelected]=useState(''),[error,setError]=useState(''),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[refreshPending,setRefreshPending]=useState(false)
 const [zoom,setZoom]=useState(100),[focus,setFocus]=useState<FloorFocus|null>(null),[frameElement,setFrameElement]=useState<HTMLDivElement|null>(null),[frameSize,setFrameSize]=useState(DEFAULT_FLOOR_FRAME),[modal,setModal]=useState<'add'|'duplicate'|'delete'|null>(null),[newName,setNewName]=useState('')
 const [count,setCount]=useState(1),[source,setSource]=useState(''),[targetFloor,setTargetFloor]=useState('')
 const [orderOpen,setOrderOpen]=useState(false),[orderedIds,setOrderedIds]=useState<string[]>([]),[orderError,setOrderError]=useState('')
 const draggedFloor=useRef('')
 const saveErrors=useSaveFormErrors()
 const observed=useRef(''),latest=useRef(0)
 const currentFloor=useRef({draft,floors});currentFloor.current={draft,floors}
 const [refreshConflict,setRefreshConflict]=useState(false)
 const resourceKey=JSON.stringify([refreshKey??'',resources.map(r=>r.id).sort()])
 const load=useCallback(async(preserveChanges=false)=>{
  const ticket=++latest.current,requested=observed.current
  setLoading(true);setError('')
  try{
   const result=await reservationBoardApi.floors(accountId,storeId)
   if(!Array.isArray(result.data))throw Error('invalid floor')
   if(ticket!==latest.current)return
   if(observed.current!==requested){setRefreshPending(true);return}
   const current=currentFloor.current
   const incoming=result.data.find(f=>f.id===current.draft?.id)??result.data[0]??null
   const base=current.floors.find(f=>f.id===current.draft?.id)
   const merged=preserveChanges&&base&&current.draft&&incoming?.id===base.id
    ?refreshFloorDraft(base,current.draft,incoming):null
   const floor=merged?.draft??incoming
   setFloors(result.data.map(f=>f.id===merged?.baseline.id?merged.baseline:f))
   onFloorsChange?.(result.data)
   setDraft(floor);setRefreshConflict(merged?.conflict??false)
   setSelected(id=>id.startsWith('fixture:')||floor?.tables.some(t=>t.id===id)?id:'')
   // 読み込んだ階と卓が表示中と同じなら、今見ている所と倍率を保つ。
   const sameTables=preserveChanges&&!!floor&&floor.id===current.draft?.id&&JSON.stringify(floor.tables.map(t=>t.id).sort())===JSON.stringify(current.draft.tables.map(t=>t.id).sort())
   if(!sameTables){setFocus(floor?wholeFloorFocus(floor):null);setZoom(100)}
   setRefreshPending(false)
  }catch{if(ticket===latest.current)setError('座席図を読み込めませんでした。')}
  finally{if(ticket===latest.current)setLoading(false)}
 },[accountId,storeId,onFloorsChange])
 useEffect(()=>{observed.current=resourceKey;setFloors([]);setDraft(null);setSelected('');setZoom(100);setFocus(null);void load();return()=>{latest.current++}},[accountId,storeId]) // eslint-disable-line react-hooks/exhaustive-deps
 const dirty=!!draft&&JSON.stringify(draft)!==JSON.stringify(floors.find(f=>f.id===draft.id))
 // 読み直しで待たせるのは、残す配置の変更があるときだけ。変更が無い読み込み中は左メニュー・戻る・再読込を止めない。
 const guard=useUnsavedGuard({dirty,busy:busy||(loading&&dirty)})
 useEffect(()=>{if(observed.current!==resourceKey){observed.current=resourceKey;setRefreshPending(true)}},[resourceKey])
 useEffect(()=>{if(refreshPending&&!busy&&!loading){setRefreshPending(false);void load(true)}},[refreshPending,busy,loading,load])
 const save=async()=>{if(!draft||!canEdit||busy)return;const ticket=latest.current;setBusy(true);setError('');try{await reservationBoardApi.saveFloor(accountId,{...draft,expectedVersion:draft.version});if(ticket!==latest.current)return;const next={...draft,version:draft.version+1};const nextFloors=floors.map(f=>f.id===next.id?next:f);setDraft(next);setFloors(nextFloors);onFloorsChange?.(nextFloors)}catch(cause){saveErrors.capture(cause);setError('保存できませんでした。版が変わった場合は、入力を控えて最新の座席図を読み込んでください。')}finally{setBusy(false)}}
 const addFloor=async()=>{if(!canEdit||busy)return;if(!newName.trim()){setError('階・エリアの名前を入れてください。');return}setBusy(true);setError('');try{await reservationBoardApi.createFloor(accountId,storeId,newName.trim(),'floor',null);setNewName('');setModal(null);await load()}catch{setError('階・エリアを追加できませんでした。名前と権限を確認してください。')}finally{setBusy(false)}}
 const moveFloor=(id:string,target:number)=>setOrderedIds(ids=>{const from=ids.indexOf(id);if(from<0||target<0||target>=ids.length||from===target)return ids;const next=[...ids];next.splice(from,1);next.splice(target,0,id);return next})
 const saveOrder=async()=>{if(busy)return;setBusy(true);setOrderError('');try{await reservationBoardApi.reorderFloors(accountId,storeId,orderedIds,floors.map(f=>f.id));setOrderOpen(false);await load()}catch{setOrderError('並び順を保存できませんでした。最新のタブを読み込んでからやり直してください。')}finally{setBusy(false)}}
 const deleteFloor=async()=>{if(!draft||busy||!canEdit)return;setBusy(true);setError('');try{await reservationBoardApi.deleteFloor(accountId,draft.id,storeId,draft.version);setModal(null);setDraft(null);setSelected('');await load()}catch{setError('階・エリアを削除できませんでした。卓や子エリアが残っていないか確認し、最新の座席図を読み込んでください。')}finally{setBusy(false)}}
 const createMany=async()=>{
  if(!draft||!canEdit||busy||!count)return
  const sourceFloor=floors.find(f=>f.tables.some(t=>t.id===source))
  const original=sourceFloor?.tables.find(t=>t.id===source)
  const destination=floors.find(f=>f.id===targetFloor)??sourceFloor??draft
  if(!original){setError('複製する卓を選び直してください。');return}
  if(destination.tables.length+count>200){setError('1つの階・エリアに置ける卓は200卓までです。');return}
  const spots=planFloorTables(destination,count,original.width,original.height)
  if(!spots){setError('この階には配置できません。作成する数を減らしてください。');return}
  setBusy(true);setError('')
  const createdIds:string[]=[]
  let created=0,failed=false
  let resultError=''
  try{
   if(spots.width!==destination.width||spots.height!==destination.height)await reservationBoardApi.saveFloor(accountId,{...destination,width:spots.width,height:spots.height,expectedVersion:destination.version})
   const used=new Set(existingCodes),usedNames=new Set(resources.map(r=>r.label))
   const sourceLabel=resources.find(r=>r.id===original.id)?.label??'卓'
   let nextNo=1
   let copyNo=1
   for(const spot of spots.tables){
    while(used.has(String(nextNo)))nextNo++
    const code=String(nextNo++)
    while(usedNames.has(`${sourceLabel}（コピー${copyNo}）`))copyNo++
    const label=`${sourceLabel}（コピー${copyNo++}）`
    used.add(code)
    usedNames.add(label)
    const result=await restaurantTestApi.createTable(accountId,{storeId,floorId:destination.id,code,label,seatType:original.seatType??'table',seatDetailType:original.seatDetailType??original.seatType??'table',minCapacity:original.minCapacity??1,maxCapacity:original.maxCapacity??2,floorX:spot.x,floorY:spot.y,shape:original.shape,width:original.width,height:original.height,rotation:original.rotation,smokingPolicy:original.smokingPolicy??'non_smoking',partition:original.partition??'open',shoesAllowed:original.shoesAllowed??true,visibleOnMap:original.visibleOnMap??true,chairArrangement:original.chairArrangement??'both',chairSide:original.chairSide??null,isActive:false}) as {data?:{id?:string}}
    if(result.data?.id)createdIds.push(result.data.id)
    created++
   }
  }catch{failed=true}
  if(failed){
   let removed=0
   for(const id of createdIds.reverse()){try{await restaurantTestApi.deleteTable(accountId,id);removed++}catch{/* the remaining count is shown below */}}
   resultError=created>removed?`${created-removed}卓が残りました。作成結果を座席図で確認してください。`:'卓を作成できませんでした。入力と配置を確認してください。'
  }else setModal(null)
  try{await onCreated?.();await load(true)}catch{resultError=resultError||'座席図を読み直せませんでした。再読み込みしてください。'}
  if(resultError)setError(resultError)
  setBusy(false)
 }

 // 選んだ卓を画面側が持つ時は、切り替えを確かめている間も元の卓の印を残す。
 const shownSelected=selectedId??selected
 const selectedTable=draft?.tables.find(t=>t.id===shownSelected)
 const duplicateSource=floors.flatMap(f=>f.tables).find(t=>t.id===source)
 const duplicateLabel=resources.find(r=>r.id===source)?.label??'卓'
 const openModal=(name:'add'|'duplicate'|'delete')=>{setOrderOpen(false);setError('');setModal(name);setSource(selectedTable?.id??draft?.tables[0]?.id??'');setTargetFloor(draft?.id??'');setCount(1)}
 const childAreas=draft?floors.filter(f=>f.parentFloorId===draft.id):[]
 const lastFloor=!!draft&&draft.kind!=='area'&&floors.filter(f=>f.kind!=='area').length<=1
 const deleteReason=draft?.tables.length?`${draft.tables.length}卓が残っています。卓を別の階・エリアへ移すか削除してください。`:childAreas.length?`${childAreas.length}件のエリアが残っています。先にエリアを削除してください。`:lastFloor?'最後の階は削除できません。先に別の階を追加してください。':null
 useEffect(()=>{if(duplicateRequest){openModal('duplicate');if(selectedId){setSource(selectedId);const selectedFloor=floors.find(f=>f.tables.some(t=>t.id===selectedId));if(selectedFloor)setTargetFloor(selectedFloor.id)}}},[duplicateRequest]) // eslint-disable-line react-hooks/exhaustive-deps
 const shownFocus=draft?focus??wholeFloorFocus(draft):null
 const view=shownFocus?floorFocusView(shownFocus,zoom,frameSize):null
 const panBy=(dx:number,dy:number)=>{if(draft)setFocus(current=>moveFloorFocus(current??wholeFloorFocus(draft),zoom,frameSize,draft,dx,dy))}
 const changeZoom=(step:number)=>{if(!draft)return;const next=Math.min(250,Math.max(50,zoom+step));setFocus(current=>moveFloorFocus(current??wholeFloorFocus(draft),next,frameSize,draft,0,0));setZoom(next)}
 useLayoutEffect(()=>{
  if(!frameElement)return
  const measure=()=>{const width=frameElement.clientWidth,height=frameElement.clientHeight;if(width>0&&height>0)setFrameSize(old=>old.width===width&&old.height===height?old:{width,height})}
  measure()
  const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(measure)
  observer?.observe(frameElement)
  return()=>observer?.disconnect()
 },[frameElement])
 // 図が動く時だけページの送りを止める。React の onWheel では止められないため直接受け取る。
 const wheelAction=useRef<(event:WheelEvent)=>void>(()=>{})
 wheelAction.current=event=>{
  if(!draft||!shownFocus||!view)return
  if(event.ctrlKey||event.metaKey){event.preventDefault();changeZoom(event.deltaY<0?10:-10);return}
  const unit=view.width/frameSize.width,sideways=event.shiftKey&&!event.deltaX
  const next=moveFloorFocus(shownFocus,zoom,frameSize,draft,-(sideways?event.deltaY:event.deltaX)*unit,-(sideways?0:event.deltaY)*unit)
  if(Math.abs(next.cx-view.cx)<0.01&&Math.abs(next.cy-view.cy)<0.01)return
  event.preventDefault();setFocus(next)
 }
 useEffect(()=>{
  if(!frameElement)return
  const wheel=(event:WheelEvent)=>wheelAction.current(event)
  frameElement.addEventListener('wheel',wheel,{passive:false})
  return()=>frameElement.removeEventListener('wheel',wheel)
 },[frameElement])
 return <SaveErrorScope errors={saveErrors}><div className={styles.editor}>
  {loading?<p className={styles.note} role="status">座席図を読み込み中です。</p>:null}
  {refreshConflict&&dirty?<Notice tone="warn" className="mb-3">卓の情報が変わりました。配置の変更は残しています。<Button type="button" variant="text" size="inline" onClick={()=>guard.guarded(()=>void load())}>最新の座席図を読み込む</Button></Notice>:null}
  {error&&modal!=='add'?<Notice tone="danger" className="mb-3">{error}<Button type="button" variant="text" size="inline" onClick={()=>guard.guarded(()=>void load())}>もう一度読み込む</Button></Notice>:null}
  {draft?<><div className={styles.top}><div className={styles.tabs} role="tablist" aria-label="階・エリア">{floors.map(f=><button type="button" role="tab" aria-selected={f.id===draft.id} key={f.id} className={f.id===draft.id?styles.activeTab:''} onClick={()=>guard.guarded(()=>{setDraft(f);setFocus(wholeFloorFocus(f));setSelected('');setZoom(100);if(f.id!==draft.id)onFloorSwitch?.()}, 'switch')}>{f.name}</button>)}</div>{canEdit?<button type="button" className={styles.reorderButton} disabled={busy||loading||floors.length<2} onClick={()=>guard.guarded(()=>{setOrderedIds(floors.map(f=>f.id));setOrderError('');setModal(null);setOrderOpen(true)})}><span aria-hidden="true">⇅</span>並び替え</button>:null}</div>
   {canEdit?<div className={styles.actionLine}><div className={styles.createActions}><Button type="button" variant="primary" data-guide-anchor="tables.create" disabled={busy||loading} onClick={()=>onCreate?.(draft.id)}><Plus size={16}/>卓を作る</Button><Button type="button" variant="secondary" disabled={busy||loading} onClick={()=>openModal('add')}><Plus size={16}/>階・エリアを追加</Button></div><Button type="button" variant="text" textTone="danger" disabled={busy||loading} onClick={()=>guard.guarded(()=>openModal('delete'))}>この階・エリアを削除する</Button></div>:null}
   <div className={styles.mapFrame} ref={setFrameElement}>
    <SaveErrorField names={['tables']}><RestaurantFloorMap floor={{...draft,tables:draft.tables.filter(t=>resources.some(r=>r.id===t.id))}} labels={resources} viewport={view?`${view.x} ${view.y} ${view.width} ${view.height}`:undefined} frameWidth={frameSize.width} canEdit={canEdit&&!busy&&!loading} penTableStyle selectedId={shownSelected} onSelect={id=>{if(selectedId===undefined)setSelected(id);if(!id.startsWith('fixture:'))onSelect(id)}} onChange={tables=>setDraft({...draft,tables})} onFloorChange={setDraft} onPan={panBy}/></SaveErrorField>
    <button type="button" className={styles.fullView} onClick={()=>{setFocus(wholeFloorFocus(draft));setZoom(100)}}><Scan size={14} aria-hidden="true"/>全体表示</button>
    <div className={styles.zoom}><button type="button" aria-label="縮小" onClick={()=>changeZoom(-10)}><Minus size={15}/></button><span>{zoom}%</span><button type="button" aria-label="拡大" onClick={()=>changeZoom(10)}><Plus size={15}/></button></div>
   </div>{canEdit?<div className={styles.saveRow}><span className={styles.saveStatus} role="status">{dirty?'未保存の変更があります':'保存済み'}</span><Button type="button" variant="primary" disabled={!dirty||busy||loading} onClick={()=>void save()}><Save size={16} aria-hidden="true"/>保存</Button></div>:null}
  </>:null}
  <Dialog confirmVariant={modal==='delete'?'danger':undefined} open={modal!==null} contentLayout="form" designWidth={modal==='duplicate'?720:modal==='delete'?480:560} title={modal==='add'?'階・エリアを追加':modal==='delete'?'階・エリアを削除する':`${duplicateLabel}を複製`} busy={busy} onCancel={()=>setModal(null)}
   confirmLabel={modal==='add'?'階・エリアを追加':modal==='delete'?'削除する':`${count}卓を複製する`} confirmDisabled={busy||modal==='delete'&&!!deleteReason} onConfirm={()=>void(modal==='add'?addFloor():modal==='delete'?deleteFloor():createMany())}>
   <div className={styles.dialogBody} data-floor-dialog={modal}>
   {modal==='add'?<>
    <Field label="階・エリアの名前" required><TextField value={newName} onChange={e=>setNewName(e.target.value)} placeholder="例：1階、テラス" maxLength={80}/></Field>
    {error?<Notice tone="danger">{error}</Notice>:null}
   </>:modal==='delete'?<><p>「{draft?.name}」を座席図の一覧から削除します。操作履歴は残ります。</p>{deleteReason?<p className={styles.deleteReason} role="alert">{deleteReason}</p>:<p>この階・エリアには卓がありません。削除しても予約には影響しません。</p>}</>:<>
    <div className={styles.duplicateSource}><DuplicateTableMark capacity={duplicateSource?.maxCapacity??2} minCapacity={duplicateSource?.minCapacity??1} smokingPolicy={duplicateSource?.smokingPolicy} shoesAllowed={duplicateSource?.shoesAllowed}/><div><strong>{duplicateLabel}</strong><p>{duplicateSource?.minCapacity??1}〜{duplicateSource?.maxCapacity??2}名・{duplicateSource?.smokingPolicy==='smoking'?'喫煙':'禁煙'}・{duplicateSource?.shoesAllowed===false?'土足不可':'土足可'}</p></div><span>複製元</span></div>
    <div className={styles.duplicateControls}><div className={styles.group}>複製する数<div className={styles.stepper}><button type="button" aria-label="複製する数を減らす" onClick={()=>setCount(n=>Math.max(1,n-1))}>−</button><output>{count}</output><button type="button" aria-label="複製する数を増やす" onClick={()=>setCount(n=>Math.min(100,n+1))}>＋</button></div></div>
    <div className={styles.entityField}>配置先<EntitySelect aria-label="配置先" size="full" value={targetFloor} onChange={setTargetFloor} options={floors.map(f=>({value:f.id,label:f.kind==='area'&&f.parentFloorId?`${floors.find(p=>p.id===f.parentFloorId)?.name??''} / ${f.name}`:f.name}))}/></div></div>
    <div className={styles.duplicatePreview}><div className={styles.duplicatePreviewHead}><strong>作成後の配置</strong><span>{duplicateLabel}の席条件を引き継ぎ、椅子{(duplicateSource?.maxCapacity??2)*count}席を配置</span></div><div className={styles.duplicatePreviewGrid}>{Array.from({length:Math.min(count,3)},(_,i)=><div key={i}><DuplicateTableMark capacity={duplicateSource?.maxCapacity??2} minCapacity={duplicateSource?.minCapacity??1} smokingPolicy={duplicateSource?.smokingPolicy} shoesAllowed={duplicateSource?.shoesAllowed}/><span>{duplicateLabel}（コピー{i+1}）</span></div>)}{count>3?<span>ほか{count-3}卓</span>:null}</div></div>
   </>}
  </div></Dialog>
  <Dialog open={orderOpen} contentLayout="form" designWidth={560} title="タブの並び替え" busy={busy} onCancel={()=>setOrderOpen(false)} confirmLabel="並び順を保存" confirmDisabled={busy||orderedIds.every((id,index)=>id===floors[index]?.id)} onConfirm={()=>void saveOrder()}><div className={styles.orderBody}><p>タブをドラッグ。矢印でも1つずつ移動できます。</p><strong>タブの順番</strong><div className={styles.orderList}>{orderedIds.map((id,index)=>{const floor=floors.find(f=>f.id===id);if(!floor)return null;return <div key={id} className={styles.orderRow} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();moveFloor(draggedFloor.current,index);draggedFloor.current=''}}><span className={styles.dragHandle} draggable onDragStart={e=>{draggedFloor.current=id;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',id)}} onDragEnd={()=>{draggedFloor.current=''}} aria-label={`${floor.name}をドラッグ`}><GripVertical size={18}/></span><span className={styles.orderName}><strong>{floor.name}</strong><small>{floor.kind==='area'?(floor.parentFloorId?`${floors.find(f=>f.id===floor.parentFloorId)?.name??''}のエリア`:'エリア'):'階'}</small></span><button type="button" aria-label={`${floor.name}を上へ移動`} disabled={index===0||busy} onClick={()=>moveFloor(id,index-1)}><ArrowUp size={16}/></button><button type="button" aria-label={`${floor.name}を下へ移動`} disabled={index===orderedIds.length-1||busy} onClick={()=>moveFloor(id,index+1)}><ArrowDown size={16}/></button></div>})}</div><strong>この順番で表示</strong><div className={styles.orderPreview}>{orderedIds.map(id=><span key={id}>{floors.find(f=>f.id===id)?.name}</span>)}</div>{orderError?<p role="alert" className={styles.deleteReason}>{orderError} <button type="button" onClick={()=>{setOrderOpen(false);void load()}}>最新のタブを読み込む</button></p>:null}</div></Dialog>
  <UnsavedLeaveDialog action={guard.leaveTarget?.kind === 'action' ? guard.leaveTarget.intent : undefined} open={guard.leaveTarget !== null} onConfirm={guard.confirmLeave} onCancel={guard.cancelLeave} busy={busy} subject="座席図の変更"/>
 </div></SaveErrorScope>
}
