import type { Stop } from '@/components/shared/stop-notice'
import type { WizardStep } from './wizard-model'

const isTriggerReason = (reason: string) => /言葉|LINEアカウント/.test(reason)

/** サーバーの確認で足りなかった物から、最初に直す1つを選ぶ。試しと重なりは任意なので止めない。 */
export function autoReplyStopOf(errors: readonly string[], goToStep: (step: WizardStep) => void): Stop | null {
  const reason = errors.find(isTriggerReason) ?? errors[0]
  if (!reason) return null
  const [label, step] = isTriggerReason(reason) ? ['反応する言葉を見直す', 'trigger'] as const : ['返す内容を見直す', 'response'] as const
  return { message: `${reason}。`, fix: { label, onPress: () => goToStep(step) } }
}
