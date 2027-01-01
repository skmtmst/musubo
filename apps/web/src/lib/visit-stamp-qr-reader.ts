import { fetchApi } from './api'

const asked = new Set<string>()

/**
 * お客さまの画面に「QRコードをスキャン」を出せるよう、LINE 側の読み取りの設定をオンにする。店ごとに1回だけ頼む。
 * できなくても店の人の操作は止めない（次に来店スタンプの画面を開いた時に、もう一度頼む）。お客さまは、今までどおり LINE のカメラで読める。
 */
export async function enableStampQrReader(accountId: string): Promise<void> {
  if (asked.has(accountId)) return
  asked.add(accountId)
  let enabled = false
  try {
    enabled = (await fetchApi<{ data?: { enabled?: boolean } }>('/api/visit-stamps/qr-reader', { method: 'POST', body: JSON.stringify({ accountId }) })).data?.enabled === true
  } catch { /* つながらない時は、次の機会に頼む。 */ }
  if (!enabled) asked.delete(accountId)
}
