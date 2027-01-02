'use client'

import { useRef, useState } from 'react'
import { Steps } from '@/components/templates/steps'
import { formatNumber } from '@/lib/format'
import { ApiError, extractApiErrorMessage } from '@/lib/api'
import { japaneseDetailOf } from './api-error-message'
import { BULK_CHANGED_NOTICE, BULK_MISSING_REASON } from './bulk-scope'
import type { BulkRunner, BulkWriteContext } from './bulk-runner'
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
  const japanese = (text: string) => /[\u3040-\u30ff\u4e00-\u9fff]/.test(text) ? text : ''
  if (cause instanceof ApiError) {
    /* 403 はサーバーの日本語の理由（「この機能を操作する権限がありません」など）をそのまま出す。 */
    if (cause.status === 403) return japanese(extractApiErrorMessage(JSON.stringify({ error: cause.message }), 400)) || 'この操作を行う権限がありません'
    if (cause.status === 404) return 'すでにありません'
    /* 409 は、使用中・人数・移し方などサーバーの理由を出す。理由が無い本当の競合だけ決まった言葉。 */
    if (cause.status === 409) return japaneseDetailOf(cause) || 'ほかの人が先に変えました。読み直してください'
    return japaneseDetailOf(cause) || fallback
  }
  const detail = extractApiErrorMessage(JSON.stringify({ error: cause instanceof Error ? cause.message : '' }), 400)
  return japanese(detail) || fallback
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

export type BulkRunContext = BulkWriteContext & { folderId: string }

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
  /** 1件ぶんを実行する。失敗は Error(理由) を投げる。2回通信する操作は、間で context.ensureCurrent() を呼ぶ。 */
  run: (target: T, context: BulkRunContext) => Promise<void>
}

type Outcome = { succeededIds: string[]; failedIds: string[] }
type Failed = { id: string; name: string; reason: string }

