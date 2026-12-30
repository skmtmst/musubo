import { jstDate } from '@/lib/jst-datetime'
import { formatBytes } from '@/components/shared/media-slot'
import type { SaveConflictDiffLine } from '@/components/shared/save-conflict'
import type {
  SalonChartAttachedPhoto,
  SalonChartBookingSummary,
  SalonChartDetail,
  SalonChartListItem,
  SalonChartPhotoScanStatus,
  SalonChartStaffOption,
  SalonChartUploadedPhoto,
  SalonChartVisibilityScope,
} from '@/lib/api/salon-charts'

export const SALON_CHART_MAX_PHOTOS = 6
export const SALON_CHART_MAX_PHOTO_BYTES = 10 * 1024 * 1024
export const SALON_CHART_PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp'

export type AllowedSalonChartPhotoMime = 'image/jpeg' | 'image/png' | 'image/webp'

/**
 * サロン以外の店舗で「過去に保存されたカルテまたは注意があるか」だけを確かめる先頭カーソル。
 * cursor 付きで取得することで、カルテタブを開く前に初期展開や閲覧監査を走らせず hasAnyContent を判定する。
 */
export const SALON_CHART_PROBE_CURSOR = 'eyJ2IjoiOTk5OS0xMi0zMSIsImMiOiI5OTk5LTEyLTMxVDIzOjU5OjU5Ljk5OSIsImEiOiIiLCJyIjoxfQ'

export const SALON_CHART_VISIBILITY_OPTIONS: Array<{ value: SalonChartVisibilityScope; label: string }> = [
  { value: 'all_staff', label: 'この店舗のスタッフ全員（お客さまには非公開）' },
  { value: 'assigned_and_managers', label: '担当スタッフとオーナー・管理者のみ' },
]

export type SalonChartPhotoDraftItem = {
  id: string
  filename: string
  caption: string
  mimeType: AllowedSalonChartPhotoMime
  sizeBytes: number
  scanStatus: SalonChartPhotoScanStatus
}

export type SalonChartDraft = {
  bookingId: string | null
  staffId: string
  visitDate: string
  startTime: string
  endTime: string
  customTimeLabel: string
  menuSummary: string
  visibilityScope: SalonChartVisibilityScope
  treatmentSummary: string
  formulaNote: string
  nextProposal: string
  cautionNote: string
  photos: SalonChartPhotoDraftItem[]
}

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'] as const

/** サロンの予約から該当日のカルテを直接開くURLを組み立てる。 */
export function salonChartBookingHref(friendId: string, bookingId: string): string {
  const query = new URLSearchParams({
    id: friendId,
    tab: 'charts',
    bookingId,
  })
  return `/friends/detail?${query.toString()}`
}

/** コードポイント単位で文字数を数える（サーバー・SQLite の length と一致させる）。 */
export function countCodePoints(value: string): number {
  let count = 0
  for (const _ch of value) count += 1
  return count
}

/**
 * nextCursor で取得した履歴一覧を既存一覧とマージする。
 * 途中で visitDate が変更された行が後ろのページに再出現しても同じ id を重ねず、新しい応答の値で置き換える。
 */
export function mergeSalonChartItems(
  existing: readonly SalonChartListItem[],
  incoming: readonly SalonChartListItem[],
): SalonChartListItem[] {
  const incomingById = new Map<string, SalonChartListItem>()
  for (const item of incoming) {
    incomingById.set(item.id, item)
  }
  const seen = new Set<string>()
  const merged: SalonChartListItem[] = []
  for (const item of existing) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    const replacement = incomingById.get(item.id)
    merged.push(replacement ?? item)
  }
  for (const item of incoming) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    merged.push(item)
  }
  return merged
}

