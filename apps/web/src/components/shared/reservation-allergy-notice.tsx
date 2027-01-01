'use client'

import type { ReactNode } from 'react'
import {
  canonicalAllergyOptions,
  diningSnapshot,
  resolveRestaurantReservationAllergyNotice,
  snapshotAllergyOf,
  type AllergyNoticeSource,
  type CustomerAllergyAnswer,
  type FriendAllergyReadStatus,
  type ReservationBoardEntry,
  type RestaurantReservationAllergy,
  type RestaurantReservationAllergyNotice,
} from '@line-crm/shared'
import Chip from './chip'
import StatusBadge from './status-badge'
import TruncatedText from './truncated-text'
import styles from './reservation-allergy-notice.module.css'

export interface ReservationCourseRef {
  id: string
  name?: string | null
  allergens_json?: string | null
}

export interface ReservationAllergyRowLike {
  allergies?: readonly RestaurantReservationAllergy[] | null
  allergies_json?: string | null
  allergy_note?: string | null
  line_uid?: string | null
  friend_allergy?: unknown
  friend_allergy_status?: FriendAllergyReadStatus | null
  course_id?: string | null
  course_name?: string | null
  course_allergens_json?: string | null
  dining_snapshot_json?: string | null
  dining?: { customerAnswer?: CustomerAllergyAnswer; customerAnswerUnknown?: boolean; allergy?: string | null; allergyValues?: readonly string[] | null; courseAllergens?: string[] } | null
}

function parseJsonArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === 'string')
  if (typeof raw === 'string') {
    try {
      return parseJsonArray(JSON.parse(raw))
    } catch {
      return []
    }
  }
  return []
}

function parseRowAllergies(row: ReservationAllergyRowLike): readonly RestaurantReservationAllergy[] | null {
  if (row.allergies && Array.isArray(row.allergies)) return row.allergies
  if (typeof row.allergies_json === 'string') {
    try {
      const parsed: unknown = JSON.parse(row.allergies_json)
      if (
        Array.isArray(parsed)
        && parsed.every(
          (item) =>
            item
            && typeof item === 'object'
            && (item.kind === 'option' || item.kind === 'other')
            && typeof item.value === 'string',
        )
      ) {
        return parsed as RestaurantReservationAllergy[]
      }
    } catch {
      return null
    }
  }
  return null
}

export function resolveBoardEntryAllergyNotice(entry: ReservationBoardEntry): RestaurantReservationAllergyNotice {
  const courseAllergens = canonicalAllergyOptions([
    ...(entry.courseAllergens ?? []),
    ...(entry.dining?.courseAllergens ?? []),
  ])
  return resolveRestaurantReservationAllergyNotice({
    allergies: entry.allergies ?? null,
    allergyNote: entry.currentAllergy ?? null,
    customerAnswer: entry.dining?.customerAnswer,
    customerAnswerUnknown: entry.dining?.customerAnswerUnknown,
    friendAllergy: entry.friendAllergy ?? null,
    friendAllergyStatus: entry.friendAllergyStatus ?? 'ready',
    snapshotAllergy: snapshotAllergyOf(entry.dining),
    courseAllergens,
    courseName: entry.courseName,
  })
}

export function resolveBoardEntryWarningText(entry: ReservationBoardEntry): string {
  const notice = resolveBoardEntryAllergyNotice(entry)
  return [notice.boardValues.join('・'), notice.unreadableText].filter(Boolean).join('・')
}

export function resolveRowAllergyNotice(
  row: ReservationAllergyRowLike,
  courses: readonly ReservationCourseRef[] = [],
): RestaurantReservationAllergyNotice {
  const matchedCourse = row.course_id ? courses.find((c) => c.id === row.course_id) ?? null : null
  const dining = diningSnapshot(row.dining_snapshot_json, row) ?? row.dining ?? null
  const courseAllergens = canonicalAllergyOptions([
    ...parseJsonArray(row.course_allergens_json),
    ...parseJsonArray(matchedCourse?.allergens_json),
    ...(dining?.courseAllergens ?? []),
  ])
  const courseName = row.course_name?.trim() || matchedCourse?.name?.trim() || null
  return resolveRestaurantReservationAllergyNotice({
    allergies: parseRowAllergies(row),
    allergyNote: row.allergy_note ?? null,
    customerAnswer: dining?.customerAnswer,
    customerAnswerUnknown: dining?.customerAnswerUnknown,
    friendAllergy: row.friend_allergy ?? null,
    friendAllergyStatus: row.friend_allergy_status ?? 'ready',
    snapshotAllergy: snapshotAllergyOf(dining),
    courseAllergens,
    courseName,
  })
}

