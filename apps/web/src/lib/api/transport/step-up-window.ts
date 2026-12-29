import type { StepUpPurpose } from '../types/access'
import { isStepUpRequired } from './errors'

type Gate = (purpose: StepUpPurpose, action: string) => Promise<string | null>
let host: Gate | null = null
const waiting = new Map<StepUpPurpose, Promise<string | null>>()

/** 管理画面の外枠が、本人確認の窓を1つだけ置いて登録する。戻り値で外す。 */
export function registerStepUpHost(gate: Gate): () => void {
  host = gate
  return () => { if (host === gate) host = null }
}

/**
 * 本人確認が要ると断られた時だけ、共通の窓を出して1回だけやり直す。
 * 窓を閉じた時・窓を置けない画面では、断られた理由をそのまま返す。
 * 同じ確認を同時に求められた時は、窓を1つにまとめる。
 */
export async function withStepUpWindow<T>(purpose: StepUpPurpose, action: string, run: (stepUpToken?: string) => Promise<T>): Promise<T> {
  try { return await run() } catch (error) {
    if (!host || !isStepUpRequired(error)) throw error
    let pending = waiting.get(purpose)
    if (!pending) {
      pending = host(purpose, action).finally(() => waiting.delete(purpose))
      waiting.set(purpose, pending)
    }
    const token = await pending
    if (!token) throw error
    return run(token)
  }
}
