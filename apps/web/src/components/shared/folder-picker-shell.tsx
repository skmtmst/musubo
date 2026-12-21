'use client'
import type { ReactNode } from 'react'
import Dialog from './dialog'
import FolderPanel, { type FolderPanelRow } from './folder-panel'
import Select from './select'
import useNarrow from './use-picker-narrow'
import styles from './folder-picker-shell.module.css'

/** 受信箱・タグ選びで共通の幅640・左フォルダ列の窓を使う。 */
export default function FolderPickerShell({ title, onClose, rows, activeId, onFolder, search, children, footer, beforeFooter, sideNote, busy = false }: {
  title: string; onClose: () => void; rows: FolderPanelRow[]; activeId: string; onFolder: (id: string) => void
  search: ReactNode; children: ReactNode; footer: ReactNode; beforeFooter?: ReactNode; sideNote?: ReactNode; busy?: boolean
}) {
  const [panelRef, narrow] = useNarrow(560)
  return <Dialog open busy={busy} onCancel={onClose} title={title} designWidth={640} widthPreset="picker" designHeaderPadding="var(--tpl-inbox-tp-head-pad)" footer={<>
    <div ref={panelRef} className={styles.body}>
      {!narrow ? <div className={styles.side}><FolderPanel readOnly reserveCreateSpace={false} headingAfterAll disabled={busy} rows={rows} activeId={activeId} onSelect={onFolder} />{sideNote}</div> : null}
      <div className={styles.list}>
        {search}
        {narrow ? <Select disabled={busy} aria-label="候補のフォルダ" value={activeId} onChange={onFolder} options={rows.map((row) => ({ value: row.id, label: `${row.label}（${row.count ?? '—'}）` }))} /> : null}
        {narrow ? sideNote : null}
        {children}
      </div>
    </div>
    {beforeFooter}
    <div className={styles.foot}>{footer}</div>
  </>} />
}