/** 時刻文字列（「14:00〜16:00」「14:00」など）を共通 TimeField 用の開始・終了時刻へ分解する。 */
export function parseVisitTimeRange(label: string | null | undefined): {
  startTime: string
  endTime: string
  customTimeLabel: string
} {
  const trimmed = (label ?? '').trim()
  if (!trimmed) return { startTime: '', endTime: '', customTimeLabel: '' }
  const rangeMatch = /^(\d{1,2}:\d{2})\s*[〜~\-ー]\s*(\d{1,2}:\d{2})$/.exec(trimmed)
  if (rangeMatch) {
    const normalize = (hm: string) => {
      const [h, m] = hm.split(':')
      return `${String(Number(h)).padStart(2, '0')}:${m}`
    }
    return {
      startTime: normalize(rangeMatch[1]!),
      endTime: normalize(rangeMatch[2]!),
      customTimeLabel: '',
    }
  }
  const singleMatch = /^(\d{1,2}:\d{2})$/.exec(trimmed)
  if (singleMatch) {
    const [h, m] = singleMatch[1]!.split(':')
    return {
      startTime: `${String(Number(h)).padStart(2, '0')}:${m}`,
      endTime: '',
      customTimeLabel: '',
    }
  }
  return { startTime: '', endTime: '', customTimeLabel: trimmed }
}

/** 開始・終了時刻から API 保存用の visitTimeLabel を組み立てる。 */
export function buildVisitTimeLabel(draft: Pick<SalonChartDraft, 'startTime' | 'endTime' | 'customTimeLabel'>): string | null {
  const start = draft.startTime.trim()
  const end = draft.endTime.trim()
  if (start && end) return `${start}〜${end}`
  if (start) return start
  if (end) return end
  const custom = draft.customTimeLabel.trim()
  return custom || null
}

function parseYmd(visitDate: string): { year: number; month: number; day: number; weekday: string } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(visitDate.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const dt = new Date(Date.UTC(year, month - 1, day))
  if (
    Number.isNaN(dt.getTime())
    || dt.getUTCFullYear() !== year
    || dt.getUTCMonth() !== month - 1
    || dt.getUTCDate() !== day
  ) {
    return null
  }
  return { year, month, day, weekday: WEEKDAYS[dt.getUTCDay()] ?? '' }
}

/** 右列カルテ見出しの日付（「2026年12月29日（火）のカルテ」）を作る。 */
export function formatChartHeadingTitle(visitDate: string, isNew: boolean): string {
  const parsed = parseYmd(visitDate)
  if (!parsed) return isNew ? '新しい来店カルテ' : '来店カルテ'
  return `${parsed.year}年${parsed.month}月${parsed.day}日（${parsed.weekday}）のカルテ`
}

/** 左列の来店履歴カードに出す短い日付（「12/29（火）」または「2025/12/29（月）」）と全文を作る。 */
export function formatChartListDate(visitDate: string, currentJstDate: string = jstDate()): {
  short: string
  full: string
} {
  const parsed = parseYmd(visitDate)
  if (!parsed) return { short: visitDate || '—', full: visitDate || '—' }
  const currentYear = Number(currentJstDate.slice(0, 4))
  const full = `${parsed.year}年${parsed.month}月${parsed.day}日（${parsed.weekday}）`
  const short = parsed.year === currentYear
    ? `${parsed.month}/${parsed.day}（${parsed.weekday}）`
    : `${parsed.year}/${String(parsed.month).padStart(2, '0')}/${String(parsed.day).padStart(2, '0')}（${parsed.weekday}）`
  return { short, full }
}