function renderSources(sources: readonly AllergyNoticeSource[], shortLabels: boolean, stacked: boolean, singleLine = false) {
  if (sources.length === 0) return null
  return (
    <div className={stacked ? styles.sourcesStack : styles.sourcesRow} data-single-line={singleLine || undefined}>
      {sources.map((src) => (
        <span key={src.source} className={styles.sourceItem}>
          <Chip tone="neutral">{shortLabels ? src.shortLabel : src.longLabel}</Chip>
          {singleLine ? <>{' '}<TruncatedText value={src.text} /></> : ` ${src.text}`}
        </span>
      ))}
    </div>
  )
}

export function ReservationAllergyTodayList({
  items,
}: {
  items: ReadonlyArray<{ id: string; heading: ReactNode; notice: RestaurantReservationAllergyNotice }>
}) {
  if (items.length === 0) return null
  return (
    <ul className={styles.todayList} aria-label="アレルギーの注意">
      {items.map((item) => (
        <li key={item.id} className={styles.todayCard} data-allergy-notice-kind={item.notice.kind}>
          <div className={styles.todayHead}>{item.heading}</div>
          <ReservationAllergyNotice notice={item.notice} variant="today" />
        </li>
      ))}
    </ul>
  )
}

/**
 * 3画面（今日の予約の右の段・予約台帳の一覧・予約の詳細の窓）で共通のアレルギー注意表示。
 * 判定はすべて packages/shared の resolveRestaurantReservationAllergyNotice の結果だけを使う。
 */
