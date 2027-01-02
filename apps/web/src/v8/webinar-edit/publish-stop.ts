import type { Stop } from '@/components/shared/stop-notice'
import type { StepKey } from './helpers'

/** 足りない物の文と、直すボタン。見出しは「できている」形なので、そのまま理由にしない。 */
const BLOCKERS: Record<string, { message: string; label: string; step: StepKey }> = {
  video_ready: { message: '動画の準備ができていません。', label: '動画を見直す', step: 'video' },
  delivery_schedule: { message: '配信枠が1件もありません。', label: '配信枠を設定する', step: 'video' },
  form_active: { message: '申込フォームが公開されていません。', label: 'フォームを選ぶ', step: 'cta' },
  cta_range: { message: '案内ボタンが無いか、表示する時刻・URLが正しくありません。', label: '案内ボタンを見直す', step: 'cta' },
  notification_duplicates: { message: '同じ人への通知が重なっています。', label: '通知を見直す', step: 'notifications' },
  action_dependencies: { message: '視聴後アクションで使う物が見つかりません。', label: '視聴後の動きを見直す', step: 'notifications' },
}

/** 手順の並びで最初に直す1つ。 */
export function webinarStopOf(failed: ReadonlyArray<{ key: string; label: string }>, goStep: (step: StepKey) => void): Stop | null {
  const key = Object.keys(BLOCKERS).find((item) => failed.some((check) => check.key === item))
  if (!key) return failed[0] ? { message: `${failed[0].label}がまだです。` } : null
  const { message, label, step } = BLOCKERS[key]
  return { message, fix: { label, onPress: () => goStep(step) } }
}
