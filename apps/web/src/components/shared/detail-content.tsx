'use client'

import { useId, type ReactNode } from 'react'
import InlineEdit, { type InlineEditProps } from './inline-edit'
import { useStaffRole } from '@/lib/staff-role'
import { lockReason, type PermissionLockKind } from './permission-lock'
import { formatNumber } from '@/lib/format'
import { isCountableValue } from './not-connected'
import styles from './detail-content.module.css'
import DetailActions, { hasDetailActions, type DetailActionsProps } from './detail-actions'
import { Circle, CircleCheck } from 'lucide-react'
import { ProgressBar } from './progress'

/** 詳細の本文。項目・区切りの見た目はここで持つ。 */
export function DetailContent({ children }: { children: ReactNode }) {
  return <div className={styles.content} data-detail-content>{children}</div>
}

/** 題付きのまとまり。カードの面を増やさず線で区切る。 */
export function DetailSection({ title, help, children, label, description, descriptionTitle }: { title?: ReactNode; help?: ReactNode; children?: ReactNode; label?: string; description?: ReactNode; descriptionTitle?: string }) {
  const id = useId()
  return <section className={styles.section} aria-label={label} aria-labelledby={!label && title ? id : undefined}>
    {title ? <div className={styles.sectionHeading}><h3 id={id}>{title}</h3>{help}</div> : null}
    {description ? <p className={styles.description} title={descriptionTitle}>{description}</p> : null}
    {children}
  </section>
}

/** 項目名と中身を縦に置く。中身の入力・コピーなどの動作は呼ぶ側に残す。 */
export function DetailField({ label, children, note, multiline }: { label: ReactNode; children: ReactNode; note?: ReactNode; multiline?: boolean }) {
  return <div className={styles.field} data-detail-field><div className={styles.label} data-detail-label>{label}</div><div className={styles.value} data-detail-value data-multiline={multiline || undefined}>{children}</div>{note ? <div className={styles.note}>{note}</div> : null}</div>
}

/** 既存の定義リストも、同じ項目名と中身の段で読む。 */
export function DetailFields({ children }: { children: ReactNode }) {
  return <dl className={styles.fields} data-detail-fields>{children}</dl>
}

/** 埋め込みの補助欄も、浮く詳細面と同じ題・本文・操作帯を使う。 */
export function DetailPreview({ title, description, children, actions, headerActions, titleActions, titleId }: { title: string; titleId?: string; description?: string; children: ReactNode; actions?: DetailActionsProps; headerActions?: ReactNode; titleActions?: ReactNode }) {
  return <section className={`${styles.preview} ${styles.surface}`} data-detail-preview aria-label={titleId ? undefined : title} aria-labelledby={titleId}>
    <header className={styles.previewHeader}><div className={styles.previewTitleRow}>{titleActions ? <div className={styles.previewTitleGroup}><h2 id={titleId} className={styles.title} title={title}>{title}</h2>{titleActions}</div> : <h2 id={titleId} className={styles.title} title={title}>{title}</h2>}{headerActions}</div>{description ? <div className={styles.summary}>{description}</div> : null}</header>
    <div className={styles.previewBody}><DetailContent>{children}</DetailContent></div>
    {hasDetailActions(actions) ? <footer className={styles.previewFooter}><DetailActions {...actions} /></footer> : null}
  </section>
}

/** 名前の編集は、権限が変わっても同じ入力を保ち、保存だけを止める。 */
export function DetailInlineEdit({ allowed, need = 'feature', ...props }: InlineEditProps & { allowed: boolean; need?: Exclude<PermissionLockKind, 'viewer'> }) {
  const role = useStaffRole()
  return <InlineEdit {...props} disabled={props.disabled || !allowed}
    lockedReason={!allowed && role !== null ? lockReason(false, need) : props.lockedReason}
    canSaveNow={() => allowed && (props.canSaveNow?.() ?? true)} />
}

/** 数の帯を詳細の項目へ移すときも、欠測・実0・範囲の扱いを保つ。 */
export function DetailNumber({ value, text, range, unit = '' }: { value?: number | null; text?: string; range?: { from?: number | null; to?: number | null }; unit?: string }) {
  if (text !== undefined) return <>{text}</>
  const known = range ? isCountableValue(range.from) && isCountableValue(range.to) : isCountableValue(value)
  const label = !known ? '—' : range ? `${formatNumber(range.from!)} → ${formatNumber(range.to!)}` : formatNumber(value!)
  return <>{label}{known && unit ? ` ${unit}` : ''}</>
}

