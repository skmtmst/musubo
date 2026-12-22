import type { HTMLAttributes, ReactNode } from 'react'
import styles from './dialog.module.css'
import rows from './dialog-content-row.module.css'

export function DialogFormRow({ children, layout, align, label, htmlFor }: { children: ReactNode; layout?: 'inline' | 'actions' | 'equal'; align?: 'center'; label?: string; htmlFor?: string }) {
  return <div className={styles.formRow} data-dialog-form-layout={layout} data-align={align}>
    {label && <label htmlFor={htmlFor} className={styles.formRowLabel}>{label}</label>}
    {children}
  </div>
}

/** 窓内のチェック・未設定情報の行。選択状態で面の色は変えない。 */
export function DialogContentRow({ children, tone, align, size, ...props }: { children: ReactNode; tone?: 'muted'; align?: 'start'; size?: 'account' } & Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'className'>) {
  return <div {...props} className={rows.row} data-dialog-content-row data-tone={tone} data-align={align} data-size={size}>{children}</div>
}
