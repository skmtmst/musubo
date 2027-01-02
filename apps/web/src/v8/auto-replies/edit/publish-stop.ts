import type { Stop } from '@/components/shared/stop-notice'
import type { PublishGate } from '@/v8/auto-replies/publish/publish-flow'
import type { WizardStep } from './wizard-model'

const isTriggerReason = (reason: string) => /言葉|LINEアカウント/.test(reason)
const reasonsOf = (gate: PublishGate) => gate.detail.split(' / ')

/** きっかけと返す内容の確認は同じ理由をまとめて持つので、その行に当たる理由だけを取り出す。無ければ null。 */
export function contentReasonOf(gate: PublishGate | undefined, kind: 'trigger' | 'response'): string | null {
  if (gate?.state !== 'blocked') return null
  return reasonsOf(gate).filter((reason) => isTriggerReason(reason) === (kind === 'trigger')).join(' / ') || null
}

/** 確認の4つ（きっかけ・返す内容・試し・重なり。`publishGates` の並び）から、最初に直す1つを選ぶ。 */
export function autoReplyStopOf(gates: readonly PublishGate[], { loading = false, goToStep }: { loading?: boolean; goToStep: (step: WizardStep) => void }): Stop {
  const [content, , test, overlap] = gates
  const to = (label: string, step: WizardStep) => ({ label, onPress: () => goToStep(step) })
  if (loading) return { message: '設定を確かめています。終わってから、もう一度押してください。' }
  if (content?.state === 'blocked') {
    const reason = reasonsOf(content).find(isTriggerReason) ?? reasonsOf(content)[0]
    return { message: `${reason}。`, fix: isTriggerReason(reason) ? to('反応する言葉を見直す', 'trigger') : to('返す内容を見直す', 'response') }
  }
  if (content?.state === 'ok') {
    if (overlap && overlap.state !== 'ok') return { message: overlap.state === 'blocked' ? `重なる自動応答の${overlap.detail}。` : 'ほかの自動応答との重なりを、まだ確かめていません。', fix: to('重なりを確かめる', 'priority') }
    if (test && test.state !== 'ok') return { message: test.state === 'blocked' ? `${test.detail}。` : 'まだ試していません。', fix: to('試す', 'priority') }
  }
  return { message: '設定を確かめられませんでした。しばらくおいてから、もう一度押してください。' }
}
