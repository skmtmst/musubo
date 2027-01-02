import { fetchApi } from './api'

const asked = new Set<string>()

/**
 * お客さまの画面に「QRコードをスキャン」を出せるよう、LINE 側の読み取りの設定をオンにする。店ごとに1回だけ頼む。
 * できなくても店の人の操作は止めない。お客さまは、今までどおり LINE のカメラで読める。
 */
export async function enableStampQrReader(accountId: string): Promise<void> {
  if (asked.has(accountId)) return
  asked.add(accountId)
  // LINE 側に断られた店へは、画面を読み直すまで頼み直さない。つながらなかった時だけ、次に開いた時に頼む。
  try { await fetchApi('/api/visit-stamps/qr-reader', { method: 'POST', body: JSON.stringify({ accountId }) }) } catch { asked.delete(accountId) }
}
