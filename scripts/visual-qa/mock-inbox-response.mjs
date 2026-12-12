/** 受信箱の撮影用応答をHTTPへ渡す。対象外は既存の経路へ進む。 */
export function writeInboxMockResponse(res, result) {
  if (!result) return false
  res.setHeader('Content-Type', 'application/json')
  res.writeHead(result.status).end(JSON.stringify(result.body))
  return true
}
