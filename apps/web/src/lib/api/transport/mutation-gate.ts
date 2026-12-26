/**
 * 更新を送る前に通す関所。ふだんは何も置かない。
 * AI が用意した入力を開いている間だけ、同じ入力が2回保存されないように置く。
 */
/** unknown は、送ったが返事が分からない時。保存されているかもしれない。 */
export type SaveOutcome = 'saved' | 'failed' | 'unknown'
export type MutationGate = (method: string, path: string) => Promise<((outcome: SaveOutcome) => void) | void>

let gate: MutationGate | null = null

export function setMutationGate(next: MutationGate | null): void { gate = next }

/** 関所が断る時は、ここで投げる。更新は送られない。 */
export async function passMutationGate(method: string, path: string): Promise<(outcome: SaveOutcome) => void> {
  return (gate ? await gate(method, path) : undefined) ?? (() => {})
}

let held = false
const listeners = new Set<() => void>()

/** 人がまだ何も保存していない間、画面の自動の下書き保存を休ませる。 */
export function holdAutosave(next: boolean): void {
  if (held === next) return
  held = next
  for (const listener of listeners) listener()
}
export const isAutosaveHeld = (): boolean => held
export function subscribeAutosaveHold(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
