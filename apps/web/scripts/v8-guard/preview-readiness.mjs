import { expect } from '@playwright/test'

/** 固定時間ではなく、iframe内の日付への当たり判定が戻るまで待つ。 */
export async function waitForDateVisibility(readVisible, expected, timeout = 5000) {
  await expect.poll(readVisible, { timeout, message: '日付の下部を次へ帯が覆わない状態を確認する' }).toBe(expected)
}

/** 一時的な接続の切断だけ1回取り直し、継続する故障や別のエラーは隠さない。 */
export async function fetchPreviewRoute(route) {
  try { return await route.fetch() }
  catch (error) {
    if (!/\bECONNRESET\b/.test(String(error))) throw error
    return route.fetch()
  }
}
