'use client'

import { useEffect, useRef, useState } from 'react'
import { Steps } from '@/components/templates/steps'
import { formatNumber } from '@/lib/format'
import { ApiError, extractApiErrorMessage } from '@/lib/api'
import { japaneseDetailOf } from './api-error-message'
import { BULK_CHANGED_NOTICE, BULK_MISSING_REASON, BulkRunStopped, bulkStoppedMessage, sameIds } from './bulk-scope'
import Button from './button'
import Dialog, { DialogActions } from './dialog'
import FolderSelect from './folder-select'
import { notifyToast } from './toast'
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

export type BulkRunContext = {
  folderId: string
  /** 影響の取得と更新の間などで呼ぶ。操作の世代（店・条件・権限）が変わっていたら BulkRunStopped を投げる。 */
  ensureCurrent: () => void
}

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

export default function BulkRunDialog<T>({ noun, live, getId, getName, action, scope, blocked = false, onFinish, onInterrupted, onClose }: {
  /** 対象の呼び名（「回答フォーム」）。 */
  noun: string
  /** 今の一覧に見えていて、選ばれている行（描くたびに最新）。 */
  live: readonly T[]
  getId: (target: T) => string
  getName: (target: T) => string
  action: BulkRunAction<T>
  /** 操作の世代。店・条件・権限が変わると別の文字になる。 */
  scope: string
  /** 一覧の保存中など、いま実行させたくない間。 */
  blocked?: boolean
  /** 最後まで実行したら呼ぶ。成功した物と、まだ残っている（やり直せる）物の ID。 */
  onFinish: (result: Outcome) => void
  /** 途中で止めたら呼ぶ（一覧の読み直しに使う）。 */
  onInterrupted: (result: Outcome) => void
  onClose: () => void
}) {
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const applies = (target: T) => action.applies?.(target) ?? true
  /* 窓を開いた時の対象を固定する。件数・名前・送る対象はこの ID から出す。 */
  const [confirmIds, setConfirmIds] = useState<string[]>(() => live.filter(applies).map(getId))
  const [selectedCount, setSelectedCount] = useState(live.length)
  const [notice, setNotice] = useState<string | null>(null)
  const liveRef = useRef(live)
  liveRef.current = live
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const names = useRef(new Map<string, string>())
  for (const target of live) names.current.set(getId(target), getName(target))
  const running = useRef(false)
  const [folderId, setFolderId] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [queueSize, setQueueSize] = useState(0)
  const [result, setResult] = useState<{ succeeded: number; failed: Failed[] } | null>(null)
  const [retryIds, setRetryIds] = useState<string[]>([])
  const needsFolder = Boolean(action.folders)
  const nameOf = (id: string) => names.current.get(id) ?? id

  const run = async (kind: 'first' | 'retry') => {
    if (running.current || blocked || (needsFolder && !folderId)) return
    const now = liveRef.current
    const byId = new Map(now.map(target => [getId(target), target]))
    const queue: T[] = []
    const missing: Failed[] = []
    if (kind === 'first') {
      const nowIds = now.filter(applies).map(getId)
      if (!sameIds(confirmIds, nowIds) || selectedCount !== now.length) {
        setConfirmIds(nowIds); setSelectedCount(now.length); setNotice(BULK_CHANGED_NOTICE)
        return
      }
      queue.push(...nowIds.map(id => byId.get(id)!))
    } else {
      /* やり直しは最新の行（名前・版）で。一覧から消えた物・対象でなくなった物は送らない。 */
      for (const id of retryIds) {
        const target = byId.get(id)
        if (target && applies(target)) queue.push(target)
        else missing.push({ id, name: nameOf(id), reason: BULK_MISSING_REASON })
      }
    }
    if (queue.length === 0 && missing.length === 0) return
    running.current = true
    setBusy(true); setProgress(0); setQueueSize(queue.length); setNotice(null)
    const startScope = scopeRef.current
    const current = () => alive.current && scopeRef.current === startScope
    const ensureCurrent = () => { if (!current()) throw new BulkRunStopped() }
    const succeeded: string[] = []
    const failed: Failed[] = []
    let stopped = false
    for (const target of queue) {
      if (!current()) { stopped = true; break }
      const id = getId(target)
      try {
        await action.run(target, { folderId, ensureCurrent })
        succeeded.push(id)
      } catch (cause) {
        if (cause instanceof BulkRunStopped || !current()) { stopped = true; break }
        failed.push({ id, name: getName(target), reason: bulkFailureReason(cause, 'できませんでした') })
      }
      if (alive.current) setProgress(value => value + 1)
    }
    running.current = false
    if (stopped) {
      /* 送った分は必ず伝え、一覧を読み直す。窓はもう閉じているか、すぐ閉じる。 */
      notifyToast(bulkStoppedMessage(succeeded.length, queue.length - succeeded.length - failed.length), { tone: 'info' })
      onInterrupted({ succeededIds: succeeded, failedIds: [] })
      if (alive.current) setBusy(false)
      return
    }
    const retryable = failed.map(entry => entry.id)
    setResult(previous => ({ succeeded: (previous?.succeeded ?? 0) + succeeded.length, failed: [...failed, ...missing] }))
    setRetryIds(retryable)
    setBusy(false)
    onFinish({ succeededIds: succeeded, failedIds: retryable })
  }

  const step = result ? 'result' : 'confirm'
  const nameList = (ids: string[]) => `${ids.slice(0, 5).map(nameOf).join('、')}${ids.length > 5 ? ` ほか${formatNumber(ids.length - 5)}件` : ''}`
  const title = `${noun}を${action.label.replace(/する$/, '')}`
  const skipped = selectedCount - confirmIds.length
  const blockedReason = blocked ? '一覧を保存しています。終わってから押してください' : undefined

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
      {retryIds.length > 0 ? <Button type="button" onClick={() => { void run('retry') }} disabled={busy || blocked} disabledReason={blockedReason} busy={busy} busyLabel="やり直しています…">{`失敗した${formatNumber(retryIds.length)}件をやり直す`}</Button> : null}
      <Button type="button" variant="primary" onClick={onClose} disabled={busy}>閉じる</Button>
    </DialogActions> : <DialogActions>
      <Button type="button" onClick={onClose} disabled={busy}>キャンセル</Button>
      <Button type="button" variant={action.destructive ? 'danger' : 'primary'} disabled={busy || blocked || confirmIds.length === 0 || (needsFolder && !folderId)}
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
