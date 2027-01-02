'use client'

import { forwardRef, useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { User, IdCard, Braces, Calendar, Ellipsis, Store, Phone, Link } from 'lucide-react'
import styles from './message-insert-row.module.css'
import { usePermissionLockTip } from './permission-lock-tip'
import MenuPortal from './menu-portal'
import HelpTip from './help-tip'

export type MessageInsertKind = 'name' | 'field' | 'var' | 'date' | 'other' | 'store' | 'phone' | 'link'
const ICONS = { name: User, field: IdCard, var: Braces, date: Calendar, other: Ellipsis, store: Store, phone: Phone, link: Link }
/** 店・統括の種類と処理だけを渡す。見た目は本文の枠内で共通。 */
export const MessageInsertButton = forwardRef<HTMLButtonElement, {
  kind: MessageInsertKind; label: ReactNode; onClick: () => void; disabled?: boolean
  title?: string; expanded?: boolean; lockedReason?: string; 'aria-describedby'?: string
}>(function MessageInsertButton({ kind, label, onClick, disabled, title, expanded, lockedReason, 'aria-describedby': describedBy }, ref: Ref<HTMLButtonElement>) {
  const Icon = ICONS[kind]
  const lock = usePermissionLockTip<HTMLButtonElement>(lockedReason, describedBy)
  const setRef = (element: HTMLButtonElement | null) => {
    lock.ref.current = element
    if (typeof ref === 'function') ref(element)
    else if (ref) ref.current = element
  }
  return <><button ref={setRef} type="button" data-message-insert-button={kind} className={styles.button} onClick={onClick} disabled={disabled} aria-describedby={describedBy} {...lock.handlers} title={lockedReason ? undefined : title} aria-expanded={expanded} aria-haspopup={expanded === undefined ? undefined : 'menu'}><Icon aria-hidden="true" />{label}</button>{lock.node}</>
})
/** moreFirst：広いときは「その他」に畳む項目を先に並べる（統括の店の差し込み・絵 ）。狭いときは今までどおり末尾の「その他」。 */
export default function MessageInsertRow({ children, count, more, readOnly = false, moreFirst = false, hideLabel = false, inline = false }: { children: ReactNode; count?: ReactNode; more?: ReactNode; readOnly?: boolean; moreFirst?: boolean; hideLabel?: boolean; /** 1行の欄の右の中に置く。段も区切り線も足さない。 */ inline?: boolean }) {
  const rowRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const [narrow, setNarrow] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const body = rowRef.current?.closest('[data-message-body]')
    if (!body || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width <= 560))
    observer.observe(body)
    return () => observer.disconnect()
  }, [])
  return <div ref={rowRef} data-message-insert-row data-button-row={(hideLabel && !inline) || undefined} data-inline={inline || undefined} className={styles.row} role="group" aria-label={readOnly ? '文字数' : '利用できる差し込み項目'}>
    {readOnly ? null : <div className={styles.controls}>{hideLabel ? null : <span className={styles.label}>差し込む</span>}
      {more && moreFirst && !narrow ? <div className={styles.controls}>{more}</div> : null}
      {children}
      {more ? narrow ? <MessageInsertButton ref={moreRef} kind="other" label="その他" expanded={open} onClick={() => setOpen(value => !value)} /> : moreFirst ? null : <div className={styles.controls}>{more}</div> : null}
    </div>}
    {count === undefined ? null : <span data-message-character-count className={styles.count}>{count}{!readOnly ? <HelpTip label="文字数の数え方">「名前」は8文字として数えます。送るときは友だちの名前に置き換わるため、実際の長さは人によって変わります。</HelpTip> : null}</span>}
    {!readOnly && more && narrow ? <MenuPortal open={open} getAnchor={() => moreRef.current} onClose={() => setOpen(false)}><div className={styles.more} role="group" aria-label="その他の差し込み">{more}</div></MenuPortal> : null}
  </div>
}
/** 本文の入力欄と差し込み行を1つの枠に置く。 */
export function MessageBody({ children }: { children: ReactNode }) {
  return <div data-input-field data-message-body className={styles.body}>{children}</div>
}
/** 1行の入力欄と、その右の中の差し込む口。枠は外側の MessageBody が持つ。 */
export function SingleLineInsertBody({ children }: { children: ReactNode }) {
  return <div className={styles.singleLine}>{children}</div>
}
