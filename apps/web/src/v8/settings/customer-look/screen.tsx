'use client'
import {useEffect,useRef,useState} from 'react'
import {DEFAULT_CUSTOMER_LOOK,customerPalette,customerLookError,type CustomerLook} from '@line-crm/shared'
import {SettingsPage} from '@/components/templates/settings-page'
import SettingsInnerNav from '@/components/layout/settings-inner-nav'
import {usePageTitle,usePageCrumbs,useHideSettingsNav} from '@/components/shell/page-chrome'
import {useAccount} from '@/contexts/account-context'
import {useStaffRole,canManageRole} from '@/lib/staff-role'
import {api,ApiError} from '@/lib/api'
import {japaneseDetailOf} from '@/components/shared/api-error-message'
import {useUnsavedGuard} from '@/lib/use-unsaved-guard'
import {UnsavedLeaveDialog} from '@/lib/unsaved-leave-dialog'
import {SaveErrorScope,useSaveFormErrors} from '@/components/shared/save-form-errors'
import {ToggleField} from '@/components/shared/toggle'
import Card from '@/components/shared/card'
import Button from '@/components/shared/button'
import ColorWell from '@/components/shared/color-well'
import {Field,FieldError} from '@/components/shared/form-controls'
import Select from '@/components/shared/select'
import SectionHeader from '@/components/shared/section-header'
import Disclosure, { DisclosureNote } from '@/components/shared/disclosure'
import CustomerDesignPicker from '@/components/shared/customer-design-picker'
import { useDetailColumnsCollapsed } from '@/components/templates/detail-columns'
import CustomerLookPreview from '@/components/shared/customer-look-preview'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import {usePermissionLockReason} from '@/components/shared/use-permission-lock-reason'
import {lockReason} from '@/components/shared/permission-lock'
import ListState from '@/components/shared/list-state'
import {useSaveConflict} from '@/components/shared/save-conflict'
import {notifyToast} from '@/components/shared/toast'
export default function CustomerLookScreen() {
 usePageTitle('お客さまの画面のデザイン');usePageCrumbs([{label:'設定',href:'/settings'}]);useHideSettingsNav()
 const {selectedAccountId,selectedAccount,accounts}=useAccount();const role=useStaffRole();const canEditRole=canManageRole(role)
 const accountName=(selectedAccount?.id===selectedAccountId?selectedAccount?.name:accounts.find(account=>account.id===selectedAccountId)?.name)?.trim()||'店名未取得'
 const permissionReason=usePermissionLockReason(canEditRole,'manager');const canEdit=canEditRole&&!permissionReason
 const [saved,setSaved]=useState<CustomerLook | null>(null),[draft,setDraft]=useState<CustomerLook>({...DEFAULT_CUSTOMER_LOOK})
 const [version,setVersion]=useState(0),[status,setStatus]=useState<'loading'|'ready'|'error'>('loading'),[error,setError]=useState(''),[loadError,setLoadError]=useState(''),[saving,setSaving]=useState(false),[reloadingLatest,setReloadingLatest]=useState(false),[retry,setRetry]=useState(0)
 const reloadGenerationRef=useRef<number|null>(null)
 const activeAccountRef=useRef(selectedAccountId)
 activeAccountRef.current=selectedAccountId
 const {conflict,mark:markConflict,clear:clearConflict}=useSaveConflict({contextKey:selectedAccountId??'',fetchLatest:async()=>{if(!selectedAccountId)return null;const result=await api.accountSettings.getCustomerLook(selectedAccountId);if(!result.success)throw new Error(result.error);return result.data},reload:()=>reloadLatest()})
 const saveErrors=useSaveFormErrors()
 const generation=useRef(0)
 const loadingRef=useRef(false)
 useEffect(()=>{const request=++generation.current;loadingRef.current=Boolean(selectedAccountId);reloadGenerationRef.current=null;setReloadingLatest(false);setStatus('loading');setSaved(null);setError('');setLoadError('');setSaving(false);clearConflict()
  if(!selectedAccountId)return
  api.accountSettings.getCustomerLook(selectedAccountId).then(result=>{if(request!==generation.current)return;loadingRef.current=false;if(!result.success)throw new Error(result.error);setSaved(result.data.look);setDraft(result.data.look);setVersion(result.data.version);setStatus('ready')}).catch((failure)=>{if(request===generation.current){loadingRef.current=false;setStatus('error');setLoadError(japaneseDetailOf(failure)||'通信を確認して、もう一度読み込んでください。')}})
  return()=>{generation.current++;loadingRef.current=false;reloadGenerationRef.current=null}
 },[selectedAccountId,retry])
 const retryLoad=()=>{if(loadingRef.current)return;setRetry(current=>current+1)}
 const effective=(look:CustomerLook)=>({preset:look.preset,primaryColor:look.primaryColor,backgroundColor:look.backgroundColor,headingFont:look.headingFont,showFullSlots:look.showFullSlots!==false,waitlistEnabled:look.showFullSlots!==false&&look.waitlistEnabled!==false})
 const dirty=!!saved && JSON.stringify(effective(saved))!==JSON.stringify(effective(draft))
 const guard=useUnsavedGuard({dirty,busy:saving})
 const patch=(next:Partial<CustomerLook>)=>{if(canEdit&&!saving&&!lockReason(canEditRole,'manager'))setDraft(current=>({...current,...next}))}
 const save=async()=>{
  if(!canEdit||lockReason(canEditRole,'manager')||saving||!dirty||conflict||!selectedAccountId||!saved)return false
  const invalid=customerLookError(draft);if(invalid){setError(invalid);return false}
  const request=generation.current;setSaving(true);setError('')
  try {const result=await api.accountSettings.saveCustomerLook(selectedAccountId,draft,version);if(request!==generation.current)return false;
   if(!result.success||!result.data)throw new Error(result.error??'保存できませんでした。時間をおいて、もう一度お試しください。');setSaved(result.data.look);setDraft(result.data.look);setVersion(result.data.version);guard.disarm();notifyToast('お客さまの画面のデザインを保存しました');return true
  }catch(failure){if(request===generation.current){if(failure instanceof ApiError&&failure.status===409)markConflict();if(!saveErrors.capture(failure))setError(japaneseDetailOf(failure)||'保存できませんでした。時間をおいて、もう一度お試しください。')}return false}
  finally{if(request===generation.current)setSaving(false)}
 }
 const reloadLatest=async()=>{
  if(saving||reloadGenerationRef.current===generation.current||!selectedAccountId)return
  const request=generation.current;const accountId=selectedAccountId;reloadGenerationRef.current=request;setReloadingLatest(true)
  try{const result=await api.accountSettings.getCustomerLook(accountId);if(request!==generation.current||accountId!==activeAccountRef.current)return;if(!result.success)throw new Error(result.error);setSaved(result.data.look);setVersion(result.data.version);clearConflict();setError('');saveErrors.reset()}
  catch(failure){if(request===generation.current&&accountId===activeAccountRef.current)setError(japaneseDetailOf(failure)||'最新のデザインを読み込めませんでした')}
  finally{if(reloadGenerationRef.current===request)reloadGenerationRef.current=null;if(request===generation.current&&accountId===activeAccountRef.current)setReloadingLatest(false)}
 }
 return <SaveErrorScope errors={saveErrors}><SettingsPage title="お客さまの画面のデザイン" layout="customer-look" navigation={<SettingsInnerNav inline/>}
  help={canEdit ? '予約・回答フォーム・履歴・スタンプなど、お客さまに見える画面のデザインを決めます。型を選ぶと見本が変わり、保存するとお客さまの画面に反映されます。' : '予約・回答フォーム・履歴・スタンプなど、お客さまに見える画面のデザインです。'}
  notice={status==='ready'&&role!==null&&!canEdit?<ReadOnlyNotice need="manager"/>:undefined}
  preview={status==='ready'?<CustomerLookPreview accountId={selectedAccountId} look={draft} accountName={accountName}/>:undefined}
  saveStatus={status==='ready'&&error?<><FieldError id="customer-look-save-error">{error}</FieldError>{conflict?<Button busy={reloadingLatest} busyLabel="読み込んでいます…" widthReserve="idle" disabled={saving||reloadingLatest} onClick={()=>reloadLatest()}>最新を読み直す</Button>:null}</>:undefined}
  saveActions={status==='ready'&&(dirty||saving||!canEdit)?<>{dirty||saving?<Button disabled={saving||reloadingLatest||!dirty} disabledReason={saving ? '保存しています' : reloadingLatest ? '最新のデザインを読み直しています' : !dirty ? '変更していません' : undefined} onClick={()=>guard.guarded(()=>{if(saved)setDraft(saved);setError('')})}>キャンセル</Button>:null}<Button variant="primary" lockedReason={permissionReason} disabled={!canEdit||!dirty||!!conflict||reloadingLatest} disabledReason={permissionReason||role===null?undefined:reloadingLatest ? '最新のデザインを読み直しています' : conflict ? '最新のデザインを読み直してから保存してください' : !dirty ? '変更していません' : undefined} busy={saving} onClick={()=>save()}>保存する</Button></>:undefined}>
   {!selectedAccountId?<ListState kind="empty" title="店を選んでください"/>:status==='loading'?<ListState kind="loading" title="デザインを読み込んでいます"/>:status==='error'?<ListState kind="error" title="デザインを読み込めませんでした" description={loadError || '通信を確認して、もう一度読み込んでください。'} onRetry={retryLoad}/>:<>
    <Card padding="roomy" layout="vertical" gap="normal"><SectionHeader title="デザインの型" description={<CustomerLookDesignDescription canEdit={canEdit}/>}/>
     <CustomerDesignPicker value={draft.preset} columns={2} readOnly={!canEdit||saving} onChange={preset=>patch({preset})}/>
     {/* 型の下に「カスタムの色と書体」の開け閉めする段を常に置く（VsZ25）。入力できるのはカスタムを選んだときだけ。 */}
     <Disclosure appearance="inset" size="compact" key={draft.preset==='custom'?'custom':'preset'} title="カスタムの色と書体" hint="主の色・背景の色・見出しの書体" defaultOpen={draft.preset==='custom'}>{draft.preset==='custom'?<>
      <Field label="主の色"><ColorWell disabled={!canEdit||saving} label="主の色" value={draft.primaryColor??customerPalette(DEFAULT_CUSTOMER_LOOK).main} allowAlpha={false} allowClear={false} onChange={value=>value&&patch({primaryColor:value})}/></Field>
       <Field label="背景の色"><ColorWell disabled={!canEdit||saving} label="背景の色" value={draft.backgroundColor??customerPalette(DEFAULT_CUSTOMER_LOOK).background} allowAlpha={false} allowClear={false} onChange={value=>value&&patch({backgroundColor:value})}/></Field>
       <Field label="見出しの書体"><Select disabled={!canEdit||saving} aria-label="見出しの書体" value={draft.headingFont} onChange={headingFont=>patch({headingFont:headingFont as CustomerLook['headingFont']})} options={[{value:'default',label:'型に合わせる'},{value:'mincho',label:'明朝'},{value:'marugothic',label:'丸いゴシック'},{value:'sans',label:'ゴシック'}]}/></Field>
     </>:<DisclosureNote>型の色と書体を使っています。自分で決めるときは、上の「カスタム」を選んでください。</DisclosureNote>}</Disclosure>
    </Card>
    <Card padding="roomy" layout="vertical" gap="normal"><SectionHeader title="予約画面の表示" helpLabel="予約画面の表示の説明" help="この店の予約画面（人・席・フォーム内の枠・教室のクラス・イベント）に効きます。すべてのスタイルで設定できます。イベントでキャンセル待ちを使わない設定の場合は、この設定をオンにしても待ちを受け付けません。"/>
     <ToggleField checked={draft.showFullSlots!==false} lockedReason={permissionReason} disabled={saving||role===null} onChange={showFullSlots=>patch({showFullSlots,...(!showFullSlots?{waitlistEnabled:false}:{})})}>満席の日・満席の時間を表示する</ToggleField>
     <ToggleField checked={draft.showFullSlots!==false&&draft.waitlistEnabled!==false} lockedReason={permissionReason} disabled={saving||role===null||draft.showFullSlots===false} description={draft.showFullSlots===false?'満席を表示しないときは、空いたら知らせるも使えません。':undefined} onChange={waitlistEnabled=>patch({waitlistEnabled})}>空いたら知らせるを使う</ToggleField>
    </Card>
   </>}
 </SettingsPage><UnsavedLeaveDialog open={guard.leaveTarget !== null} busy={saving} subject="デザインの変更" onSave={save} onConfirm={guard.confirmLeave} onCancel={guard.cancelLeave}/></SaveErrorScope>
}


export function CustomerLookDesignDescription({ canEdit }: { canEdit: boolean }) {
 const collapsed = useDetailColumnsCollapsed()
 return <>{!canEdit ? '予約・回答フォームなどに使われるデザインです' : collapsed ? '型を押すと見本が変わります。「プレビューを開く」で確認できます' : '型を押すと、右の見本がすぐ変わります'}</>
}
