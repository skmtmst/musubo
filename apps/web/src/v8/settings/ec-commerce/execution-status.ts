import type { EcFailureKind, EcActionExecutionStatus } from '@/lib/api'
import type { StatusBadgeTone } from '@/components/shared/status-badge'
import { knownValue } from '@/lib/known-value'

/* 失敗・見送りの分類（app/ec-commerce/ec-failure.ts の写し。表示語だけ）。 */
export const FAILURE_KIND_LABEL: Record<EcFailureKind, string> = {
  unlinked: '未連携',
  not_following: 'フォロー外',
  permission: '権限・認証',
  communication: '通信の失敗',
  rejected: '送信の拒否',
  by_setting: '設定で停止',
  internal: '処理の失敗',
}

type StatusTone = StatusBadgeTone
export const ACTION_STATUS: Record<EcActionExecutionStatus, { label: string; tone: StatusTone }> = {
  pending: { label: '処理中', tone: 'info' },
  processing: { label: '処理中', tone: 'info' },
  succeeded: { label: '処理完了', tone: 'success' },
  skipped: { label: '送信なし', tone: 'neutral' },
  retryable_failed: { label: '失敗', tone: 'danger' },
  permanent_failed: { label: '失敗', tone: 'danger' },
}

/** 知らない処理状態は落とさず、中立の「状態不明」で出す。 */
export const UNKNOWN_ACTION_STATUS: { label: string; tone: StatusTone } = { label: '状態不明', tone: 'neutral' }
export function actionStatusInfo(status: string): { label: string; tone: StatusTone } {
  return knownValue(ACTION_STATUS, status, UNKNOWN_ACTION_STATUS)
}

/** 知らない失敗の分類は「分類不明」と出す。 */
export function failureKindLabel(kind: string): string {
  return knownValue(FAILURE_KIND_LABEL, kind, '分類不明')
}