/** 本文内の題も、同じ小さな見出しの段を使う。 */
export function DetailSectionTitle({ children }: { children: ReactNode }) {
  return <h3 className={styles.sectionTitle} title={typeof children === 'string' ? children : undefined}>{children}</h3>
}

/*
 * 右の欄の組み立て（要点 → 状態と次にすること → 内容 → 状態に合うボタン）の小さな部品。
 * 画面側は値だけを渡し、箱・余白・線は書かない。ボタンは DetailPanel の actions に渡す。
 */

/** 要点の画像。無いときは低い枠に「画像がまだありません」。 */
export function DetailMedia({ src, alt, emptyLabel = '画像がまだありません' }: { src?: string | null; alt: string; emptyLabel?: string }) {
  return src
    ? <div className={styles.media} data-detail-media><img src={src} alt={alt} loading="lazy" /></div>
    : <div className={styles.mediaEmpty} data-detail-media="empty">{emptyLabel}</div>
}

/** 次にすることの済み／まだ。まだが残る間は remainingTitle(残り)、全部済んだら doneTitle。 */
export function DetailChecklist({ remainingTitle, doneTitle, items, label }: { remainingTitle: (left: number) => ReactNode; doneTitle: ReactNode; items: Array<{ id: string; label: ReactNode; done: boolean }>; label?: string }) {
  const left = items.filter(item => !item.done).length
  return <section className={styles.checklist} aria-label={label} data-detail-checklist data-complete={left === 0 || undefined}>
    <h3 className={styles.checklistTitle}>{left > 0 ? remainingTitle(left) : doneTitle}</h3>
    <ul>{items.map(item => <li key={item.id} data-done={item.done || undefined}>
      {item.done ? <CircleCheck className={styles.checkDone} size={18} aria-hidden="true" /> : <Circle className={styles.checkTodo} size={18} aria-hidden="true" />}
      <span className="sr-only">{item.done ? '済み：' : 'まだ：'}</span><span>{item.label}</span>
    </li>)}</ul>
  </section>
}

/** 状態の要の数を並べる枠。 */
export function DetailStats({ children, label }: { children: ReactNode; label?: string }) {
  return <div className={styles.stats} role="group" aria-label={label} data-detail-stats>{children}</div>
}

/** 数1つ（例：申込 14 / 20人）。progress を渡すと進みの線、action を渡すと下に操作（例：確かめる →）。 */
export function DetailStat({ label, value, unit, progress, action }: { label: ReactNode; value: ReactNode; unit?: ReactNode; progress?: { value: number; max: number; label: string }; action?: ReactNode }) {
  return <div className={styles.stat} data-detail-stat>
    <span className={styles.statLabel}>{label}</span>
    {/* 読めていない数は 0 や空にせず「—」で出す。 */}
    <span className={styles.statValue}><strong>{value ?? '—'}</strong>{unit && value != null ? <span>{unit}</span> : null}</span>
    {progress && value != null ? <ProgressBar value={progress.value} max={progress.max} label={progress.label} className={styles.statMeter} /> : null}
    {action ? <span className={styles.statAction}>{action}</span> : null}
  </div>
}

/** 内容を1行ずつ（印・項目名・中身）。中身が無い行は行ごと出さない。値は項目名と同じ大きさで 600、empty は薄くふつうの太さ。 */
export function DetailFacts({ title, rows }: { title: ReactNode; rows: Array<{ id: string; icon?: ReactNode; label: ReactNode; value?: ReactNode | null; empty?: boolean }> }) {
  const shown = rows.filter(row => row.value !== null && row.value !== undefined && row.value !== false && row.value !== '')
  if (!shown.length) return null
  return <DetailSection title={title}>
    <dl className={styles.fields} data-detail-fields data-detail-facts>{shown.map(row => <div key={row.id} data-detail-fact={row.id}>
      <dt className={styles.factLabel}>{row.icon ? <span className={styles.factIcon} aria-hidden="true">{row.icon}</span> : null}{row.label}</dt>
      <dd className={styles.factValue} data-empty-value={row.empty ? '' : undefined}>{row.value}</dd>
    </div>)}</dl>
  </DetailSection>
}
