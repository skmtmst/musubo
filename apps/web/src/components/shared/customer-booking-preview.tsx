'use client'
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {PREVIEW_CONFIG,PREVIEW_READY,PREVIEW_KINDS,type PreviewKind,type CustomerLook} from '@line-crm/shared'
import {useAccountStyle} from '@/hooks/use-account-style'
import Select from './select'
import LiffPhoneFrame from './liff-phone-frame'
import styles from './customer-booking-preview.module.css'

const labels:Record<PreviewKind,string>={salon:'サロン',restaurant:'飲食店',consult:'面談',event:'イベント'}
function BookingFrame({look,accountName,kind}:{look:CustomerLook;accountName:string;kind:PreviewKind}) {
 const frame=useRef<HTMLIFrameElement>(null),viewport=useRef<HTMLDivElement>(null)
 const [size,setSize]=useState({width:310,height:0})
 // 認証や余分なAPI応答を渡さず、表示に使う値だけを送る。
 const payload=useMemo(()=>({type:PREVIEW_CONFIG,kind,accountName,look:{preset:look.preset,primaryColor:look.primaryColor,backgroundColor:look.backgroundColor,headingFont:look.headingFont,...(look.showFullSlots===undefined?{}:{showFullSlots:look.showFullSlots}),...(look.waitlistEnabled===undefined?{}:{waitlistEnabled:look.waitlistEnabled})}}),[kind,accountName,look])
 useLayoutEffect(()=>{
  const node=viewport.current;if(!node)return
  const measure=()=>setSize({width:node.clientWidth||310,height:node.clientHeight})
  measure();const observer=new ResizeObserver(measure);observer.observe(node)
  return()=>observer.disconnect()
 },[])
 useEffect(()=>{
  const ready=(event:MessageEvent)=>{
   if(event.origin!=='null'||event.source!==frame.current?.contentWindow||event.data?.type!==PREVIEW_READY)return
   frame.current.contentWindow?.postMessage(payload,'*')
  }
  window.addEventListener('message',ready);return()=>window.removeEventListener('message',ready)
 },[payload])
 const sendConfig=()=>frame.current?.contentWindow?.postMessage(payload,'*')
 const scale=size.width/390
 return <div ref={viewport} className={styles.viewport}><iframe ref={frame} onLoad={sendConfig} title={`${labels[kind]}の予約の見本`} src="/customer-booking-preview/index.html" sandbox="allow-scripts" className={styles.frame} style={{width:390,height:Math.ceil(size.height/scale),transform:`scale(${scale})`}}/></div>
}
export default function CustomerBookingPreview({look,accountName,accountId,selectedKind,onKindChange}:{look:CustomerLook;accountName:string;accountId:string|null;selectedKind?:PreviewKind;onKindChange?:(kind:PreviewKind)=>void}) {
 const {data}=useAccountStyle(accountId)
 const defaultKind:PreviewKind=data?.style==='restaurant'?'restaurant':data?.style==='consult'?'consult':data?.style==='lesson'?'event':'salon'
 const [choice,setChoice]=useState<{accountId:string|null;kind:PreviewKind}|null>(null)
 const kind=selectedKind??(choice?.accountId===accountId?choice.kind:defaultKind)
 return <div className={styles.root}>
  <Select aria-label="見本の予約の種類" value={kind} options={PREVIEW_KINDS.map(value=>({value,label:labels[value]}))} onChange={value=>{setChoice({accountId,kind:value as PreviewKind});onKindChange?.(value as PreviewKind)}}/>
  <LiffPhoneFrame showHeader={false} accountName={accountName} label="お客さまの予約画面の見本">
   <BookingFrame key={JSON.stringify([accountId,kind,look,accountName])} look={look} kind={kind} accountName={accountName}/>
  </LiffPhoneFrame>
 </div>
}