export default function ReservationAllergyNotice({
  notice,
  variant,
  singleLine = false,
}: {
  notice: RestaurantReservationAllergyNotice
  variant: 'today' | 'list' | 'detail' | 'detail-value'
  /** 表の列の中では、長い自由入力で行を高くしない。1行で省き、全文は吹き出しと予約の詳細で見せる。 */
  singleLine?: boolean
}) {
  const joinedItems = notice.combinedValues.join('・')
  const overlapBadge = notice.hasCourseOverlap ? (
    <StatusBadge tone="danger" size="micro" dot={false}>
      コースと重なり
    </StatusBadge>
  ) : null

  if (variant === 'today') {
    if (notice.kind === 'danger') {
      const hasExtraNonOverlapItems =
        notice.hasCourseOverlap && notice.combinedValues.length > notice.courseOverlap.length
      return (
        <div className={styles.block} data-allergy-notice="today" data-kind={notice.kind}>
          {notice.hasCourseOverlap ? (
            <span className={styles.dangerText}>{notice.courseOverlapText}</span>
          ) : (
            <span className={styles.dangerText}>{`アレルギー：${joinedItems}`}</span>
          )}
          {hasExtraNonOverlapItems ? (
            <span className={styles.dangerText}>{`アレルギー：${joinedItems}`}</span>
          ) : null}
          {renderSources(notice.sources, false, true)}
          {notice.unreadableText ? <span className={styles.cautionText}>{notice.unreadableText}</span> : null}
        </div>
      )
    }
    if (notice.kind === 'friend_caution') {
      return (
        <div className={styles.block} data-allergy-notice="today" data-kind={notice.kind}>
          {notice.hasCourseOverlap ? <span className={styles.dangerText}>{notice.courseOverlapText}</span> : null}
          <span className={styles.cautionText}>{notice.friendCautionText}</span>
          {renderSources(notice.sources, false, true)}
        </div>
      )
    }
    if (notice.kind === 'unreadable') {
      return (
        <div className={styles.block} data-allergy-notice="today" data-kind={notice.kind}>
          <span className={styles.cautionText}>{notice.unreadableText}</span>
          {renderSources(notice.sources, false, true)}
        </div>
      )
    }
    return null
  }

  if (variant === 'list') {
    if (notice.kind === 'danger') {
      return (
        <div className={styles.block} data-allergy-notice="list" data-kind={notice.kind}>
          <div className={styles.headlineRow} data-single-line={singleLine || undefined}>
            <span className={styles.dangerText}>
              {singleLine ? <TruncatedText value={joinedItems} /> : joinedItems}
            </span>
            {overlapBadge}
          </div>
          {renderSources(notice.sources, true, false, singleLine)}
          {notice.unreadableText ? <span className={styles.cautionText}>{notice.unreadableText}</span> : null}
        </div>
      )
    }
    if (notice.kind === 'friend_caution') {
      return (
        <div className={styles.block} data-allergy-notice="list" data-kind={notice.kind}>
          <div className={styles.headlineRow}>
            <span className={styles.normalText}>なし</span>
            {overlapBadge}
          </div>
          <span className={styles.cautionText} data-single-line={singleLine || undefined}>
            {singleLine ? <TruncatedText value={notice.friendCautionText ?? ''} /> : notice.friendCautionText}
          </span>
        </div>
      )
    }
    if (notice.kind === 'unreadable') {
      return (
        <div className={styles.block} data-allergy-notice="list" data-kind={notice.kind}>
          {notice.reservationState === 'none' ? <span className={styles.normalText}>なし</span> : null}
          <span className={styles.cautionText}>{notice.unreadableText}</span>
        </div>
      )
    }
    if (notice.kind === 'none') {
      return (
        <span className={styles.normalText} data-allergy-notice="list" data-kind={notice.kind}>
          なし
        </span>
      )
    }
    return (
      <span className={styles.mutedText} data-allergy-notice="list" data-kind={notice.kind} data-empty-value="">
        未回答
      </span>
    )
  }

  const withPrefix = variant === 'detail'
  const prefix = withPrefix ? 'アレルギー：' : ''
  /* お店が後から変えた予約は、お客さまの答えとお店の変更を並べて残す。変えていない予約は出どころの印だけ。 */
  const singleSource = !notice.storeEdited && notice.sources[0] ? <Chip tone="neutral">{notice.sources[0].longLabel}</Chip> : null
  const editedSources = notice.storeEdited ? renderSources(notice.sources, false, true) : null
  const withEditedSources = (headline: ReactNode) => editedSources ? (
    <div className={styles.block} data-allergy-notice={variant} data-kind={notice.kind}>
      <div className={styles.headlineRow}>{headline}</div>
      {editedSources}
    </div>
  ) : (
    <div className={styles.headlineRow} data-allergy-notice={variant} data-kind={notice.kind}>{headline}</div>
  )

  if (notice.kind === 'danger') {
    return (
      <div className={styles.block} data-allergy-notice={variant} data-kind={notice.kind}>
        <div className={styles.headlineRow}>
          <span className={styles.dangerText}>{`${prefix}${joinedItems}`}</span>
          {overlapBadge}
        </div>
        {renderSources(notice.sources, false, true)}
        {notice.unreadableText ? <span className={styles.cautionText}>{notice.unreadableText}</span> : null}
      </div>
    )
  }

  if (notice.kind === 'friend_caution') {
    return (
      <div className={styles.block} data-allergy-notice={variant} data-kind={notice.kind}>
        <div className={styles.headlineRow}>
          <span className={styles.normalText}>{`${prefix}なし`}</span>
          {singleSource}
          {overlapBadge}
        </div>
        {editedSources}
        <span className={styles.cautionText}>{notice.friendCautionText}</span>
      </div>
    )
  }

  if (notice.kind === 'unreadable') {
    if (notice.reservationState === 'none') {
      return (
        <div className={styles.block} data-allergy-notice={variant} data-kind={notice.kind}>
          <div className={styles.headlineRow}>
            <span className={styles.normalText}>{`${prefix}なし`}</span>
            {singleSource}
          </div>
          {editedSources}
          <span className={styles.cautionText}>{notice.unreadableText}</span>
        </div>
      )
    }
    return (
      withEditedSources(<>
        {withPrefix ? <span className={styles.normalText}>アレルギー：</span> : null}
        <span className={styles.cautionText}>{notice.unreadableText}</span>
      </>)
    )
  }

  if (notice.kind === 'none') {
    return (
      withEditedSources(<>
        <span className={styles.normalText}>{`${prefix}なし`}</span>
        {singleSource}
      </>)
    )
  }

  return withEditedSources(<>
    {withPrefix ? <span className={styles.normalText}>アレルギー：</span> : null}
    <span className={styles.mutedText} data-empty-value="">
      未回答
    </span>
  </>)
}
