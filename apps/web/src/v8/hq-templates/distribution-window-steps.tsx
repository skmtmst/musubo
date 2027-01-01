'use client'

/*
 * 配る窓の中身（Pen hq-distribute-popup：① ybMxN・② C8foki・③ d9aVJ・④ G5s6Fy・足した状態 E19N3U）。
 * 見た目だけを持ち、選ぶ・確かめる・配るの動きは呼ぶ側（統括のひな形の画面）が持つ。
 */
import type { ReactNode } from 'react'
import { RotateCw, Users } from 'lucide-react'
import Button from '@/components/shared/button'
import Checkbox from '@/components/shared/checkbox'
import Notice from '@/components/shared/notice'
import ListToolbar, { ListToolbarLeading } from '@/components/shared/list-toolbar'
import EmptyList from '@/components/shared/empty-list'
import ListState from '@/components/shared/list-state'
import { DataTable, TableHeadRow, Th, Tr, Td } from '@/components/shared/table'
import { DistributionProgress } from '@/components/shared/distribution-table'
import StatusBadge, { type StatusBadgeTone } from '@/components/shared/status-badge'
import { FolderDotName, type FolderDotFolder } from '@/components/shared/folder-dot'
import styles from './distribution-window.module.css'

export type WindowAccount = { id: string; name: string; folder?: FolderDotFolder | null }

function AccountName({ account }: { account: WindowAccount }) {
  return <FolderDotName folder={account.folder}><span className={styles.name} title={account.name}>{account.name}</span></FolderDotName>
}

