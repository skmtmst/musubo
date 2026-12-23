'use client'

import type { ReactNode, TdHTMLAttributes } from 'react'
import { Lock } from 'lucide-react'
import Checkbox from './checkbox'
import { usePermissionLockTip } from './permission-lock-tip'
import styles from './list-lead.module.css'

/*
 * 一覧の左はし。どの一覧でも同じ幅・同じ位置に、選ぶ四角・順番・鍵のどれかを置く。
 *
 * - いちばん左は「選ぶ四角」。選べない行（閲覧のみ・受皿など）は灰色の四角に理由の吹き出し。
 * - 順番に意味がある一覧（保存され、選び方や出し方に効く）だけ、四角のすぐ右に「順」（つまみ＋番号）。
 *   動かせない行は順の場所に鍵の印（乗せると理由）。
 * - 四角・順の幅と、名前の始まる位置は、どの一覧でもこの部品が決める。画面側で並べない。
 */

export type ListLeadSelection = {
  /** 読み上げ名（「◯◯を選ぶ」）。 */
  label: string
  checked: boolean
  indeterminate?: boolean
  onCheckedChange: (checked: boolean) => void
  /** 選べない理由。渡すと灰色の四角にして、乗せる・焦点で理由を出す。 */
  unavailableReason?: string | null
  /** 保存中など、一時的に押せないとき。 */
  disabled?: boolean
}

/**
 * 見出しの「表示中をすべて選ぶ」。**resetKey は必須。** 店・絞り込み・検索・ページ・件数を1つの文字にした物で、
 * 変わったら一覧の側で選択と開いた窓を外す（独立レビュー R4・R8・R10）。新しい一覧で渡し忘れると型で止まる。
 */
export type ListLeadHeadSelection = ListLeadSelection & { resetKey: string }

export type ListLeadOrder =
  /** つまみ（ReorderHandle）と番号。並べ替えの動きは画面の今の物を渡す。 */
  | { kind: 'handle'; handle?: ReactNode; number?: ReactNode }
  /** 動かせない行。鍵の印に理由。 */
  | { kind: 'locked'; reason: string }

function LeadCheckbox({ selection }: { selection: ListLeadSelection }) {
  const reason = selection.unavailableReason || undefined
  return <Checkbox
    aria-label={selection.label}
    checked={reason ? false : selection.checked}
    indeterminate={reason ? false : selection.indeterminate}
    lockedReason={reason}
    disabled={reason ? undefined : selection.disabled}
    onClick={(event) => event.stopPropagation()}
    onCheckedChange={selection.onCheckedChange}
  />
}

function LeadLock({ reason }: { reason: string }) {
  const tip = usePermissionLockTip<HTMLSpanElement>(reason)
  return <>
    <span ref={tip.ref} {...tip.handlers} tabIndex={0} role="img" aria-label={`動かせません：${reason}`} className={styles.lock} data-list-lead-lock="">
      <Lock size={14} aria-hidden="true" />
    </span>
    {tip.node}
  </>
}

/** 左はしの列（colgroup の1つめ）。幅は共通の値で決まる。 */
export function ListLeadCol({ ordered = false }: { ordered?: boolean }) {
  return <col className={styles.col} data-list-lead-col="" data-list-lead-ordered={ordered || undefined} />
}

/** 見出しの左はし。selection が無い一覧は四角の場所だけ空ける。 */
export function ListLeadTh({ selection, ordered = false }: { selection?: ListLeadHeadSelection | null; ordered?: boolean }) {
  return <th scope="col" data-list-lead="" data-selection-reset-key={selection?.resetKey} data-list-lead-ordered={ordered || undefined} className={styles.lead}>
    <span className={styles.inner}>
      <span className={styles.check} data-list-lead-check="">{selection ? <LeadCheckbox selection={selection} /> : null}</span>
      {ordered ? <span className={styles.order} data-list-lead-order="">順</span> : null}
    </span>
  </th>
}

/** 行の左はし。ordered の一覧で order が無い行は、順の場所を空けて名前の位置を保つ。 */
export function ListLeadCell({ selection, ordered = false, order, ...cellProps }: { selection?: ListLeadSelection | null; ordered?: boolean; order?: ListLeadOrder | null }
  /* つまみのドラッグ（draggable・onDragStart など）は今の画面の動きをそのまま渡す。 */
  & Pick<TdHTMLAttributes<HTMLTableCellElement>, 'draggable' | 'onDragStart' | 'onDragEnd' | 'title'>) {
  return <td {...cellProps} data-list-lead="" data-list-lead-ordered={ordered || undefined} className={styles.lead} onClick={(event) => event.stopPropagation()}>
    <span className={styles.inner}>
      <span className={styles.check} data-list-lead-check="">{selection ? <LeadCheckbox selection={selection} /> : null}</span>
      {ordered ? <span className={styles.order} data-list-lead-order="">
        {order?.kind === 'locked' ? <LeadLock reason={order.reason} /> : order?.kind === 'handle' ? <>
          <span className={styles.handle}>{order.handle}</span>
          {order.number != null ? <span className={styles.number} data-list-lead-number="">{order.number}</span> : null}
        </> : null}
      </span> : null}
    </span>
  </td>
}
