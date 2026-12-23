import { encodePng } from './v8-png.mjs'

/** 写真の安全確認パネルの画面確認用画像（320×240 の単色カードと中央の円）。 */
const PHOTO_SAFETY_PREVIEW_PNG = (() => {
  const width = 320
  const height = 240
  const rgba = Buffer.alloc(width * height * 4)
  const cx = width / 2
  const cy = height / 2
  const radiusSq = 56 * 56
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dx = x - cx
      const dy = y - cy
      const inside = dx * dx + dy * dy <= radiusSq
      const i = (y * width + x) * 4
      rgba[i] = inside ? 142 : 216
      rgba[i + 1] = inside ? 176 : 231
      rgba[i + 2] = inside ? 150 : 219
      rgba[i + 3] = 255
    }
  }
  return encodePng({ width, height, rgba })
})()

/** 審査用画像の模擬応答。版指定が正の整数でない場合は 409 を返す。 */
export function photoSafetyPreviewMock(method, url, res) {
  if (method !== 'GET' || !/^\/api\/nen-members\/photos\/[^/]+\/safety\/preview$/.test(url.pathname)) return false
  const revision = url.searchParams.get('revision') ?? ''
  if (!/^[1-9]\d*$/.test(revision)) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.writeHead(409).end(JSON.stringify({ success: false, code: 'PHOTO_SAFETY_PENDING', error: '写真の安全性を確認中です' }))
    return true
  }
  res.setHeader('Content-Type', 'image/png')
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.writeHead(200).end(PHOTO_SAFETY_PREVIEW_PNG)
  return true
}
