'use client'

import { useEffect, useRef, useState } from 'react'
import { Steps } from '@/components/templates/steps'
import { formatNumber } from '@/lib/format'
import { ApiError, extractApiErrorMessage } from '@/lib/api'
import { japaneseDetailOf } from './api-error-message'
import Button from './button'
import Dialog, { DialogActions } from './dialog'
import FolderSelect from './folder-select'
import styles from './bulk-run-dialog.module.css'

/**
 * 1件ずつの API が失敗したときに、結果の欄へ出す言葉。権限と版の守りは決まった言葉にし、
 * 日本語の説明が返ってきたときだけそのまま出す（「API error: 405」のような機械向けの言葉は出さない）。
 * 画面が投げた日本語の理由も、共通の読み取り口を通して同じ基準で出す。
 */
export function bulkFailureReason(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError && cause.status === 403) return 'この操作を行う権限がありません'
  if (cause instanceof ApiError && cause.status === 409) return 'ほかの人が先に変えました。読み直してください'
  if (cause instanceof ApiError) return japaneseDetailOf(cause) || fallback
  const detail = extractApiErrorMessage(JSON.stringify({ error: cause instanceof Error ? cause.message : '' }), 400)
  return /[\u3040-\u30ff\u4e00-\u9fff]/.test(detail) ? detail : fallback
}

/*
 * まとめて操作の窓。一覧の左はしの四角で選んだ行に、1つの操作をまとめて行う。
 *
 * 手順は「操作を選ぶ（一括の帯のボタン）→ 確かめる → 結果」。実行は1件ずつ、
 * 画面の今の1件用の口をそのまま呼ぶ（権限・版・確認の守りは今のまま）。
 * 失敗した物は理由つきで残し、失敗した分だけやり直せる。閉じると、失敗した分だけが
 * 選ばれた状態に戻る（onFinish）。
 *
 * 公開・送信・配布・有効にする、はここへ入れない（1件ずつ確かめる操作）。
 */

export type BulkRunAction<T> = {
  /** 帯のボタン・窓の題に使う短い名前（「フォルダへ移す」「停止する」「保管する」「削除する」）。 */
  label: string
  /** 選んだ中で効く行。効かない行は数えず、確かめる段で件数を分けて出す。 */
  applies?: (target: T) => boolean
  /** 効かない行の理由（「もう停止しています」など）。 */
  skipReason?: string
  /** 削除など元に戻せない操作。赤い実行ボタンと注意の一文を出す。 */
  destructive?: boolean
  /** 確かめる段に出す一文（例：「回答は残ります」）。 */
  note?: string
  /** 移す先のフォルダを選ばせる。 */
  folders?: { value: string; label: string }[]
  /** 1件ぶんを実行する。失敗は Error(理由) を投げる。 */
  run: (target: T, context: { folderId: string }) => Promise<void>
}

