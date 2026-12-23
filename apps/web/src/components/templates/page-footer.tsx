import type { ReactNode } from 'react'
import StickyBar from '@/components/shared/sticky-bar'
import styles from './page-templates.module.css'

/** 型が保存帯の置き場所と追従を持つ。画面は操作と状態だけを渡す。 */
export function PageFooter({ actions, destructive, leadAction, status, presentation, shadowInset, className }: {
  actions: ReactNode
  destructive?: ReactNode
  leadAction?: ReactNode
  status?: ReactNode
  presentation?: 'distribution'
  shadowInset?: boolean
  className?: string
}) {
  return <div className={[styles.footer, className].filter(Boolean).join(' ')} data-template-region="footer" data-shadow-inset={shadowInset || undefined}>
    <StickyBar actions={actions} destructive={destructive} leadAction={leadAction} status={status} presentation={presentation} />
  </div>
}
