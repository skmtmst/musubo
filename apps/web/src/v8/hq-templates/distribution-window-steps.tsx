'use client'

/*
 * 配る窓の中身（Pen hq-distribute-popup：① ybMxN・② C8foki・③ d9aVJ・④ G5s6Fy・足した状態 E19N3U）。
 * 見た目だけを持ち、選ぶ・確かめる・配るの動きは呼ぶ側（統括のひな形の画面）が持つ。
 */
import type { ReactNode } from 'react'
import { RotateCw } from 'lucide-react'
import Button from '@/components/shared/button'
import Checkbox from '@/components/shared/checkbox'
import Notice from '@/components/shared/notice'
import SearchField from '@/components/shared/search-field'
import StatusBadge, { type StatusBadgeTone } from '@/components/shared/status-badge'
import { FolderDotName, type FolderDotFolder } from '@/components/shared/folder-dot'
import styles from './distribution-window.module.css'

export type WindowAccount = { id: string; name: string; folder?: FolderDotFolder | null }

function AccountName({ account, htmlFor }: { account: WindowAccount; htmlFor?: string }) {
  const text = <span className={styles.name} title={account.name}>{account.name}</span>
  return <FolderDotName folder={account.folder}>{htmlFor ? <label htmlFor={htmlFor}>{text}</label> : text}</FolderDotName>
}

/* ① 選ぶ：左にアカウントのフォルダ、右に「選んだ n アカウント」・探す・表（アカウント／配布状況）。 */
export function ChooseStep({ folders, collapsedFolders, accounts, selected, busy, search, onSearch, onToggle, onToggleAll, status, rowAction, rowDetail }: {
  folders?: ReactNode; collapsedFolders?: ReactNode
  accounts: WindowAccount[]; selected: string[]; busy: boolean
  search: string; onSearch: (value: string) => void
  onToggle: (id: string, checked: boolean) => void; onToggleAll: (checked: boolean) => void
  status: (id: string) => { label: string; tone: StatusBadgeTone } | null
  /** 選んだ行の右端（［本文を変更する］）。 */
  rowAction?: (id: string) => ReactNode
  /** 行の下に開く欄（そのアカウントに配る本文）。 */
  rowDetail?: (id: string) => ReactNode
}) {
  const allOn = accounts.length > 0 && accounts.every((account) => selected.includes(account.id))
  const someOn = accounts.some((account) => selected.includes(account.id))
  return <div className={styles.choose} data-window-step="choose">
    {folders ? <div className={styles.folders}>{folders}</div> : null}
    <div className={styles.chooseMain}>
      <div className={styles.chooseBar}>
        <strong className={styles.count} aria-live="polite">{`選んだ ${selected.length} アカウント`}</strong>
        <span className={styles.search}><SearchField aria-label="アカウントを検索" placeholder="アカウント名で探す" value={search} onChange={onSearch} onClear={() => onSearch('')} /></span>
        {collapsedFolders ? <span className={styles.collapsedFolders}>{collapsedFolders}</span> : null}
      </div>
      <table className={styles.table}>
        <colgroup><col className={styles.colCheck} /><col /><col className={styles.colStatus} /><col className={styles.colAction} /></colgroup>
        <thead><tr>
          <th><Checkbox aria-label="表示中のアカウントをすべて選ぶ" checked={allOn} indeterminate={someOn && !allOn} disabled={busy || accounts.length === 0} onCheckedChange={onToggleAll} /></th>
          <th>アカウント</th><th>配布状況</th><th><span className={styles.srOnly}>操作</span></th>
        </tr></thead>
        <tbody>{accounts.map((account) => {
          const on = selected.includes(account.id)
          const state = status(account.id)
          const detail = on ? rowDetail?.(account.id) : null
          return [
            <tr key={account.id} data-selected={on || undefined}>
              <td><Checkbox id={`hq-dist-${account.id}`} aria-label={account.name} checked={on} disabled={busy} onCheckedChange={(checked) => onToggle(account.id, checked)} /></td>
              <td><AccountName account={account} htmlFor={`hq-dist-${account.id}`} /></td>
              <td>{state ? <StatusBadge size="compact" tone={state.tone}>{state.label}</StatusBadge> : <span className={styles.faint}>確認しています…</span>}</td>
              <td className={styles.actionCell}>{on ? rowAction?.(account.id) : null}</td>
            </tr>,
            detail ? <tr key={`${account.id}-detail`} className={styles.detailRow}><td /><td colSpan={3}>{detail}</td></tr> : null,
          ]
        })}</tbody>
      </table>
      {!accounts.length ? <p className={styles.empty}>選択できるアカウントがありません。</p> : null}
    </div>
  </div>
}

export type ConfirmRow = { account: WindowAccount; item: ReactNode; version: string; mode: ReactNode; warnings?: string[]
  extras?: Array<{ key: string; name: ReactNode; kind: string; version: string; mode: ReactNode }> }

