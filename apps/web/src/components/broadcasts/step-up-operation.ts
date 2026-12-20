'use client'

import { isStepUpRequired, useStepUpGate } from '@/components/step-up-prompt'
import type { StepUpPurpose } from '@/lib/api'

export class StepUpCancelled extends Error {}
/** 本人確認の前には、トークン引数を渡さない。 */
export const stepUpArgs = (token?: string): [string?] => token ? [token] : []
export type StepUpRunner = <T>(operation: (token?: string) => Promise<T>, purpose?: StepUpPurpose, current?: () => boolean) => Promise<T>

/** 拒否されたAPIだけを一度やり直す。作成済みの下書き・確認人数・版はそのまま使う。 */
export async function retryWithStepUp<T>(
  operation: (token?: string) => Promise<T>,
  gate: (purpose: StepUpPurpose, action: string) => Promise<string | null>,
  purpose: StepUpPurpose = 'broadcast.send',
  current: () => boolean = () => true,
): Promise<T> {
  if (!current()) throw new StepUpCancelled()
  try { return await operation() } catch (error) {
    if (!isStepUpRequired(error)) throw error
    if (!current()) throw new StepUpCancelled()
    const token = await gate(purpose, purpose === 'broadcast.approval' ? '一斉配信を承認する' : '一斉配信を送る')
    if (!token || !current()) throw new StepUpCancelled()
    return operation(token)
  }
}

export function useBroadcastStepUp() {
  const { gate, prompt, cancel } = useStepUpGate()
  const run: StepUpRunner = (operation, purpose, current) => retryWithStepUp(operation, gate, purpose, current)
  return { run, prompt, cancel }
}