export default function BulkRunDialog<T>({ noun, targets, getId, getName, action, onFinish, onClose }: {
  /** 対象の呼び名（「回答フォーム」）。 */
  noun: string
  targets: T[]
  getId: (target: T) => string
  getName: (target: T) => string
  action: BulkRunAction<T>
  /** 1回でも実行したら呼ぶ。成功した物と、まだ残っている（失敗した）物の ID。 */
  onFinish: (result: { succeededIds: string[]; failedIds: string[] }) => void
  onClose: () => void
}) {
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const [pending, setPending] = useState<T[]>(() => targets.filter(target => action.applies?.(target) ?? true))
  const skipped = targets.length - targets.filter(target => action.applies?.(target) ?? true).length
  const [folderId, setFolderId] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [result, setResult] = useState<{ succeeded: T[]; failed: { target: T; reason: string }[] } | null>(null)
  const needsFolder = Boolean(action.folders)

  const run = async () => {
    if (busy || pending.length === 0 || (needsFolder && !folderId)) return
    setBusy(true)
    setProgress(0)
    const succeeded: T[] = []
    const failed: { target: T; reason: string }[] = []
    for (const target of pending) {
      try {
        await action.run(target, { folderId })
        succeeded.push(target)
      } catch (cause) {
        failed.push({ target, reason: bulkFailureReason(cause, 'できませんでした') })
      }
      if (!alive.current) return
      setProgress(value => value + 1)
    }
    setResult(current => ({ succeeded: [...(current?.succeeded ?? []), ...succeeded], failed }))
    setPending(failed.map(entry => entry.target))
    setBusy(false)
    onFinish({ succeededIds: succeeded.map(getId), failedIds: failed.map(entry => getId(entry.target)) })
  }

  const step = result ? 'result' : 'confirm'
  const names = (list: T[]) => `${list.slice(0, 5).map(getName).join('、')}${list.length > 5 ? ` ほか${formatNumber(list.length - 5)}件` : ''}`
  const title = `${noun}を${action.label.replace(/する$/, '')}`

  return <Dialog
    open
    title={title}
    designWidth={560}
    busy={busy}
    tone={action.destructive && !result ? 'destructive' : 'default'}
    steps={<Steps label="まとめて操作の進み" currentKey={step} steps={[
      { key: 'choose', label: '操作を選ぶ', state: 'done' },
      { key: 'confirm', label: '確かめる', state: result ? 'done' : 'current' },
      { key: 'result', label: '結果', state: result ? 'current' : 'todo' },
    ]} />}
    onCancel={() => { if (!busy) onClose() }}
    footer={result ? <DialogActions>
      {result.failed.length > 0 ? <Button type="button" onClick={() => { setResult(current => current && { ...current, failed: [] }); void run() }} disabled={busy} busy={busy} busyLabel="やり直しています…">{`失敗した${formatNumber(result.failed.length)}件をやり直す`}</Button> : null}
      <Button type="button" variant="primary" onClick={onClose} disabled={busy}>閉じる</Button>
    </DialogActions> : <DialogActions>
      <Button type="button" onClick={onClose} disabled={busy}>キャンセル</Button>
      <Button type="button" variant={action.destructive ? 'danger' : 'primary'} disabled={busy || pending.length === 0 || (needsFolder && !folderId)}
        disabledReason={pending.length === 0 ? '選んだ中に、この操作が効く物がありません' : needsFolder && !folderId ? '移す先のフォルダを選んでください' : undefined}
        busy={busy} busyLabel={`${formatNumber(progress)} / ${formatNumber(pending.length)} 件…`} onClick={() => { void run() }}>
        {`${formatNumber(pending.length)}件を${action.label}`}
      </Button>
    </DialogActions>}
  >
    {result ? <div className={styles.body} role="status">
      <p className={styles.lead}>{`${formatNumber(result.succeeded.length)}件を${action.label.replace(/する$/, 'しました').replace(/移す$/, '移しました')}。`}</p>
      {result.failed.length > 0 ? <>
        <p className={styles.failedLead}>{`${formatNumber(result.failed.length)}件はできませんでした。`}</p>
        <ul className={styles.failedList}>
          {result.failed.map(({ target, reason }) => <li key={getId(target)} className={styles.failedRow}>
            <span className={styles.failedName} title={getName(target)}>{getName(target)}</span>
            <span className={styles.failedReason}>{reason}</span>
          </li>)}
        </ul>
        <p className={styles.note}>閉じると、できなかった分だけが選ばれた状態に戻ります。</p>
      </> : null}
    </div> : <div className={styles.body}>
      <p className={styles.lead}>{`選んだ ${formatNumber(targets.length)}件のうち、${formatNumber(pending.length)}件を${action.label}。`}</p>
      {pending.length > 0 ? <p className={styles.names}>{names(pending)}</p> : null}
      {skipped > 0 ? <p className={styles.note}>{`${formatNumber(skipped)}件は対象外です${action.skipReason ? `（${action.skipReason}）` : ''}。`}</p> : null}
      {action.note ? <p className={styles.note}>{action.note}</p> : null}
      {action.destructive ? <p className={styles.danger}>元に戻せません。</p> : null}
      {action.folders ? <FolderSelect aria-label="移す先のフォルダ" size="full" value={folderId} onChange={setFolderId} folders={action.folders} /> : null}
    </div>}
  </Dialog>
}
