'use client'
import { FEATURE_SETTINGS_UPDATED_EVENT,type FeatureSettingsUpdate } from '@/lib/feature-settings-event'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { useCallback,useEffect,useMemo,useRef,useState } from 'react'
import { RESTAURANT_RESERVATION_FIELD_IDS, type RestaurantFollowupTrigger,type RestaurantReservationForm } from '@line-crm/shared'
import Card from '@/components/shared/card'
import Button from '@/components/shared/button'
import ListState from '@/components/shared/list-state'
import Toggle from '@/components/shared/toggle'
import StatusBadge from '@/components/shared/status-badge'
import Notice, { NoticeStack } from '@/components/shared/notice'
import Dialog from '@/components/shared/dialog'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import StickyBar from '@/components/shared/sticky-bar'
import { PhonePreviewSizingContext } from '@/components/shared/phone-preview-scale'
import { ListPageCards } from '@/components/templates/list-page'
import { SaveErrorScope,useSaveFormErrors } from '@/components/shared/save-form-errors'
import { readSaveFieldErrors } from '@/lib/api/helpers/field-errors'
import { describeSaveFailure } from '@/lib/api/transport/errors'
import { followupBoardApi,type FollowupBoardSnapshot } from '@/lib/api/helpers/restaurant-followup-board'
import { useSharedGuide } from '@/v8/onboarding/public/guide-shared/index'
import { emitGuideSignal } from '@/v8/onboarding/public/guide-overlay/index'
import { guideDraftKey, writeGuideDraft } from '@/lib/scoped-guide-draft'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import { boardRows,draftInput,rowIssue,FOLLOWUP_NAMES,followupTimingLabel,rowContentKey,rowVersionKey,type FollowupCardModel } from './board-model'
import { FollowupEditor } from './followup-editor'
import { FOLLOWUP_FEATURE_NAMES,FollowupFeatureLink,useFollowupFeatureGate } from './feature-gate'
import { readFollowupGuideDraft, saveFollowupGuideDraft, type FollowupDraftContent } from './followup-guide-draft'
import { ReservationFormEditor,ReservationFormSample } from './reservation-form-editor'
import { FollowupMessageSample } from './message-sample'
import { TestStartDialog } from './test-start-dialog'
import styles from './board.module.css'
type Progress={key:string;name:string;state:'pending'|'done'|'failed';description?:string}
/** カードの行の数（題・いつ送るか・札・見本・見本の案内・下の操作・注意の文）。同じ段のカードは行ごとにそろう。 */
const CARD_ROWS=7
/** 札の「？」の中身。送信中でない理由と、予約したときは作るまで決まった確認のカードを送ること。 */
function badgeHelp(row:FollowupCardModel){
 const notes=[row.enabled&&!row.sending?row.reason:null,row.trigger==='reservation_created'&&!row.sending?(row.needsCreate?'作るまでは、決まった確認のカードを送ります':'この送り方で送信できない間は、決まった確認のカードを送ります'):null].filter(Boolean)
 return notes.length?notes.join('。'):undefined
}
export function FollowupBoard({accountId,storeId,storeName,role,repairForm=false}:{accountId:string;storeId:string;storeName:string;role:string|null;repairForm?:boolean}){
 const { guide } = useSharedGuide() ?? {}
 const guiding = guide?.phase === 'active' && guide.stepKey === 'followup'
 const [snapshot,setSnapshot]=useState<FollowupBoardSnapshot|null>(null),[rows,setRows]=useState<FollowupCardModel[]>([]),[form,setForm]=useState<RestaurantReservationForm|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[loadError,setLoadError]=useState<unknown>(null),[busy,setBusy]=useState(false)
 const [editor,setEditor]=useState<{row:FollowupCardModel;initialDraft?:FollowupDraftContent;initialField?:'reviewUrl'|'coupon'}|null>(null),[formEditor,setFormEditor]=useState(false),[test,setTest]=useState<RestaurantFollowupTrigger|null>(null),[progress,setProgress]=useState<Progress[]|null>(null),[notUsing,setNotUsing]=useState(false)
 const saveErrors=useSaveFormErrors(),fieldFailure=useRef<{error:unknown;row?:FollowupCardModel}|null>(null)
 const errorFields=['messageBubbles','timing','timing.offsetMinutes','timing.offsetDays','timing.sendAtTime','definition','title','definition.title','completionMessage','definition.completionMessage',...Array.from({length:5},(_,i)=>`messageBubbles.${i}.content.text`),...Array.from({length:RESTAURANT_RESERVATION_FIELD_IDS.length},(_,i)=>`definition.fields.${i}.label`)]
 useEffect(()=>{
  if(!(editor||formEditor)||!fieldFailure.current)return
  const failure=fieldFailure.current;let next=0
  // Dialogがportalへ移った後の実際の欄へ理由を結ぶ。
  const frame=requestAnimationFrame(()=>{next=requestAnimationFrame(()=>{saveErrors.capture(failure.error);if(fieldFailure.current===failure)fieldFailure.current=null})})
  return ()=>{cancelAnimationFrame(frame);cancelAnimationFrame(next)}
 },[editor,formEditor,saveErrors.capture])
 function revealFieldFailure(){if(!permission.current)return;const failure=fieldFailure.current;if(failure){if(failure.row)openEditor(failure.row);else openFormEditor()}}
 function rememberFieldFailure(error:unknown,row?:FollowupCardModel){
  const names=Object.keys(readSaveFieldErrors(error))
  if(!fieldFailure.current&&names.some(name=>errorFields.includes(name)&&(row?/^(timing|messageBubbles)/.test(name):!/^(timing|messageBubbles)/.test(name))))fieldFailure.current={error,row}
 }
 const [formRepairAccepted,setFormRepairAccepted]=useState(false)
 const lock=useRef(false),alive=useRef(true),canManage=role==='owner'||role==='admin',permission=useRef(canManage)
 permission.current=canManage
 const draftKey = canManage ? guideDraftKey('followup', accountId, storeId) : null
 const resumedProcedure = useRef<number | null>(null)
 const lockedReason=usePermissionLockReason(canManage,'manager')
 useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
 const install=useCallback((next:FollowupBoardSnapshot)=>{const nextRows=boardRows(next),nextForm=structuredClone(next.form.definition);setFormRepairAccepted(false);setSnapshot(next);setRows(nextRows);setForm(nextForm);if(repairForm&&next.formError)setFormEditor(true)},[repairForm])
 const loadLock=useRef(false),editsInProgress=useRef(false),refreshAfterFeatureChange=useRef(false)
 const load=useCallback(async(preserveEdits=false)=>{if(loadLock.current)return;loadLock.current=true;setLoading(true);setError('');setLoadError(null);try{const next=await followupBoardApi.read(accountId,storeId);if(alive.current){if(preserveEdits&&editsInProgress.current)refreshAfterFeatureChange.current=true;else{install(next);if(preserveEdits)refreshAfterFeatureChange.current=false}}}catch(e){if(alive.current){setLoadError(e);setError(describeSaveFailure(e))}throw e}finally{loadLock.current=false;if(alive.current)setLoading(false)}},[accountId,storeId,install])
 useEffect(()=>{loadLock.current=false;void load().catch(()=>{})},[load])
 const savedRows=useMemo(()=>snapshot?boardRows(snapshot):[],[snapshot])
 const changed=rows.filter(row=>rowContentKey(row)!==rowContentKey(savedRows.find(saved=>saved.trigger===row.trigger)!))
 // 古い設定だけが残る店は、オンでも新しい送り方が無いので「保存して作る」まで送れない。変更が無くても保存できるようにする。
 const pendingCreateCount=rows.filter(row=>row.needsCreate).length
 const needsCreate=pendingCreateCount>0
 const formChanged=!!form&&!!snapshot&&(JSON.stringify(form)!==JSON.stringify(snapshot.form.definition)||!!snapshot.formError&&formEditor===false&&formRepairAccepted)
 const hasChanges=changed.length>0||formChanged
 const dirty=hasChanges||needsCreate
 const editingFollowup=editor!==null||formEditor
 editsInProgress.current=hasChanges||editingFollowup
 function discardPage() {
  if (snapshot) install(snapshot)
  writeGuideDraft(draftKey, null)
  resumedProcedure.current = null
 }
 const guard=useUnsavedGuard({dirty:editingFollowup?false:hasChanges,busy:editingFollowup?false:busy,onDiscard:discardPage})
 const gate=useFollowupFeatureGate({accountId,canManage,lockedReason})
 useEffect(()=>{
  const updated=(event:Event)=>{if((event as CustomEvent<FeatureSettingsUpdate>).detail?.accountId!==accountId)return;if(hasChanges||editingFollowup||loadLock.current)refreshAfterFeatureChange.current=true;else void load(true).catch(()=>{})}
  window.addEventListener(FEATURE_SETTINGS_UPDATED_EVENT,updated)
  return()=>window.removeEventListener(FEATURE_SETTINGS_UPDATED_EVENT,updated)
 },[accountId,hasChanges,editingFollowup,load])
 useEffect(()=>{if(!loading&&!hasChanges&&!editingFollowup&&refreshAfterFeatureChange.current){refreshAfterFeatureChange.current=false;void load(true).catch(()=>{})}},[loading,hasChanges,editingFollowup,load])
 // オンでも、送る機能がオフの間は届かない。
 const stopped=(row:FollowupCardModel)=>row.enabled&&!!row.feature&&gate.isOff(row.feature)
 const stoppedFeatures=(['automations','reminders'] as const).filter(feature=>rows.some(row=>row.feature===feature&&stopped(row)))
 const guideRow = rows.find(row => row.trigger === 'reservation_created' && row.editable)
 const savedGuideRow = savedRows.find(row => row.trigger === 'reservation_created')
 const procedureIndex = guiding ? guide?.procedureIndex : undefined
 const update = useCallback((row: FollowupCardModel) => {
  setRows(current => current.map(item => item.trigger === row.trigger ? row : item))
 }, [])
 useEffect(() => {
  if (!canManage || !guide || !guideRow || !savedGuideRow || !procedureIndex || editor || formEditor || busy || progress) return
  const draft = readFollowupGuideDraft(draftKey, savedGuideRow)
  const next = draft?.phase === 'confirmed' ? 4 : 2
  if (draft?.phase === 'confirmed') {
   // Reapply the confirmed draft content as an unsaved change. The save button still owns the write.
   const restored = { ...savedGuideRow, enabled: true, timing: draft.timing, bubbles: draft.bubbles }
   if (rowContentKey(restored) !== rowContentKey(guideRow)) update(restored)
  } else if (draft?.phase === 'editing' && procedureIndex < 4) {
   setEditor({ row: guideRow, initialDraft: draft })
  } else {
   if (procedureIndex === 2 || procedureIndex === 3 || (procedureIndex === 4 && !dirty && !guideRow.enabled)) {
    guide.startAt?.('followup')
   }
   return
  }
  if (procedureIndex < next && resumedProcedure.current !== next) {
   resumedProcedure.current = next
   guide.advanceProcedure(false, next)
  }
 }, [canManage, guide, guideRow, savedGuideRow, editor, formEditor, busy, progress, procedureIndex, draftKey, dirty, update])
 function openEditor(row:FollowupCardModel,initialField?:'reviewUrl'|'coupon'){
  guard.cancelLeave()
  setEditor({ row, initialField })
  if (guiding && row.trigger === 'reservation_created') {
   resumedProcedure.current = null
   saveFollowupGuideDraft(draftKey, row, 'editing')
   emitGuideSignal('followup.start', accountId)
  }
 }
 function openFormEditor(){guard.cancelLeave();setFormEditor(true)}
 function assertCurrent(){if(!alive.current||!permission.current)throw new Error('操作する権限を確認してください。読み直してからお試しください')}
 async function save(){
  if(lock.current||!canManage||!snapshot||!form||!dirty)return false
  lock.current=true;setBusy(true);setError('');saveErrors.reset();fieldFailure.current=null
  const base=snapshot,draftRows=rows.map(row=>structuredClone(row)),draftForm=structuredClone(form),first=base.board.engines.length===0
  const workRows=first&&(changed.length||!formChanged&&needsCreate)?draftRows:changed
  const records:Progress[]=[...(formChanged?[{key:'form',name:'予約の回答フォーム',state:'pending' as const}]:[]),...workRows.map(row=>({key:row.trigger,name:FOLLOWUP_NAMES[row.trigger],state:'pending' as const}))]
  setProgress(records)
  const done=new Set<string>()
  const mark=(keys:string[],state:Progress['state'],description:string)=>{if(alive.current)setProgress(current=>current?.map(item=>keys.includes(item.key)?{...item,state,description}:item)??null)}
  try{
   if(formChanged){try{assertCurrent();await followupBoardApi.saveForm(accountId,storeId,base.form.version,draftForm,base.form.repairToken);done.add('form');mark(['form'],'done','予約の受付画面の設定を保存しました')}catch(e){saveErrors.capture(e);rememberFieldFailure(e);mark(['form'],'failed',describeSaveFailure(e))}}
   if(workRows.length){
    if(first){
     try{
      assertCurrent();const fresh=boardRows(await followupBoardApi.read(accountId,storeId))
      if(draftRows.some(row=>rowVersionKey(row)!==rowVersionKey(fresh.find(item=>item.trigger===row.trigger)??row)))throw new Error('ほかの担当者が設定を変えました。読み直してください')
      if(draftRows.some(row=>row.enabled&&!row.editable))throw new Error('詳しい構成の送り方があります。詳細画面で確認するか、オフにしてから保存してください')
      await followupBoardApi.initialize(accountId,storeId,draftRows.map(row=>({trigger:row.trigger,input:draftInput(row)})))
      draftRows.forEach(row=>{done.add(row.trigger);mark([row.trigger],'done',row.enabled?`${['reservation_24h','reservation_2h','anniversary_before'].includes(row.trigger)?'リマインダ':'LINE来店フォロー'}に、止めた下書きを作りました`:'オフのまま保存しました')})
     }catch(e){saveErrors.capture(e);mark(workRows.map(row=>row.trigger),'failed',describeSaveFailure(e))}
    }else for(const row of workRows){
     try{assertCurrent();const fresh=boardRows(await followupBoardApi.read(accountId,storeId)).find(item=>item.trigger===row.trigger)!
      if(!fresh||rowVersionKey(row)!==rowVersionKey(fresh))throw new Error('ほかの担当者が設定を変えました。読み直してください')
      await followupBoardApi.saveRow(accountId,storeId,row.trigger,draftInput(row));done.add(row.trigger);mark([row.trigger],'done',row.enabled?'同じ実物の下書きを更新しました。まだ送っていません':'送り方を止めて保存しました')
     }catch(e){saveErrors.capture(e);rememberFieldFailure(e,row);mark([row.trigger],'failed',describeSaveFailure(e))}
    }
   }
   if (done.has('reservation_created')) writeGuideDraft(draftKey, null)
   const latest=await followupBoardApi.read(accountId,storeId)
   const latestRows=boardRows(latest)
   if(alive.current){setSnapshot(latest);if(done.has('form'))setFormRepairAccepted(false);setRows(latestRows.map(row=>done.has(row.trigger)?row:draftRows.find(item=>item.trigger===row.trigger)??row));setForm(done.has('form')?latest.form.definition:draftForm)}
   return records.every(item=>done.has(item.key))
  }catch(e){saveErrors.capture(e);if(alive.current)setError(`保存の結果を読み直せませんでした。もう一度読み直してから操作してください。${describeSaveFailure(e)}`);return false}
  finally{lock.current=false;if(alive.current){setBusy(false);revealFieldFailure()}}
 }
 async function decideNotUsing(){
  if(lock.current||!canManage||!snapshot||dirty||rows.some(row=>row.enabled))return
  lock.current=true;setBusy(true);setError('')
  try{assertCurrent();await followupBoardApi.notUsing(accountId,storeId,snapshot.page.setup?.version??0);if(alive.current){setNotUsing(false);await load();if(alive.current)emitGuideSignal('followup.save',accountId)}}catch(e){if(alive.current)setError(describeSaveFailure(e))}finally{lock.current=false;if(alive.current)setBusy(false)}
 }
 if(loading&&!snapshot)return <ListState kind="loading" title="LINE来店フォローを読み込んでいます" loadingShape="cards" />
 if(!snapshot||!form)return <ListState kind="error" description={error||'設定を読み込めませんでした'} error={loadError??undefined} onRetry={()=>load().catch(()=>{})} retrying={loading} />
 const testRow=rows.find(row=>row.trigger===test)
 const selectedOn=rows.filter(row=>row.enabled&&!row.needsCreate).length
 const alreadySelected = rows.some(row => row.enabled)
 const guideEditor = editor?.row.trigger === 'reservation_created' && guiding ? procedureIndex === 3 ? 'followup.confirm' : 'followup.body' : undefined
 return <SaveErrorScope errors={saveErrors}><div className={styles.stack}>
  <NoticeStack>
  {role==='viewer'&&<ReadOnlyNotice/>}
  <Notice tone="info">主要な送り方をかんたんに作れます。<FollowupFeatureLink href="/reminders" off={gate.isOff} onBlocked={gate.ask}>リマインダ</FollowupFeatureLink>や各カードの「詳しく設定する」から、細かい設定を開けます。</Notice>
  {stoppedFeatures.map(feature=><Notice key={feature} tone="warn" action={<Button variant="secondary" disabled={!canManage||busy} lockedReason={lockedReason} onClick={()=>gate.ask({feature,href:null})}>{FOLLOWUP_FEATURE_NAMES[feature]}をオンにする</Button>}>{FOLLOWUP_FEATURE_NAMES[feature]}がオフのため、{rows.filter(row=>row.feature===feature&&stopped(row)).map(row=>`「${FOLLOWUP_NAMES[row.trigger]}」`).join('')}は、この送り方では送られません。{rows.some(row=>row.feature===feature&&stopped(row)&&['reservation_created','waitlist_invited'].includes(row.trigger))&&'予約したとき・空きの案内は、代わりに決まった案内を送ります。'}</Notice>)}
  {needsCreate&&<Notice tone="info">以前の設定から送り方を作る必要があります（作成待ち {pendingCreateCount}件）。「保存して作る」を押したあと、各カードで試してから送り始めてください。保存だけでは送信を始めません。</Notice>}
  {error&&<Notice tone="danger" action={<Button variant="secondary" widthReserve="idle" disabled={busy||loading} busy={loading} busyLabel="読み込んでいます…" onClick={()=>guard.guarded(()=>load().catch(()=>{}))}>読み直す</Button>}>{error}</Notice>}
  {snapshot.formError&&<Notice tone="warn" action={<Button variant="secondary" disabled={!canManage||busy} lockedReason={lockedReason} onClick={openFormEditor}>予約フォームを直す</Button>}>{snapshot.formError}</Notice>}
  {snapshot.page.template?.sending_status==='pending'&&<Notice tone="info" action={<Button href="/restaurant-test/approvals">承認の状況を見る →</Button>}>以前の送り方は承認を待っています。新しい送り方を保存した後は、この画面でテスト送信と承認を進めてください。</Notice>}
  {snapshot.page.setup?.notUsing&&<Notice tone="info">この店では、今は使わないと設定しています。送り方をオンにして保存すると、この設定は外れます。</Notice>}
  </NoticeStack>
  <PhonePreviewSizingContext.Provider value="card"><ListPageCards columns={4} narrowColumns={2} inset="parent" alignRows={CARD_ROWS}>
   <Card as="article" padding="default" gap="tight" layout="vertical" aria-label="予約の回答フォーム" lead={<>
    <div className={styles.head}><h2>予約の回答フォーム</h2></div>
    <div className={styles.timing}><p>リッチメニューの「予約」で開く</p><Button variant="text" size="inline" textTone="accent" disabled={!canManage||busy} lockedReason={lockedReason} onClick={openFormEditor}>変更する</Button></div>
    <span className={styles.slot} aria-hidden="true"/>
   </>}>
    <div className={styles.sample}>
     <ReservationFormSample deviceLabel="予約の回答フォームの端末見本" definition={form} storeName={storeName} compact/>
    </div>
    <p className={styles.support}>見本の中を上下にスクロールできます</p>
    <span className={styles.slot} aria-hidden="true"/>
    <span className={styles.slot} aria-hidden="true"/>
   </Card>
   {rows.map(row=>{const issue=rowIssue(row,snapshot.board.couponProblems);return <Card as="article" key={row.trigger} padding="default" gap="tight" layout="vertical" aria-label={FOLLOWUP_NAMES[row.trigger]} lead={<>
    <div className={styles.head}><h2>{FOLLOWUP_NAMES[row.trigger]}</h2><span className={styles.switch} data-guide-anchor={row === guideRow && !row.enabled ? 'followup.start' : undefined}><Toggle label={`${FOLLOWUP_NAMES[row.trigger]}を使う`} checked={row.enabled&&!row.needsCreate} disabled={!canManage||busy||(!row.enabled||row.needsCreate)&&!row.editable} disabledReason={row.needsCreate&&!row.editable?'中身を確認できないため、ここでは作成できません':undefined} lockedReason={lockedReason} onChange={enabled=>{if(!enabled)update({...row,enabled:false});else if(row.editable)openEditor({...row,enabled:true})}}/></span></div>
    <div className={styles.timing}><p title={followupTimingLabel(row.trigger,row.timing)}>{followupTimingLabel(row.trigger,row.timing)}</p><Button data-guide-anchor={row === guideRow && row.enabled ? 'followup.start' : undefined} data-guide-followup-existing={row === guideRow && row.enabled || undefined} variant="text" size="inline" textTone="accent" disabled={!canManage||busy||!row.editable} lockedReason={lockedReason} disabledReason={!row.editable?'詳細画面で変更できます':undefined} onClick={()=>openEditor(row)}>変更する</Button></div>
    <StatusBadge help={stopped(row)?`${FOLLOWUP_FEATURE_NAMES[row.feature!]}がオフのため、この送り方では送られません${['reservation_created','waitlist_invited'].includes(row.trigger)?'。代わりに決まった案内を送ります':''}`:badgeHelp(row)} tone={stopped(row)?'warning':row.enabled&&row.sending?'success':'neutral'}>{rowContentKey(row)!==rowContentKey(savedRows.find(saved=>saved.trigger===row.trigger)!)?'未保存':row.needsCreate?'作成待ち・まだ送られません':!row.enabled?'止めています':stopped(row)?'今は送られません':row.sending?'送っています':!row.editable?'中身を確認してください':'準備済み・送信停止中'}</StatusBadge>
   </>}>
    <div className={styles.sample} data-muted={!row.enabled||row.needsCreate||undefined}>
     {row.bubbles.length ? <FollowupMessageSample deviceLabel={`${FOLLOWUP_NAMES[row.trigger]}の端末見本`} trigger={row.trigger} bubbles={row.bubbles} storeName={storeName} compact/> : <p className={styles.support}>詳細で中身を確認してから試してください。</p>}
    </div>
    <p className={styles.support}>値は例です。見本の中を上下にスクロールできます</p>
    {row.detailPath?<div className={styles.row}><FollowupFeatureLink href={row.detailPath} off={gate.isOff} onBlocked={gate.ask}>詳しく設定する →</FollowupFeatureLink><Button variant="text" size="inline" textTone="accent" disabled={!canManage||busy||dirty||!row.enabled||!row.targetId||issue?.field==='reviewUrl'} lockedReason={lockedReason} disabledReason={row.needsCreate?'先に「保存して作る」で送り方を作ってください':dirty?'先に変更を保存してください':!row.enabled||!row.targetId?'送り方をオンにして保存してください':undefined} aria-description={issue?.field==='reviewUrl'?issue.reason:undefined} title={issue?.field==='reviewUrl'?issue.reason:undefined} onClick={()=>setTest(row.trigger)}>試す・送り始める</Button></div>:<span className={styles.slot} aria-hidden="true"/>}
    {issue?<div className={styles.row}><Button variant="text" size="inline" textTone="danger" disabled={!canManage||busy} lockedReason={lockedReason} title={issue.reason} onClick={()=>openEditor(row,issue.field)}>設定が必要：{issue.label}</Button></div>:row.trigger==='review_request'?<p className={styles.support} role="status">{snapshot.reviewCount==null?'送信履歴は読めませんでした':`送信履歴 ${snapshot.reviewCount}件`}</p>:<span className={styles.slot} aria-hidden="true"/>}
   </Card>})}
  </ListPageCards></PhonePreviewSizingContext.Provider>
  <StickyBar status={`オン ${selectedOn}つ・変更 ${changed.length+(formChanged?1:0)}件${needsCreate?`・作成待ち ${pendingCreateCount}件`:""}`} actions={<><Button variant="secondary" disabled={!canManage||busy||dirty||alreadySelected} lockedReason={lockedReason} disabledReason={dirty?'先に変更を保存してください':alreadySelected?'オンの送り方を止めて保存してから選べます':undefined} onClick={()=>setNotUsing(true)}>今は使わない</Button><Button variant="secondary" disabled={!canManage||busy||!dirty} lockedReason={lockedReason} onClick={discardPage}>元に戻す</Button><Button data-guide-anchor="followup.save" variant="primary" disabled={!canManage||busy||!dirty} lockedReason={lockedReason} busy={busy} onClick={()=>void save().then(ok=>{if(ok&&alive.current)emitGuideSignal('followup.save',accountId)})}>保存して作る</Button></>}/>
  {editor&&<FollowupEditor key={editor.row.trigger} row={editor.row} initialDraft={editor.initialDraft} initialField={editor.initialField} sources={{reviewUrl:snapshot.board.reviewUrl??null,couponsOff:gate.isOff('broadcasts')}} gate={gate} accountId={accountId}
   storeName={storeName} pageDirty={hasChanges} pageBusy={busy} guideSlot={guideEditor}
   onDraftChange={guideEditor ? row=>saveFollowupGuideDraft(draftKey,row,'editing') : undefined}
   onDiscardPage={()=>{discardPage();saveErrors.reset();setEditor(null)}}
   onCancel={()=>{if(guideEditor)writeGuideDraft(draftKey,null);saveErrors.reset();setEditor(null)}}
   onConfirm={row=>{
    if(!permission.current)return
    update(row);setEditor(null)
    if(guideEditor){
     saveFollowupGuideDraft(draftKey,row,'confirmed')
     emitGuideSignal('followup.confirm',accountId)
    }
   }}/>}
  {!editingFollowup&&gate.dialog(guard.guarded)}
  {formEditor&&<ReservationFormEditor definition={form} storeName={storeName} pageDirty={hasChanges} pageBusy={busy} onDiscardPage={()=>{discardPage();saveErrors.reset();setFormEditor(false)}} onCancel={()=>{saveErrors.reset();setFormEditor(false)}} onConfirm={next=>{if(permission.current){setForm(next);setFormRepairAccepted(true);setFormEditor(false)}}}/>}
  {testRow&&<TestStartDialog key={testRow.trigger} row={testRow} accountId={accountId} storeId={storeId} storeName={storeName} recipient={snapshot.board.testRecipient} canManage={canManage} lockedReason={lockedReason} onCancel={()=>{setTest(null);void load().catch(()=>{})}} onStarted={load}/>}
  {notUsing&&<Dialog open title="今は使わないと設定しますか" guideSlot={procedureIndex===1?'followup.start':'followup.save'} description="この店の『LINE来店フォローを確認する』を済みにします。送り方はすべてオフのままです。" confirmLabel="今は使わない" onCancel={()=>setNotUsing(false)} onConfirm={()=>decideNotUsing()} busy={busy}/>}
  {progress&&!editor&&!formEditor&&<Dialog open title={busy?'保存しています…':'保存の結果'} busy={busy} onCancel={()=>setProgress(null)}>
   <div className={styles.stack}><Notice tone="info">作った場所と保存できた内容を確認してください。まだ送っていません。テスト送信と承認のあと送り始めます。</Notice><ul className={styles.list}>{progress.map(item=><li key={item.key}><strong>{item.name}</strong> <StatusBadge tone={item.state==='done'?'success':item.state==='failed'?'danger':'neutral'}>{item.state==='done'?'保存しました':item.state==='failed'?'保存できませんでした':'保存待ち'}</StatusBadge>{item.description&&<p className="text-body">{item.description}</p>}</li>)}</ul></div>
  </Dialog>}
  <UnsavedLeaveDialog open={!editingFollowup&&guard.leaveTarget !== null} subject="LINE来店フォローの変更" onConfirm={guard.confirmLeave} onCancel={guard.cancelLeave} busy={busy}/>
 </div></SaveErrorScope>
}
