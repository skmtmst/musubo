'use client'
import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import styles from './visit-stamps.module.css'

export type SettingRow<T extends string> = { id: T; icon: ReactNode; label: string; value: ReactNode }

/** 設定の一覧。今の内容を1行で読み、押すとその分だけを変える窓が開く。 */
export function SettingRows<T extends string>({ label, rows, onOpen }: { label: string; rows: SettingRow<T>[]; onOpen: (id: T) => void }) {
  return (
    <section className={`${styles.card} ${styles.settingRows}`} aria-label={label}>
      {rows.map(row => (
        <button key={row.id} type="button" className={styles.settingRow} onClick={() => onOpen(row.id)}>
          <span className={styles.settingIcon} aria-hidden="true">{row.icon}</span>
          <span className={styles.settingText}>
            <span className={styles.settingLabel}>{row.label}</span>
            <span className={styles.settingValue}>{row.value}</span>
          </span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      ))}
    </section>
  )
}
