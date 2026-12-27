/*
 * 書き出しを送ったのに、ファイルをまだ受け取れていない振込データの控え。
 * 書き出しは1回しかできないが、同じ鍵と同じ版で送ると同じファイルを受け取れる。
 * 窓を閉じる・店を替える・画面を読み直す、のどれでも失くさないよう、このタブの間だけ残す。鍵は秘密ではなく、受け取りには本人確認が要る。
 */
export type HeldPayoutExport = { key: string; version: number }

const PREFIX = 'payout-export:'
const memory = new Map<string, HeldPayoutExport>()

export function readHeldPayoutExport(batchId: string): HeldPayoutExport | null {
  const found = memory.get(batchId)
  if (found) return found
  try {
    const saved = JSON.parse(sessionStorage.getItem(PREFIX + batchId) ?? 'null') as Partial<HeldPayoutExport> | null
    return saved && typeof saved.key === 'string' && typeof saved.version === 'number' ? { key: saved.key, version: saved.version } : null
  } catch {
    return null
  }
}

export function holdPayoutExport(batchId: string, held: HeldPayoutExport) {
  memory.set(batchId, held)
  try { sessionStorage.setItem(PREFIX + batchId, JSON.stringify(held)) } catch { /* 保存できない時も、この画面の間は memory で足りる */ }
}

export function releasePayoutExport(batchId: string) {
  memory.delete(batchId)
  try { sessionStorage.removeItem(PREFIX + batchId) } catch { /* 上と同じ */ }
}

/** 試験用。画面の再読み込みと同じく、memory だけを消す。 */
export function forgetPayoutExportMemory() {
  memory.clear()
}
