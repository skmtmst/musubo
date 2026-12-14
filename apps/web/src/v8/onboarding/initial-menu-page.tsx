'use client'
import { usePageTitle } from '@/components/shell/page-chrome'
import { useEffect, useRef, useState } from 'react'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import { useAccount } from '@/contexts/account-context'
import { useAccountStyle } from '@/hooks/use-account-style'
import { useStaffRole, canManageRole } from '@/lib/staff-role'
import { styleApi } from '@/lib/api/helpers/styles'
import { accountStyleUpdated } from '@/hooks/use-account-style'
import { CreatePage } from '@/components/templates/create-page'
import { PageContent, PageFrame, PageHeading } from '@/components/templates/page-frame'
import PagePending from '@/components/templates/page-pending'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { InitialMenuChoice, InitialMenuPhone, type InitialMenuSelection } from './initial-menu-choice'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'

const MENU_TITLE = 'リッチメニュー'

export default function InitialMenuPage() {
 const saveErrors=useSaveFormErrors()
 const {selectedAccountId}=useAccount(),role=useStaffRole(),router=useRouter()
 const profile=useAccountStyle(selectedAccountId)
 const styleReady=profile.status==='ready'&&!profile.stale&&Boolean(profile.data?.styleSelected)
 const useRestaurantGuide=styleReady&&profile.data?.style==='restaurant'
 usePageTitle(styleReady&&!useRestaurantGuide?'最初のリッチメニューを選ぶ':MENU_TITLE)
 const [choice,setChoice]=useState<InitialMenuSelection>({value:'simple'}),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>(null),[dirty,setDirty]=useState(false)
 const allowed=canManageRole(role),style=profile.data?.style??'standard'
 const busyRef=useRef(false)
 const scopeRef=useRef({accountId:selectedAccountId,allowed,generation:0})
 if(scopeRef.current.accountId!==selectedAccountId||scopeRef.current.allowed!==allowed){
  scopeRef.current={accountId:selectedAccountId,allowed,generation:scopeRef.current.generation+1}
 }
 const mountedRef=useRef(true)
 useEffect(()=>{mountedRef.current=true;return ()=>{mountedRef.current=false;scopeRef.current={...scopeRef.current,generation:scopeRef.current.generation+1}}},[])
 useEffect(()=>{busyRef.current=false;setBusy(false)},[selectedAccountId,allowed])
 useEffect(()=>{setChoice({value:'simple'});setDirty(false);setError(null)},[selectedAccountId])
 useEffect(()=>{if(useRestaurantGuide)router.replace('/?guide=richMenu')},[router,useRestaurantGuide])
 const save=async()=>{
  if(!allowed||!selectedAccountId||!profile.data?.styleSelected||profile.stale||busy||busyRef.current)return
  const account=selectedAccountId,version=profile.data.version
  const generation=scopeRef.current.generation
  busyRef.current=true
  setBusy(true);setError(null);saveErrors.reset()
  try{
   if(choice.value==='existing'&&!choice.resourceId)throw new Error('使うリッチメニューを選んでください')
   const set=await styleApi.starterSet(account,style,choice.value==='simple')
   if(!mountedRef.current||scopeRef.current.generation!==generation)return
   const items=set.success&&Array.isArray(set.data?.definition?.items)?set.data.definition.items:null
   if(!items)throw new Error('メニューを確認できませんでした')
   const key=items.find(item=>item.kind==='rich_menu')?.key
   const image=choice.value==='later'?{mode:'later' as const}:{mode:'configured' as const,value:choice.value==='simple'?'simple':'existing',...(choice.value==='existing'?{resourceId:choice.resourceId}:{})}
   const choices=key&&choice.value!=='later'?{[key]:choice.value==='existing'?{mode:'existing' as const,resourceId:choice.resourceId!}:{mode:'sample' as const}}:undefined
   const result=await styleApi.save(account,{expectedVersion:version,confirmInitialMenu:choice.value==='simple',answers:{image},choices})
   if(!mountedRef.current||scopeRef.current.generation!==generation)return
   if(!result.success)throw new Error('メニューを保存できませんでした')
   accountStyleUpdated(account);setDirty(false);router.push('/getting-started')
  }catch(error){if(mountedRef.current&&scopeRef.current.generation===generation&&!saveErrors.capture(error))setError(describeApiFailure(error,'保存'))}finally{if(mountedRef.current&&scopeRef.current.generation===generation){busyRef.current=false;setBusy(false)}}
 }
 if (profile.status === 'error' || profile.stale) return <PagePending stage="style" title={MENU_TITLE} failed
   errorTitle="使い方を読み込めませんでした" error={profile.error} onRetry={profile.reload} />
 if (!selectedAccountId || profile.status !== 'ready' || useRestaurantGuide) return <PagePending stage="style" title={MENU_TITLE}
   loadingTitle="使い方を確認しています" />
 if (!styleReady) return (
  <PageFrame kind="detail">
   <PageHeading title={MENU_TITLE} />
   <PageContent>
    <Notice tone="info">使い方のスタイルを先に選んでください。<Button href="/?setup=0&setupReturn=accounts">使い方を選択する</Button></Notice>
   </PageContent>
  </PageFrame>
 )
 return <SaveErrorScope errors={saveErrors}><CreatePage title="最初のリッチメニューを選ぶ" help="画像とボタンの行き先がセットで入ります。あとから変更できます。" dirty={dirty} busy={busy} readOnly={!allowed} contentDisabled={!allowed||busy} bodyEndActions={<><Button href="/form-submissions">ページの内容を直す</Button><Button href="/rich-menus">保存したメニューを確認する</Button></>} preview={choice.value==='simple'?<InitialMenuPhone style={style}/>:undefined} previewLabel="お客さまの見え方" footerActions={<><Button onClick={()=>router.push('/getting-started')} disabled={busy}>キャンセル</Button><Button variant="primary" onClick={()=>void save()} busy={busy} disabled={!allowed||profile.status!=='ready'||profile.stale||!profile.data?.styleSelected||(choice.value==='existing'&&!choice.resourceId)} disabledReason={!allowed?'オーナー・管理者が設定できます':null}>このメニューで進む</Button></>}>
  {allowed ? <Notice tone="info">メニューを選び、画面の下の「このメニューで進む」で保存してください。保存した後に、内容とLINEでの見え方を確認できます。</Notice> : null}
  {error?<Notice tone="danger">{String(error)}</Notice>:null}
  <InitialMenuChoice accountId={selectedAccountId} style={style} value={choice} onChange={next=>{setChoice(next);setDirty(true)}} disabled={!allowed||busy} disabledReason={!allowed?'オーナー・管理者が設定できます':'保存中は変更できません'}/>
 </CreatePage></SaveErrorScope>
}
