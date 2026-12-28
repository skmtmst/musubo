'use client'

import { useCallback, useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { formatDate, opsCall } from '@/components/ops/ops-ui'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import { RowActions } from '@/components/shared/row-actions'
import StatusBadge from '@/components/shared/status-badge'
import styles from '@/v8/agency/agency.module.css'
import { addPattern, baseWord, deletePattern, loadPatterns, percentWord, periodWord, savePattern, setStandardPattern, tierWord, type RewardPattern } from '@/v8/agency/public/kit/index'
import { PatternDialog } from './agency-dialogs'
import { OPS_READONLY_LOCK_REASON, useOpsReadOnlyState } from './use-ops-read-only'
import { OpsListPage } from './list-page'
import AgencyTabs from './agency-tabs'

type Opened = { kind: 'new' | 'copy' | 'edit' | 'standard' | 'delete'; pattern?: RewardPattern }

/** 代理店の報酬の条件を、名前を付けて並べておく。代理店を追加する時に、ここから1つ選ぶ。 */
export default function RewardPatterns() {
  const access = useOpsReadOnlyState()
  const lock = access === 'readonly' ? OPS_READONLY_LOCK_REASON : undefined
  const [rows, setRows] = useState<RewardPattern[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [opened, setOpened] = useState<Opened | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null)
  const load = useCallback(async () => {
    setFailed(false)
    try { setRows(await loadPatterns()) } catch { setFailed(true) }
  }, [])
  useEffect(() => { void load() }, [load])

  const saved = (work: Promise<unknown>, text: string) => work.then(async () => { setOpened(null); setNotice({ tone: 'success', text }); await load() })
  const act = async (work: Promise<unknown>, text: string) => {
    setBusy(true)
    const result = await opsCall(saved(work, text).then(() => ({ success: true as const })))
    if (!result.success) { setOpened(null); setNotice({ tone: 'danger', text: result.error }) }
    setBusy(false)
  }
  const target = opened?.pattern
  const create = <Button variant="primary" lockedReason={lock} disabled={access === 'unknown'} onClick={() => setOpened({ kind: 'new' })}><Plus aria-hidden="true" />パターンを作る</Button>

  return <OpsListPage title="代理店" help="代理店ごとに登録リンクを渡し、紹介で始まった契約の報酬を計算します。" tabs={<AgencyTabs current="patterns" />} tableInset
    actions={rows?.length ? create : undefined} notice={notice ? <Notice tone={notice.tone} message={notice.text} /> : undefined}>
    {failed ? <ListState kind="error" title="報酬パターンを表示できませんでした" onRetry={() => load()} />
      : !rows ? <ListState kind="loading" title="報酬パターンを読み込んでいます" />
      : rows.length === 0 ? <ListState kind="empty" title="報酬パターンはまだありません" description="作ると、代理店を追加する時に選べます。決めるまで、報酬は計算しません。" action={create} />
      : <ul className={styles.lines} aria-label="報酬パターン">
        {rows.map((row) => <li key={row.id} className={styles.line}>
          <span className={styles.pattern}>
            <span className={styles.patternName}><strong>{row.name}</strong>{row.standard ? <StatusBadge size="compact" tone="success">標準</StatusBadge> : null}</span>
            <span>{`${percentWord(row.percent)}・${baseWord(row)}・${periodWord(row)}`}</span>
            {row.tiers.length ? <span>{`紹介が ${tierWord(row)}`}</span> : null}
            <span>{row.agencies ? `代理店 ${row.agencies} 社が使っています` : 'まだ使っている代理店はありません'}{`・${formatDate(row.updatedAt).replace(/-/g, '/')} に変更`}</span>
          </span>
          <RowActions subjectName={row.name} menuButtonProps={{ disabled: access !== 'writer' }} menuItems={[
            { id: 'edit', label: '変更する', onSelect: () => setOpened({ kind: 'edit', pattern: row }) },
            { id: 'copy', label: '写して作る', onSelect: () => setOpened({ kind: 'copy', pattern: row }) },
            ...(row.standard ? [] : [{ id: 'standard', label: '標準にする', onSelect: () => setOpened({ kind: 'standard', pattern: row }) }]),
            { id: 'delete', label: '削除する', tone: 'danger' as const, disabled: row.agencies > 0 || row.standard, disabledReason: row.agencies > 0 ? '使っている代理店があります' : '標準のパターンは消せません', onSelect: () => setOpened({ kind: 'delete', pattern: row }) },
          ]} />
        </li>)}
      </ul>}
    {opened?.kind === 'new' || opened?.kind === 'copy' ? <PatternDialog from={target} first={rows?.length === 0} onSave={(input) => saved(addPattern(input), 'パターンを作りました')} onClose={() => setOpened(null)} /> : null}
    {opened?.kind === 'edit' && target ? <PatternDialog current={target} onSave={(input) => saved(savePattern(target.id, input), 'パターンを変えました')} onClose={() => setOpened(null)} /> : null}
    <ConfirmDialog open={opened?.kind === 'standard'} title={`「${target?.name ?? ''}」を標準にしますか？`} description="代理店を追加する時に、最初から選ばれます。いまの代理店のパターンは変わりません。" confirmLabel="標準にする" busy={busy} onConfirm={() => void act(setStandardPattern(target!.id), '標準を変えました')} onCancel={() => setOpened(null)} />
    <ConfirmDialog open={opened?.kind === 'delete'} destructive title={`「${target?.name ?? ''}」を削除しますか？`} description="選べなくなります。これまでに計算した報酬は変わりません。" confirmLabel="削除する" busy={busy} onConfirm={() => void act(deletePattern(target!.id), '削除しました')} onCancel={() => setOpened(null)} />
  </OpsListPage>
}