export default function BulkRunDialog<T>({ noun, runner, getId, getName, action, blocked = false, onFinish, onInterrupted, onClose }: {
  /** 対象の呼び名（「回答フォーム」）。 */
  noun: string
  /** 共通の実行の仕組み。今見えていて選ばれている行・店・条件・権限はここが持つ。 */
  runner: BulkRunner<T>
  getId: (target: T) => string
  getName: (target: T) => string
  action: BulkRunAction<T>
  /** 一覧の保存中など、いま実行させたくない間。 */
  blocked?: boolean
  /** 最後まで実行したら呼ぶ。成功した物と、まだ残っている（やり直せる）物の ID。 */
  onFinish: (result: Outcome) => void
  /** 途中で止めたら呼ぶ（一覧の読み直しに使う）。選択には触らない。 */
  onInterrupted: (result: Outcome) => void
  onClose: () => void
}) {
  const applies = (target: T) => action.applies?.(target) ?? true
  /* 窓を開いた時の対象を固定する。件数・名前・送る対象はこの ID から出す。 */
  const [confirmIds, setConfirmIds] = useState<string[]>(() => runner.targets(applies).map(getId))
  const [selectedCount, setSelectedCount] = useState(() => runner.targets().length)
  const [notice, setNotice] = useState<string | null>(null)
  const names = useRef(new Map<string, string>())
  for (const target of runner.targets()) names.current.set(getId(target), getName(target))
  const [folderId, setFolderId] = useState('')
  const [progress, setProgress] = useState(0)
  const [queueSize, setQueueSize] = useState(0)
  const [result, setResult] = useState<{ succeeded: number; failed: Failed[] } | null>(null)
  const [retryIds, setRetryIds] = useState<string[]>([])
  const needsFolder = Boolean(action.folders)
  const nameOf = (id: string) => names.current.get(id) ?? id
  const busy = runner.busy

  const run = async (kind: 'first' | 'retry') => {
    if (blocked || runner.blocked || (needsFolder && !folderId)) return
    let ids = retryIds
    if (kind === 'first') {
      const now = runner.verify(confirmIds, { applies })
      const total = runner.targets().length
      if (!now.same || selectedCount !== total) {
        setConfirmIds(now.ids); setSelectedCount(total); setNotice(BULK_CHANGED_NOTICE)
        return
      }
      ids = confirmIds
    }
    if (ids.length === 0) return
    setProgress(0); setQueueSize(ids.length); setNotice(null)
    const out = await runner.each(ids, (target, context) => action.run(target, { ...context, folderId }), { applies, onProgress: setProgress })
    if (!out) return
    const succeededIds = out.succeeded.map(getId)
    if (out.interrupted) { onInterrupted({ succeededIds, failedIds: [] }); return }
    const failed: Failed[] = [
      ...out.failed.map(({ row, cause }) => ({ id: getId(row), name: getName(row), reason: bulkFailureReason(cause, 'できませんでした') })),
      ...out.missing.map(id => ({ id, name: nameOf(id), reason: BULK_MISSING_REASON })),
    ]
    const retryable = out.failed.map(({ row }) => getId(row))
    setResult(previous => ({ succeeded: (previous?.succeeded ?? 0) + succeededIds.length, failed }))
    setRetryIds(retryable)
    onFinish({ succeededIds, failedIds: retryable })
  }

  const step = result ? 'result' : 'confirm'
  const nameList = (ids: string[]) => `${ids.slice(0, 5).map(nameOf).join('、')}${ids.length > 5 ? ` ほか${formatNumber(ids.length - 5)}件` : ''}`
  const title = `${noun}を${action.label.replace(/する$/, '')}`
  const skipped = selectedCount - confirmIds.length
  const blockedReason = blocked ? '一覧を保存しています。終わってから押してください' : runner.busy ? undefined : runner.blockedReason

  return <Dialog
    open
    title={title}
    designWidth={560}
    busy={busy}
    /* 実行し終えた後は、選んだフォルダを「保存していない変更」と数えない。 */
    dirty={result ? false : undefined}
    tone={action.destructive && !result ? 'destructive' : 'default'}
    steps={<Steps label="まとめて操作の進み" currentKey={step} steps={[
      { key: 'choose', label: '操作を選ぶ', state: 'done' },
      { key: 'confirm', label: '確かめる', state: result ? 'done' : 'current' },
      { key: 'result', label: '結果', state: result ? 'current' : 'todo' },
    ]} />}
    onCancel={() => { if (!busy) onClose() }}
    footer={result ? <DialogActions>
      {retryIds.length > 0 ? <Button type="button" onClick={() => { void run('retry') }} disabled={busy || blocked || runner.blocked} disabledReason={blockedReason} busy={busy} busyLabel="やり直しています…">{`失敗した${formatNumber(retryIds.length)}件をやり直す`}</Button> : null}
      <Button type="button" variant="primary" onClick={onClose} disabled={busy}>閉じる</Button>
    </DialogActions> : <DialogActions>
      <Button type="button" onClick={onClose} disabled={busy}>キャンセル</Button>
      <Button type="button" variant={action.destructive ? 'danger' : 'primary'} disabled={busy || blocked || runner.blocked || confirmIds.length === 0 || (needsFolder && !folderId)}
        disabledReason={blockedReason ?? (confirmIds.length === 0 ? '選んだ中に、この操作が効く物がありません' : needsFolder && !folderId ? '移す先のフォルダを選んでください' : undefined)}
        busy={busy} busyLabel={`${formatNumber(progress)} / ${formatNumber(queueSize)} 件…`} onClick={() => { void run('first') }}>
        {`${formatNumber(confirmIds.length)}件を${action.label}`}
      </Button>
    </DialogActions>}
  >
    {result ? <div className={styles.body} role="status">
      <p className={styles.lead}>{`${formatNumber(result.succeeded)}件を${action.label.replace(/する$/, 'しました').replace(/移す$/, '移しました')}。`}</p>
      {result.failed.length > 0 ? <>
        <p className={styles.failedLead}>{`${formatNumber(result.failed.length)}件はできませんでした。`}</p>
        <ul className={styles.failedList}>
          {result.failed.map(({ id, name, reason }) => <li key={id} className={styles.failedRow}>
            <span className={styles.failedName} title={name}>{name}</span>
            <span className={styles.failedReason}>{reason}</span>
          </li>)}
        </ul>
        {retryIds.length > 0 ? <p className={styles.note}>閉じると、できなかった分だけが選ばれた状態に戻ります。</p> : null}
      </> : null}
    </div> : <div className={styles.body}>
      {notice ? <p className={styles.danger} role="alert">{notice}</p> : null}
      <p className={styles.lead}>{`選んだ ${formatNumber(selectedCount)}件のうち、${formatNumber(confirmIds.length)}件を${action.label}。`}</p>
      {confirmIds.length > 0 ? <p className={styles.names}>{nameList(confirmIds)}</p> : null}
      {skipped > 0 ? <p className={styles.note}>{`${formatNumber(skipped)}件は対象外です${action.skipReason ? `（${action.skipReason}）` : ''}。`}</p> : null}
      {action.note ? <p className={styles.note}>{action.note}</p> : null}
      {action.destructive ? <p className={styles.danger}>元に戻せません。</p> : null}
      {action.folders ? <FolderSelect aria-label="移す先のフォルダ" size="full" value={folderId} onChange={setFolderId} folders={action.folders} /> : null}
    </div>}
  </Dialog>
}