/* ② 確かめる：「n アカウントへ配ります」・一括の配布方法・表（アカウント／項目／配布先の版／配布方法）。 */
export function ConfirmStep({ count, bulk, duplicateCount, rows, expired, children }: {
  count: number; bulk: ReactNode; duplicateCount: number; rows: ConfirmRow[]; expired: boolean; children?: ReactNode
}) {
  return <div className={styles.stack} data-window-step="confirm">
    <div className={styles.confirmBar}><strong className={styles.lead}>{`${count} アカウントへ配ります`}</strong><span className={styles.bulk}>{bulk}</span></div>
    {expired ? <Notice tone="warn" message="確認の有効期限が切れました。アカウントの今の版をもう一度確かめてください。" />
      : duplicateCount > 0 ? <Notice tone="warn" message={`同じ名前のひな形があるアカウントが ${duplicateCount} つあります。上書きするか、別名で作るかを選んでください。`} /> : null}
    <div className={styles.box}><table className={styles.table}>
      <colgroup><col /><col className={styles.colItem} /><col className={styles.colVersion} /><col className={styles.colMode} /></colgroup>
      <thead><tr><th>アカウント</th><th>項目</th><th>配布先の版</th><th>配布方法</th></tr></thead>
      <tbody>{rows.map((row) => [
        <tr key={row.account.id}>
          <td><AccountName account={row.account} />{row.warnings?.map((warning) => <Notice key={warning} tone="warn">{warning}</Notice>)}</td>
          <td>{row.item}</td><td className={styles.secondary}>{row.version}</td><td>{row.mode}</td>
        </tr>,
        ...(row.extras ?? []).map((extra) => <tr key={`${row.account.id}-${extra.key}`} className={styles.subRow}>
          <td><span className={styles.sub}>参照先：{extra.name}</span></td><td>{extra.kind}</td><td className={styles.secondary}>{extra.version}</td><td>{extra.mode}</td>
        </tr>),
      ])}</tbody>
    </table></div>
    <p className={styles.note}>配る直前に版をもう一度確かめます。配る先で直していたら、そのアカウントには配りません。</p>
    {children}
  </div>
}

export type OutcomeRow = { account: WindowAccount; state: 'succeeded' | 'running' | 'waiting' | 'failed'; detail?: string; action?: ReactNode }
const OUTCOME: Record<OutcomeRow['state'], { label: string; tone: StatusBadgeTone }> = {
  succeeded: { label: '成功', tone: 'success' }, running: { label: '配っています', tone: 'info' },
  waiting: { label: '順番待ち', tone: 'neutral' }, failed: { label: '失敗', tone: 'danger' },
}

function OutcomeTable({ rows }: { rows: OutcomeRow[] }) {
  return <div className={styles.box}><table className={styles.table}>
    <colgroup><col /><col className={styles.colResult} /><col /></colgroup>
    <thead><tr><th>アカウント</th><th>結果</th><th><span className={styles.srOnly}>内容</span></th></tr></thead>
    <tbody>{rows.map((row) => <tr key={row.account.id}>
      <td><AccountName account={row.account} /></td>
      <td><StatusBadge size="compact" tone={OUTCOME[row.state].tone}>{OUTCOME[row.state].label}</StatusBadge></td>
      <td><span className={row.state === 'failed' ? styles.reason : styles.secondary}>{row.detail}</span>{row.action ? <span className={styles.rowAction}>{row.action}</span> : null}</td>
    </tr>)}</tbody>
  </table></div>
}

/* ③ 配る：進み具合と行ごとの結果。結果がまだ分からないときは確かめ直すだけ（配り直さない）。 */
export function RunStep({ finished, total, rows, unknown, busy, onRecheck }: {
  finished: number; total: number; rows: OutcomeRow[]; unknown: boolean; busy: boolean; onRecheck: () => void
}) {
  return <div className={styles.stack} data-window-step="run">
    <div className={styles.progressHead}><strong className={styles.lead}>配布の進み具合</strong><span>{`${finished} / ${total}`}</span></div>
    <div className={styles.track} role="progressbar" aria-label="配布の進み具合" aria-valuemin={0} aria-valuemax={total} aria-valuenow={finished}><span className={styles.fill} style={{ width: `${total ? Math.min(100, finished / total * 100) : 0}%` }} /></div>
    {unknown ? <div className={styles.unknown}><p>結果を確認しています。分かるまで配り直しません。</p><Button disabled={busy} busy={busy} busyLabel="処理中…" onClick={onRecheck}>結果を確かめ直す</Button></div> : <OutcomeTable rows={rows} />}
    <p className={styles.note}>配っている間は、この窓を閉じられません。</p>
  </div>
}

/* ④ 結果：成功・失敗の数、行ごとの結果、失敗した行のやり直し。 */
export function ResultStep({ succeeded, failed, rows, counts }: { succeeded: number; failed: number; rows: OutcomeRow[]; counts: string }) {
  return <div className={styles.stack} data-window-step="result">
    <div className={styles.totals}>
      <span>成功<strong className={styles.total}>{succeeded}</strong>アカウント</span>
      <span>失敗<strong className={`${styles.total} ${failed ? styles.totalDanger : ''}`}>{failed}</strong>アカウント</span>
    </div>
    <OutcomeTable rows={rows} />
    <p className={styles.note}>{`${counts}成功したアカウントはそのまま残ります。`}</p>
  </div>
}

export function RetryIcon() { return <RotateCw size={16} aria-hidden="true" /> }
