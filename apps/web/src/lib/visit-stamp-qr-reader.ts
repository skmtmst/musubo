import { fetchApi } from './api'

const asked = new Set<string>()

/**
 * お客さまの画面に「QRコードをスキャン」を出せるよう、LINE 側の読み取りの設定をオンにする。店ごとに1回だけ頼む。
 * できなくても店の人の操作は止めない。お客さまは、今までどおり LINE のカメラで読める。
 */
export function enableStampQrReader(accountId: string): void {
  if (asked.has(accountId)) return
  asked.add(accountId)
  void fetchApi('/api/visit-stamps/qr-reader', { method: 'POST', body: JSON.stringify({ accountId }) }).catch(() => { asked.delete(accountId) })
}
