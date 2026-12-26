import type { ApiBroadcast, BroadcastDisplayStatus } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { formatDate as polishFormatDate } from '@/lib/format'


/*
 * ★V8 一斉配信の詳細・予約したあとで使う、見せ方の小さな関数。
 * 今の画面（app/broadcasts/broadcast-display.ts・detail/broadcast-insight-display.ts）
 * から写した。src/v8 は古い画面ファイルを import できないので写しで持つ。
 */

const DISPLAY_STATUS_LABELS: Record<BroadcastDisplayStatus, string> = {
  draft: '下書き',
  pending_approval: '承認待ち',
  scheduled: '予約済み',
  preparing: '送信準備',
  sending: '送信中',
  sent: '送信済み',
  needs_confirmation: '確認が必要',
  partial_failed: '一部失敗',
  failed: '失敗',
  stopped: '停止',
  expired: '期限切れ',
}

/** displayStatus を返さない古い応答や、承認操作直後の再判定向けの変換。 */
function fallbackDisplayStatus(
  broadcast: ApiBroadcast,
  approvalOverride?: ApiBroadcast['approvalStatus'],
): BroadcastDisplayStatus {
  const approval = approvalOverride ?? broadcast.approvalStatus
  if (approval === 'pending') return 'pending_approval'
  if (approval === 'expired') return 'expired'
  if (broadcast.stopped) return 'stopped'
  if (broadcast.status === 'sending') return 'sending'
  if (broadcast.status === 'scheduled') return 'scheduled'
  if (broadcast.status === 'sent') return 'sent'
  return 'draft'
}

/** 表示に使う状態と言葉。承認APIから最新の状態が届いているときは送信前の承認表示へ即座に反映する。 */
export function displayStatusOf(
  broadcast: ApiBroadcast,
  latestApprovalStatus?: ApiBroadcast['approvalStatus'],
): { status: BroadcastDisplayStatus; label: string } {
  const beforeDelivery = !broadcast.stopped && (broadcast.status === 'draft' || broadcast.status === 'scheduled')
  if (beforeDelivery && latestApprovalStatus !== undefined) {
    if (latestApprovalStatus === 'pending') {
      const scheduledMs = broadcast.scheduledAt ? Date.parse(broadcast.scheduledAt) : Number.NaN
      const expired = (broadcast.displayStatus === 'expired' && broadcast.approvalStatus === 'pending')
        || (Number.isFinite(scheduledMs) && scheduledMs <= Date.now())
      const status: BroadcastDisplayStatus = expired ? 'expired' : 'pending_approval'
      const label = status === broadcast.displayStatus && broadcast.displayStatusLabel
        ? broadcast.displayStatusLabel
        : DISPLAY_STATUS_LABELS[status]
      return { status, label }
    }
    if (latestApprovalStatus === 'expired') {
      const label = broadcast.displayStatus === 'expired' && broadcast.displayStatusLabel
        ? broadcast.displayStatusLabel
        : DISPLAY_STATUS_LABELS.expired
      return { status: 'expired', label }
    }
    const hadPendingOrExpired = broadcast.displayStatus === 'pending_approval'
      || broadcast.displayStatus === 'expired'
      || broadcast.approvalStatus === 'pending'
      || broadcast.approvalStatus === 'expired'
    if (hadPendingOrExpired) {
      const status = fallbackDisplayStatus(broadcast, latestApprovalStatus)
      return { status, label: DISPLAY_STATUS_LABELS[status] }
    }
  }
  const status = broadcast.displayStatus ?? fallbackDisplayStatus(broadcast)
  return { status, label: broadcast.displayStatusLabel ?? DISPLAY_STATUS_LABELS[status] ?? status }
}

/** 「この配信のリンクを押していない人」を宛先にした作成画面のURL。宛先は condition 引継ぎ。 */
export function chaseHref(broadcastId: string): string {
  const condition = JSON.stringify({
    operator: 'AND',
    rules: [{ type: 'broadcast_link_clicked', value: { broadcastId, clicked: false } }],
  })
  return `/broadcasts/new?duplicateFrom=${encodeURIComponent(broadcastId)}&condition=${encodeURIComponent(condition)}`
}

/** 割合の書き方（0〜1 と 0〜100 の両方の形で来る値に対応）。 */
export function rateText(rate: number | null | undefined): string {
  if (rate == null || !Number.isFinite(rate)) return '—'
  return `${(rate <= 1 ? rate * 100 : rate).toFixed(1)}%`
}

/**
 * 作成の5つの手順（`draft_step` と同じ並び）。言葉は ★V8 の絵
 * （詳細の下書き ・予約したあと ）どおり。
 * key は作成画面の `?step=` と同じ。
 */
export const CREATION_STEPS: ReadonlyArray<{ key: string; order: number; label: string }> = [
  { key: 'basic', order: 1, label: '基本設定' },
  { key: 'audience', order: 2, label: '対象者' },
  { key: 'message', order: 3, label: 'メッセージ' },
  { key: 'schedule', order: 4, label: '送信設定' },
  { key: 'confirm', order: 5, label: '確認' },
]

/** 「8月24日（月）10:00」。無い・読めないときは「—」。 */
export function formatBroadcastDateTime(value: string | null | undefined): string {
  return polishFormatDate(value, { style: 'detail', fallback: '—' })
}



/** スマホの札の短い日時「8/24（月）10:00」。 */
export function formatShortDateTime(value: string | null | undefined): string {
  return polishFormatDate(value, { style: 'list', fallback: '' })
}



/** 「8月19日」（承認した日など、曜日も時刻も要らない日付）。 */
export function formatMonthDay(value: string | null | undefined): string {
  return polishFormatDate(value, { style: 'day' })
}

/** 予約取消の409に含まれる現在の配信状態を、次の行動が分かる言葉にする。 */
export function cancelConflictMessage(data: unknown): string {
  const status = data && typeof data === 'object' && 'status' in data ? data.status : undefined
  if (status === 'sending' || status === 'sent') return '送信が始まったため取り消せません。読み直してください'
  if (status === 'draft' || status === 'cancelled') return 'すでに取り消されています。読み直してください'
  return 'ほかの人が予約を変えました。読み直してから、もう一度選んでください'
}
