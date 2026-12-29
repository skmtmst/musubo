import type { ReactNode } from 'react'
import styles from './tenant-detail.module.css'

export function KeyValueRow({ k, v }: { k: string; v: ReactNode }) {
  return <div className={styles.kv}><dt>{k}</dt><dd>{v}</dd></div>
}
