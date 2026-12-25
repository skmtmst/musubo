'use client'
import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import styles from './setting-rows.module.css'

export type SettingRow<T extends string> = { id: T; icon: ReactNode; label: string; value: ReactNode; /** 今の内容の前に出す色の見本。 */ color?: string }

/** 設定の一覧。今の内容を1行で読み、押すとその分だけを変える窓が開く。 */
export function SettingRows<T extends string>({ label, rows, onOpen }: { label: string; rows: SettingRow<T>[]; onOpen: (id: T) => void }) {
  return (
    <section className={styles.rows} aria-label={label}>
      {rows.map(row => (
        <button key={row.id} type="button" className={styles.row} onClick={() => onOpen(row.id)}>
          <span className={styles.icon} aria-hidden="true">{row.icon}</span>
          <span className={styles.text}>
            <span className={styles.label}>{row.label}</span>
            <span className={styles.value}>{row.color ? <span className={styles.dot} style={{ backgroundColor: row.color }} aria-hidden="true" /> : null}{row.value}</span>
          </span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      ))}
    </section>
  )
}