/** 予約番号の表示用短縮表記を作る。全文は title に残す。 */
export function shortBookingCode(bookingId: string): string {
  const trimmed = bookingId.trim()
  if (!trimmed) return ''
  const trailingDigits = /(\d{3,6})$/.exec(trimmed)
  if (trailingDigits && trimmed.length <= 16) return `#${trailingDigits[1]}`
  const cleaned = trimmed.replace(/^#+/, '')
  return `#${cleaned.length > 8 ? cleaned.slice(0, 8) : cleaned}`
}

/** 確定添付写真から編集用の写真項目へ変換する。 */
export function toDraftPhotoFromAttached(photo: SalonChartAttachedPhoto): SalonChartPhotoDraftItem {
  return {
    id: photo.id,
    filename: photo.filename,
    caption: photo.caption,
    mimeType: photo.mimeType,
    sizeBytes: photo.sizeBytes,
    scanStatus: photo.scanStatus,
  }
}

/** 新規アップロード応答から編集用の写真項目へ変換する。 */
export function toDraftPhotoFromUploaded(
  photo: SalonChartUploadedPhoto,
  scanStatus: SalonChartPhotoScanStatus,
): SalonChartPhotoDraftItem {
  return {
    id: photo.id,
    filename: photo.filename,
    caption: '',
    mimeType: photo.mimeType,
    sizeBytes: photo.sizeBytes,
    scanStatus,
  }
}

/** 既存のカルテ詳細から編集フォームの初期値を作る。 */
export function createDraftFromRecord(chart: SalonChartDetail): SalonChartDraft {
  const time = parseVisitTimeRange(chart.visitTimeLabel ?? chart.bookingSummary?.visitTimeLabel)
  return {
    bookingId: chart.bookingId,
    staffId: chart.staffId ?? '',
    visitDate: chart.visitDate,
    startTime: time.startTime,
    endTime: time.endTime,
    customTimeLabel: time.customTimeLabel,
    menuSummary: chart.menuSummary,
    visibilityScope: chart.visibilityScope,
    treatmentSummary: chart.treatmentSummary,
    formulaNote: chart.formulaNote,
    nextProposal: chart.nextProposal,
    cautionNote: chart.cautionNote,
    photos: chart.photos.map(toDraftPhotoFromAttached),
  }
}

/** 新規来店または予約からの初回作成用の初期値を作る。 */
export function createInitialNewDraft(options: {
  booking?: SalonChartBookingSummary | null
  defaultStaffId?: string | null
  todayJst?: string
}): SalonChartDraft {
  const booking = options.booking ?? null
  const time = parseVisitTimeRange(booking?.visitTimeLabel)
  return {
    bookingId: booking?.id ?? null,
    staffId: booking?.staffId ?? options.defaultStaffId ?? '',
    visitDate: booking?.visitDate ?? options.todayJst ?? jstDate(),
    startTime: time.startTime,
    endTime: time.endTime,
    customTimeLabel: time.customTimeLabel,
    menuSummary: booking?.menuName ?? '',
    visibilityScope: 'all_staff',
    treatmentSummary: '',
    formulaNote: '',
    nextProposal: '',
    cautionNote: '',
    photos: [],
  }
}

/** 下書きが基準状態から変更されているか判定する。 */
export function isSalonChartDraftDirty(draft: SalonChartDraft, baseline: SalonChartDraft): boolean {
  if (
    draft.bookingId !== baseline.bookingId
    || draft.staffId !== baseline.staffId
    || draft.visitDate !== baseline.visitDate
    || draft.startTime !== baseline.startTime
    || draft.endTime !== baseline.endTime
    || draft.customTimeLabel !== baseline.customTimeLabel
    || draft.menuSummary !== baseline.menuSummary
    || draft.visibilityScope !== baseline.visibilityScope
    || draft.treatmentSummary !== baseline.treatmentSummary
    || draft.formulaNote !== baseline.formulaNote
    || draft.nextProposal !== baseline.nextProposal
    || draft.cautionNote !== baseline.cautionNote
    || draft.photos.length !== baseline.photos.length
  ) {
    return true
  }
  return draft.photos.some((photo, index) => {
    const basePhoto = baseline.photos[index]
    return !basePhoto || photo.id !== basePhoto.id || photo.caption !== basePhoto.caption
  })
}

/** 送信前に写真ファイルの形式（JPEG・PNG・WebPのみ、HEIC拒否）・容量・枚数を検査する。 */
export function validateSalonChartPhotoFile(
  file: { name?: string; type?: string; size: number },
  currentCount: number,
): { ok: true; mimeType: AllowedSalonChartPhotoMime } | { ok: false; reason: string } {
  if (currentCount >= SALON_CHART_MAX_PHOTOS) {
    return { ok: false, reason: `写真は最大${SALON_CHART_MAX_PHOTOS}枚まで添付できます` }
  }
  const rawType = (file.type ?? '').trim().toLowerCase()
  const rawName = (file.name ?? '').trim().toLowerCase()
  if (
    rawType === 'image/heic'
    || rawType === 'image/heif'
    || rawName.endsWith('.heic')
    || rawName.endsWith('.heif')
  ) {
    return { ok: false, reason: 'JPEG・PNG・WebPの画像を選んでください' }
  }
  let mimeType: AllowedSalonChartPhotoMime | null = null
  if (rawType === 'image/jpeg' || rawType === 'image/jpg') {
    mimeType = 'image/jpeg'
  } else if (rawType === 'image/png') {
    mimeType = 'image/png'
  } else if (rawType === 'image/webp') {
    mimeType = 'image/webp'
  } else if (!rawType) {
    if (rawName.endsWith('.jpg') || rawName.endsWith('.jpeg')) mimeType = 'image/jpeg'
    else if (rawName.endsWith('.png')) mimeType = 'image/png'
    else if (rawName.endsWith('.webp')) mimeType = 'image/webp'
  }
  if (!mimeType) {
    return { ok: false, reason: 'JPEG・PNG・WebPの画像を選んでください' }
  }
  if (file.size <= 0) {
    return { ok: false, reason: '空のファイルは追加できません' }
  }
  if (file.size > SALON_CHART_MAX_PHOTO_BYTES) {
    return { ok: false, reason: `画像が大きすぎます（${formatBytes(file.size)}）` }
  }
  return { ok: true, mimeType }
}

export function visibilityScopeLabel(scope: SalonChartVisibilityScope): string {
  return scope === 'assigned_and_managers'
    ? '担当スタッフとオーナー・管理者のみ'
    : 'この店舗のスタッフ全員（お客さまには非公開）'
}

/** 読むだけの欄に出す来店日表記（「2026年8月18日（火）」）を作る。 */
export function formatReadOnlyVisitDate(visitDate: string): string {
  const trimmed = visitDate.trim()
  if (!trimmed) return '未設定'
  return formatChartListDate(trimmed).full
}

/** 409 版競合時の「違いを比べる」窓に出す比較行を作る。 */
export function buildSalonChartConflictLines(
  draft: SalonChartDraft,
  saved: SalonChartDetail,
  staffOptions: readonly SalonChartStaffOption[],
): SaveConflictDiffLine[] {
  const lines: SaveConflictDiffLine[] = []
  const staffNameOf = (id: string | null) => {
    if (!id) return '未設定'
    return staffOptions.find((s) => s.id === id)?.displayName ?? (id === saved.staffId && saved.staffName ? saved.staffName : '担当スタッフ')
  }
  if (draft.visitDate !== saved.visitDate) {
    lines.push({ kind: 'change', text: `来店日：あなたの入力「${draft.visitDate ? formatReadOnlyVisitDate(draft.visitDate) : '未設定'}」／最新の保存「${formatReadOnlyVisitDate(saved.visitDate)}」` })
  }
  const draftTime = buildVisitTimeLabel(draft) ?? ''
  const savedTime = (saved.visitTimeLabel ?? '').trim()
  if (draftTime !== savedTime) {
    lines.push({ kind: 'change', text: `来店時刻：あなたの入力「${draftTime || '未設定'}」／最新の保存「${savedTime || '未設定'}」` })
  }
  if ((draft.staffId || null) !== (saved.staffId ?? null)) {
    lines.push({ kind: 'change', text: `担当スタッフ：あなたの入力「${staffNameOf(draft.staffId || null)}」／最新の保存「${staffNameOf(saved.staffId)}」` })
  }
  if (draft.visibilityScope !== saved.visibilityScope) {
    lines.push({ kind: 'change', text: `公開範囲：あなたの入力「${visibilityScopeLabel(draft.visibilityScope)}」／最新の保存「${visibilityScopeLabel(saved.visibilityScope)}」` })
  }
  if (draft.menuSummary.trim() !== saved.menuSummary.trim()) {
    lines.push({ kind: 'change', text: `メニュー：あなたの入力「${draft.menuSummary.trim() || 'なし'}」／最新の保存「${saved.menuSummary.trim() || 'なし'}」` })
  }
  if (draft.treatmentSummary.trim() !== saved.treatmentSummary.trim()) {
    lines.push({ kind: 'change', text: `施術内容：あなたの入力「${draft.treatmentSummary.trim()}」／最新の保存「${saved.treatmentSummary.trim()}」` })
  }
  if (draft.formulaNote.trim() !== saved.formulaNote.trim()) {
    lines.push({ kind: 'change', text: `使った薬剤・配合：あなたの入力「${draft.formulaNote.trim() || 'なし'}」／最新の保存「${saved.formulaNote.trim() || 'なし'}」` })
  }
  if (draft.nextProposal.trim() !== saved.nextProposal.trim()) {
    lines.push({ kind: 'change', text: `次回の提案：あなたの入力「${draft.nextProposal.trim() || 'なし'}」／最新の保存「${saved.nextProposal.trim() || 'なし'}」` })
  }
  if (draft.cautionNote.trim() !== saved.cautionNote.trim()) {
    lines.push({ kind: 'change', text: `この日の注意・引き継ぎ：あなたの入力「${draft.cautionNote.trim() || 'なし'}」／最新の保存「${saved.cautionNote.trim() || 'なし'}」` })
  }
  if (draft.photos.length !== saved.photos.length) {
    lines.push({ kind: 'change', text: `写真枚数：あなたの入力 ${draft.photos.length}枚 ／ 最新の保存 ${saved.photos.length}枚` })
  }
  return lines
}

/** 競合中に他担当の限定カルテへ変わった際、自分の下書きだけを保護コピーするための文字列を作る。 */
export function formatProtectedDraftCopyText(draft: SalonChartDraft): string {
  const time = buildVisitTimeLabel(draft)
  const parts = [
    `来店日：${draft.visitDate}${time ? ` ${time}` : ''}`,
    draft.menuSummary.trim() ? `メニュー：${draft.menuSummary.trim()}` : '',
    `施術内容：\n${draft.treatmentSummary}`,
    draft.formulaNote.trim() ? `使った薬剤・配合：\n${draft.formulaNote}` : '',
    draft.nextProposal.trim() ? `次回の提案：\n${draft.nextProposal}` : '',
    draft.cautionNote.trim() ? `この日の注意・引き継ぎ：\n${draft.cautionNote}` : '',
  ].filter(Boolean)
  return parts.join('\n\n')
}

export interface SiblingBoxSample {
  label: string
  left: number
  top: number
  right: number
  bottom: number
}

export interface ZeroGapFinding {
  direction: 'horizontal' | 'vertical'
  gap: number
  first: string
  second: string
}

/**
 * 同じ親コンテナ内の兄弟要素（block / flex / grid を問わず、文字の行と箱・箱と箱・ボタン同士を含む）の
 * 縦方向・横方向のすき間0（くっつき）を検出する。
 */
export function findSiblingZeroGaps(
  siblings: readonly SiblingBoxSample[],
  minGapPx: number = 4,
): ZeroGapFinding[] {
  const findings: ZeroGapFinding[] = []
  for (let i = 0; i < siblings.length; i += 1) {
    const a = siblings[i]!
    const widthA = a.right - a.left
    const heightA = a.bottom - a.top
    if (widthA <= 1 || heightA <= 1) continue

    for (let j = i + 1; j < siblings.length; j += 1) {
      const b = siblings[j]!
      const widthB = b.right - b.left
      const heightB = b.bottom - b.top
      if (widthB <= 1 || heightB <= 1) continue

      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left)

      if (overlapY > 6) {
        const hDist = Math.max(a.left - b.right, b.left - a.right)
        if (hDist >= -0.5 && hDist < minGapPx) {
          findings.push({
            direction: 'horizontal',
            gap: Number(hDist.toFixed(2)),
            first: a.label,
            second: b.label,
          })
        }
      }

      if (overlapX > 6) {
        const vDist = Math.max(a.top - b.bottom, b.top - a.bottom)
        if (vDist >= -0.5 && vDist < minGapPx) {
          findings.push({
            direction: 'vertical',
            gap: Number(vDist.toFixed(2)),
            first: a.label,
            second: b.label,
          })
        }
      }
    }
  }
  return findings
}
