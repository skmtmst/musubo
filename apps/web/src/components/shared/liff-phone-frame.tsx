'use client'
import { usePhonePreviewScale } from './use-phone-preview-scale'
import { PhonePreviewScale } from './phone-preview-scale'
import TruncatedText from './truncated-text'
import {createContext,useContext,type AriaRole,type CSSProperties,type ReactNode} from 'react'
import { BatteryFull, Signal, Wifi, X, MoreHorizontal } from 'lucide-react'
import styles from './liff-phone-frame.module.css'
export const LiffPhoneHeightContext=createContext<'standard'|'compact'>('compact')
export default function LiffPhoneFrame({ size="compact",heightMode,showHeader=true,children, title = 'ご予約', accountName = 'musubo', caption, role, step, steps = ['メニュー', '担当', '日時', '確認'], footer, accent, label = 'お客さまの予約画面の見本', deviceLabel }: {
  size?:"compact"|"full";heightMode?:'standard'|'compact';scaleToFit?:boolean;compact?:boolean;showHeader?:boolean;children: ReactNode; role?: AriaRole; title?: string; accountName?: string; caption?: string; step?: number; steps?: string[]; footer?: ReactNode; accent?: string | null; label?: string; deviceLabel?: string
}) {
  const inheritedHeight=useContext(LiffPhoneHeightContext), mode=heightMode??(size==='full'?'standard':inheritedHeight)
  const deviceName = deviceLabel?.trim() || undefined
  const scaled=usePhonePreviewScale(size!=="full", mode==='compact'?'content':'fixed')
  return <section ref={scaled.ref} role={role} className={styles.root} aria-label={label} data-liff-phone-frame>
    {caption ? <p className={styles.caption}>{caption}</p> : null}
    <PhonePreviewScale enabled={size!=="full"} scale={scaled.scale}><div className={styles.phone} data-size={size} data-height-mode={mode} role={deviceName ? 'group' : undefined} aria-label={deviceName} data-line-preview-part="device-frame" style={{ height: mode==='compact'?scaled.height:undefined, ...(accent ? { '--fe-phone-main': accent, '--v8-liff-primary': accent } : {}) } as CSSProperties}>
      {/* 通常は操作の手前まで器を伸ばし、お客さまの見え方では本物の比率を保つ。 */}
      <div className={styles.screen}>
      <div className={styles.status}><span className={styles.time}>9:41</span><span className={styles.island} aria-hidden="true" /><span className={styles.statusIcons} aria-hidden="true"><Signal size={16} strokeWidth={1.8}/><Wifi size={16} strokeWidth={1.8}/><BatteryFull size={20} strokeWidth={1.8}/></span></div>
      {showHeader ? <div className={styles.bar}><X size={16} aria-hidden="true"/><span className={styles.barTitle}><TruncatedText className={styles.barMain} value={title} /><span className={styles.barShop}>{accountName}</span></span><MoreHorizontal size={20} aria-hidden="true"/></div> : null}
      {step !== undefined ? <div className={styles.steps} aria-label="予約の進み具合">{steps.map((name, i) => <span key={name} className={styles.step} data-state={i + 1 < step ? 'done' : i + 1 === step ? 'now' : 'idle'} aria-current={i + 1 === step ? 'step' : undefined}><span className={styles.stepLine}/><span className={styles.stepLabel}>{i + 1} {name}</span></span>)}</div> : null}
      <div className={styles.content} data-phone-preview-content>{children}</div>
      {footer}
      <div className={styles.home} aria-hidden="true"><span/></div>
      </div>
    </div>
  </PhonePreviewScale></section>
}
