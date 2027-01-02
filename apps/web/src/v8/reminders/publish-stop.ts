import type { ReminderValidationResult } from '@line-crm/shared'
import type { Stop, StopFix } from '@/components/shared/stop-notice'

type ReminderCheck = ReminderValidationResult['checks'][number]
type Stage = 'basics' | 'target' | 'preview' | null

/** `stage` が null の時は「通知の中身」。 */
export function editHref(reminderId: string, stage: Stage): string {
  return `/reminders/edit?id=${encodeURIComponent(reminderId)}${stage ? `&stage=${stage}` : ''}`
}

/** 手順の並び。文が無い物は、サーバーの文をそのまま出す（件数や選び忘れた物の名前が入る）。 */
const FIXES: ReadonlyArray<{ key: string; label: string; stage: Stage; message?: string }> = [
  { key: 'name', label: '名前を入れる', stage: 'basics', message: '名前が入っていません。' },
  { key: 'account', label: 'LINEアカウントを見直す', stage: 'basics', message: '送信元のLINEアカウントが選ばれていません。' },
  { key: 'trigger_field', label: '基準日を選ぶ', stage: 'basics' },
  { key: 'leap_year_policy', label: '2月29日の扱いを選ぶ', stage: 'basics' },
  { key: 'stop_conditions', label: '止める条件を決める', stage: 'target', message: '止める条件が1つも決まっていません。' },
  { key: 'steps', label: '通知を作る', stage: null, message: '通知が1つもありません。' },
  { key: 'messages', label: '送る内容を入れる', stage: null },
  { key: 'booking_placeholders', label: '送る内容を見直す', stage: null },
  { key: 'duplicate_schedule', label: '送る時刻を見直す', stage: null },
]

/** 足りない確認を直すボタン。 */
function reminderFixOf(reminderId: string, key: string): StopFix {
  const fix = FIXES.find((item) => item.key === key)
  return { label: fix?.label ?? '設定を見直す', href: editHref(reminderId, fix ? fix.stage : 'basics') }
}

/** サーバーの確認で足りなかった物から、最初に直す1つを選ぶ。テスト送信は任意なので止めない。 */
export function reminderStopOf(reminderId: string, checks: readonly ReminderCheck[]): Stop | null {
  const failed = checks.filter((check) => check.key !== 'test_send' && check.status !== 'passed')
  const first = FIXES.map((item) => failed.find((check) => check.key === item.key)).find(Boolean) ?? failed[0]
  if (!first) return null
  const message = FIXES.find((item) => item.key === first.key)?.message ?? first.message
  return { message: message.endsWith('。') ? message : `${message}。`, fix: reminderFixOf(reminderId, first.key) }
}

/** 消えたテンプレートやタグなど、サーバーが断った理由を、直す手順へのボタンにする。 */
export function reminderRefusedStop(reminderId: string, reason: string): Stop {
  const [label, stage]: [string, Stage] = /基準日/.test(reason) ? ['基準日を選ぶ', 'basics']
    : /テンプレート|通知|本文|送る内容/.test(reason) ? ['通知の中身を見直す', null]
      : /タグ|条件|対象/.test(reason) ? ['対象者を見直す', 'target'] : ['基本設定を見直す', 'basics']
  return { message: reason.endsWith('。') ? reason : `${reason}。`, fix: { label, href: editHref(reminderId, stage) } }
}
