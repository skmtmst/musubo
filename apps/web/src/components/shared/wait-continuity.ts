'use client'

import { createContext, useContext, useEffect, useState } from 'react'

/** 待ちの段が替わる間に許す切れ目。これより空いたら、別の待ちとして数え直す。 */
const GAP_MS = 100

/** 1つの道で続いている待ち。確認の段や画面自身の読み込みへ替わっても、始まりの時刻を引き継ぐ。 */
export class WaitChain {
  private since: number | null = null
  private endedAt: number | null = null
  private holders = 0

  private active(now: number): boolean {
    return this.since !== null && (this.holders > 0 || (this.endedAt !== null && now - this.endedAt <= GAP_MS))
  }

  elapsed(now = Date.now()): number {
    return this.active(now) ? now - this.since! : 0
  }

  /** start は待ちの始まりになれる物（入口の確認）だけが渡す。画面の読み込みは続きにだけ加わる。 */
  hold(start: boolean, now = Date.now()): () => void {
    if (!this.active(now)) {
      if (!start) return () => {}
      this.since = now
    }
    this.holders += 1
    return () => {
      this.holders -= 1
      if (this.holders === 0) this.endedAt = Date.now()
    }
  }
}

export const WaitChainContext = createContext<WaitChain | null>(null)

/** 続いている待ちに加わり、始まりからの時間を返す。続きでなければ 0。 */
export function useWaitElapsed(start = false): number {
  const chain = useContext(WaitChainContext)
  const [elapsed] = useState(() => chain?.elapsed() ?? 0)
  useEffect(() => chain?.hold(start), [chain, start])
  return elapsed
}