/* ① 選ぶ：左にアカウントのフォルダ、右に「選んだ n アカウント」・探す・表（アカウント／配布状況）。 */
export function ChooseStep({ folders, collapsedFolders, accounts, loading = false, selected, busy, search, onSearch, onToggle, onToggleAll, status, rowAction, rowDetail }: {
  folders?: ReactNode; collapsedFolders?: ReactNode
  accounts: WindowAccount[]; selected: string[]; busy: boolean
  /** アカウントをまだ読んでいる間。0件と決めつけない。 */
  loading?: boolean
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
      <ListToolbarLeading persistent leading={<strong className={styles.count} aria-live="polite">{`選んだ ${selected.length} アカウント`}</strong>}>
        <ListToolbar search={{ placeholder: 'アカウント名で探す', label: 'アカウントを検索', value: search, onChange: onSearch, width: 200 }} filters={collapsedFolders ? <span className={styles.collapsedFolders}>{collapsedFolders}</span> : undefined} />
      </ListToolbarLeading>
      {accounts.length ? <DataTable aria-label="配るアカウント" columnWeights={[0.8, 3, 3]}>
        <thead><TableHeadRow>
          <Th columnKind="check"><Checkbox aria-label="表示中のアカウントをすべて選ぶ" checked={allOn} indeterminate={someOn && !allOn} disabled={busy} onCheckedChange={onToggleAll} /></Th>
          <Th>アカウント</Th><Th>配布状況</Th>
        </TableHeadRow></thead>
        <tbody>{accounts.map((account) => {
          const on = selected.includes(account.id)
          const state = status(account.id)
          const detail = on ? rowDetail?.(account.id) : null
          return [
            <Tr key={account.id} selected={on} data-row-id={account.id}>
              <Td columnKind="check"><Checkbox id={`hq-dist-${account.id}`} aria-label={account.name} checked={on} disabled={busy} onCheckedChange={(checked) => onToggle(account.id, checked)} /></Td>
              <Td><AccountName account={account} /></Td>
              <Td><span className={styles.cellPair}>{state ? <StatusBadge size="compact" tone={state.tone}>{state.label}</StatusBadge> : <span className={styles.faint}>確認しています…</span>}{on ? rowAction?.(account.id) : null}</span></Td>
            </Tr>,
            detail ? <Tr key={`${account.id}-detail`}><Td /><Td colSpan={2}>{detail}</Td></Tr> : null,
          ]
        })}</tbody>
      </DataTable> : loading ? <ListState kind="loading" title="アカウントを読み込んでいます" /> : <EmptyList icon={<Users size={20} aria-hidden="true" />} title="選択できるアカウントがありません" description="アカウントを登録すると、ここから配れます" filtered={Boolean(search)} onClearFilters={search ? () => onSearch('') : undefined} />}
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
    <ListToolbarLeading persistent leading={<strong className={styles.count}>{`${count} アカウントへ配ります`}</strong>}><ListToolbar trailing={bulk} /></ListToolbarLeading>
    {expired ? <Notice tone="warn" message="確認の有効期限が切れました。アカウントの今の版をもう一度確かめてください。" />
      : duplicateCount > 0 ? <Notice tone="warn" message={`同じ名前のひな形があるアカウントが ${duplicateCount} つあります。上書きするか、別名で作るかを選んでください。`} /> : null}
    <DataTable aria-label="配る内容" columnWeights={[3, 2.2, 1.6, 2]} mobileMinWidth="640px">
      <thead><TableHeadRow><Th>アカウント</Th><Th>項目</Th><Th>配布先の版</Th><Th>配布方法</Th></TableHeadRow></thead>
      <tbody>{rows.map((row) => [
        <Tr key={row.account.id}>
          <Td><AccountName account={row.account} />{row.warnings?.map((warning) => <Notice key={warning} tone="warn" className="mt-2">{warning}</Notice>)}</Td>
          <Td>{row.item}</Td><Td><span className={styles.secondary}>{row.version}</span></Td><Td>{row.mode}</Td>
        </Tr>,
        ...(row.extras ?? []).map((extra) => <Tr key={`${row.account.id}-${extra.key}`}>
          <Td><span className={styles.sub}>参照先：{extra.name}</span></Td><Td>{extra.kind}</Td><Td><span className={styles.secondary}>{extra.version}</span></Td><Td>{extra.mode}</Td>
        </Tr>),
      ])}</tbody>
    </DataTable>
    <p className={styles.note}>配る直前に版をもう一度確かめます。配る先で直していたら、そのアカウントには配りません。</p>
    {children}
  </div>
}

export type PlanColumn = { key: string; label: string; weight: number }
export type PlanRow = { account: WindowAccount; cells: Record<string, ReactNode> }

/* ② 確かめる（版や配布方法を選ばない物）：「…を配ります」と、アカウントごとの今回配る中身の表。 */
export function PlanStep({ lead, columns, rows }: { lead: string; columns: PlanColumn[]; rows: PlanRow[] }) {
  return <div className={styles.stack} data-window-step="confirm">
    <ListToolbarLeading persistent leading={<strong className={styles.count}>{lead}</strong>}><ListToolbar /></ListToolbarLeading>
    <DataTable aria-label="配る内容" columnWeights={[3, ...columns.map((column) => column.weight)]}>
      <thead><TableHeadRow><Th>アカウント</Th>{columns.map((column) => <Th key={column.key}>{column.label}</Th>)}</TableHeadRow></thead>
      <tbody>{rows.map((row) => <Tr key={row.account.id}>
        <Td><AccountName account={row.account} /></Td>
        {columns.map((column) => <Td key={column.key}><span className={styles.secondary}>{row.cells[column.key]}</span></Td>)}
      </Tr>)}</tbody>
    </DataTable>
  </div>
}

export type OutcomeRow = { account: WindowAccount; state: 'succeeded' | 'running' | 'waiting' | 'failed'; detail?: string; action?: ReactNode }
const OUTCOME: Record<OutcomeRow['state'], { label: string; tone: StatusBadgeTone }> = {
  succeeded: { label: '成功', tone: 'success' }, running: { label: '配っています', tone: 'info' },
  waiting: { label: '順番待ち', tone: 'neutral' }, failed: { label: '失敗', tone: 'danger' },
}

function OutcomeTable({ rows }: { rows: OutcomeRow[] }) {
  return <DataTable aria-label="配った結果" columnWeights={[1.2, 3]}>
    <thead><TableHeadRow><Th>アカウント</Th><Th>結果</Th></TableHeadRow></thead>
    <tbody>{rows.map((row) => <Tr key={row.account.id}>
      <Td><AccountName account={row.account} /></Td>
      <Td><span className={styles.cellPair}><span className={styles.outcome}><StatusBadge size="compact" tone={OUTCOME[row.state].tone}>{OUTCOME[row.state].label}</StatusBadge>{row.detail ? <span className={row.state === 'failed' ? styles.reason : styles.secondary}>{row.detail}</span> : null}</span>{row.action ? <span className={styles.rowAction}>{row.action}</span> : null}</span></Td>
    </Tr>)}</tbody>
  </DataTable>
}

/* ③ 配る：進み具合と行ごとの結果。結果がまだ分からないときは確かめ直すだけ（配り直さない）。 */
export function RunStep({ finished, total, rows, unknown, busy, onRecheck }: {
  finished: number; total: number; rows: OutcomeRow[]; unknown: boolean; busy: boolean
  /** 結果をサーバーへ聞き直す。画面の中で配り切る流れ（バナー）では渡さない。 */
  onRecheck?: () => void
}) {
  return <div className={styles.stack} data-window-step="run">
    <DistributionProgress finished={finished} total={total} action={onRecheck && !unknown && finished < total ? <Button size="inline" variant="text" disabled={busy} busy={busy} busyLabel="処理中…" onClick={onRecheck}>結果を確かめ直す</Button> : undefined}>
      {unknown ? <div className={styles.unknown}><p className={styles.unknownText}>結果を確認しています。分かるまで配り直しません。</p><Button disabled={busy} busy={busy} busyLabel="処理中…" onClick={onRecheck}>結果を確かめ直す</Button></div> : null}
    </DistributionProgress>
    {unknown ? null : <OutcomeTable rows={rows} />}
    <p className={styles.note}>配っている間は、この窓を閉じられません。</p>
  </div>
}

/* ④ 結果：成功・失敗の数、行ごとの結果、失敗した行のやり直し。 */
export function ResultStep({ succeeded, failed, rows, counts, note }: { succeeded: number; failed: number; rows: OutcomeRow[]; counts: string
  /** 下の注記。渡さないときは件数のあとに「成功したアカウントはそのまま残ります。」 */
  note?: string }) {
  return <div className={styles.stack} data-window-step="result">
    <div className={styles.totals}>
      <span>成功<strong className={styles.total}>{succeeded}</strong>アカウント</span>
      <span>失敗<strong className={`${styles.total} ${failed ? styles.totalDanger : ''}`}>{failed}</strong>アカウント</span>
    </div>
    <OutcomeTable rows={rows} />
    <p className={styles.note}>{note ?? `${counts}成功したアカウントはそのまま残ります。`}</p>
  </div>
}

export function RetryIcon() { return <RotateCw size={16} aria-hidden="true" /> }
