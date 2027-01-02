import type { Stop } from '@/components/shared/stop-notice'
import type { WizardStep } from './wizard-model'

/** サーバーの理由を、足りない物が分かる文にする。無い物はサーバーの文をそのまま使う。 */
const WORDS: Record<string, string> = {
  '対象のLINEアカウントを選んでください': 'LINEアカウントが選ばれていません。',
  '応答する言葉を入力してください': '反応する言葉がありません。',
  '返信する内容を入力してください': '返す内容がありません。',
  '選んだテンプレートを確認できません': '選んだテンプレートが見つかりません。',
  '応答後に付けるタグを選んでください': '返したあとに付けるタグが選ばれていません。',
  '応答後に付けるタグが対象アカウントにありません': '返したあとに付けるタグが見つかりません。',
}
const isTriggerReason = (reason: string) => /言葉|LINEアカウント|条件|曜日|時間帯/.test(reason)

/** サーバーの確認で足りなかった物から、最初に直す1つを選ぶ。試しと重なりは任意なので止めない。 */
export function autoReplyStopOf(errors: readonly string[], goToStep: (step: WizardStep) => void): Stop | null {
  const reason = errors.find(isTriggerReason) ?? errors[0]
  if (!reason) return null
  const [label, step] = isTriggerReason(reason) ? ['反応する言葉を見直す', 'trigger'] as const : ['返す内容を見直す', 'response'] as const
  return { message: WORDS[reason] ?? (reason.endsWith('。') ? reason : `${reason}。`), fix: { label, onPress: () => goToStep(step) } }
}
