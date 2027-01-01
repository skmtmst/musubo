/** 過去の締め2か月分と、口座未登録で止まる支払いの見本。共有DBや通知は使わない。 */
const items = [
  { settlementId: 'aug', version: 1, periodFrom: '2026-07-31T15:00:00Z', periodTo: '2026-08-31T14:59:59Z', totalAmount: 150000, payeeCount: 20 },
  { settlementId: 'sep', version: 1, periodFrom: '2026-08-31T15:00:00Z', periodTo: '2026-09-30T14:59:59Z', totalAmount: 80000, payeeCount: 12 },
]
export function unpaidSettlementsRead(pathname, query) {
  if (pathname === '/api/affiliate-settlements/unpaid') return { success: true, data: { items: Number(query.get('offset') ?? 0) === 0 ? items : [], hasMore: false } }
  if (pathname !== '/api/affiliate-settlements/current') return null
  const item = items.find(item => item.settlementId === query.get('settlementId'))
  return { success: true, data: item ? { ...item, state: 'closed', closedAt: item.periodTo, conversionCount: 20,
    affiliates: [{ affiliateId: 'person', affiliateName: '田中 花子', code: 'tanaka', amount: item.totalAmount, conversionCount: 20,
      bankProfileRegistered: false, transferRequired: true, statementIssued: false }], batch: null } : null }
}
export function unpaidSettlementsWrite(body) {
  return items.some(item => item.settlementId === body.settlementId)
    ? { success: false, error: '振込先が未登録の紹介者がいます', code: 'PAYOUT_BANK_MISSING', missingAffiliateIds: ['person'] } : null
}

/** 画面確認用の振込準備。実際の保存や送信はしない。 */
export function respondPayoutPreparation(req, res, fallback) {
  let raw = ''
  req.on('data', chunk => { raw += chunk })
  req.on('end', () => {
    let body = {}
    try { body = JSON.parse(raw || '{}') ?? {} } catch {}
    const refused = unpaidSettlementsWrite(body)
    res.writeHead(refused ? 409 : 201).end(JSON.stringify(refused ?? { success: true, data: fallback }))
  })
}
