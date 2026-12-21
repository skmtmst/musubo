import { Fragment, type ReactNode } from 'react'
import styles from './customer-info-panel.module.css'
import rowStyles from './customer-info-rows.module.css'

/** 顧客情報の読み取り用の行。編集の状態と保存は呼び出し元が持つ。 */
export function CustomerInfoRows({ rows }: { rows: Array<{ label: string; value: ReactNode; empty?: boolean }> }) {
  return <dl className={rowStyles.rows}>{rows.map(({ label, value, empty }) => <Fragment key={label}><dt>{label}</dt><dd>{typeof value === 'string' || typeof value === 'number' ? <span className={empty ? styles.emptyValue : styles.value} data-empty-value={empty ? '' : undefined} title={String(value)}>{value}</span> : value}</dd></Fragment>)}</dl>
}
