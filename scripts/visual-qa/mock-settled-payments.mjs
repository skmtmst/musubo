export { unpaidSettlementsRead, respondPayoutPreparation } from './unpaid-settlements-mock.mjs'
/** 1人の確定した支払いの見本。明細と知らせの状態を1つずつ並べる。ほかの道なら null。 */
export function settledPaymentsRead(pathname) {
  if (!/^\/api\/affiliate-payments\/[^/]+\/settlements$/.test(pathname)) return null
  const row = (id, day, amount, conversionCount, rest) => ({
    settlementId: `settlement-${id}`, state: 'partial', version: 1, kind: 'single',
    periodFrom: `2026-08-${day}T00:00:00.000Z`, periodTo: `2026-08-${day}T03:00:00.000Z`, closedAt: `2026-08-${day}T03:00:00.000Z`,
    amount, conversionCount, matchesKey: false, statementIssuable: true, statement: null, ...rest,
  })
  const statement = (id) => ({ id: `statement-${id}`, createdAt: '2026-08-20T03:00:00.000Z', expiresAt: '2026-09-19T03:00:00.000Z' })
  const noticed = (id, notificationStatus, rest) => ({
    statement: statement(id), statementState: 'ready', notificationStatus, notificationRetryable: false, notificationRecorded: true, ...rest,
  })
  return {
    success: true,
    data: {
      truncated: false,
      items: [
        row('1', '24', 31400, 12, {}),
        row('5', '22', 8000, 2, { statement: statement('5'), statementState: 'preparing' }),
        row('6', '21', 6000, 1, { statement: statement('6'), statementState: 'stalled' }),
        row('2', '20', 5000, 1, noticed('2', 'failed', { notificationRetryable: true })),
        row('8', '18', 7000, 2, noticed('8', 'failed', { statementLinkState: 'expired' })),
        row('9', '17', 4000, 1, noticed('9', 'failed', { statementLinkState: 'ending' })),
        row('3', '15', 12000, 3, noticed('3', 'unknown')),
        row('7', '10', 9000, 2, noticed('7', 'unknown', { notificationRecorded: false })),
        row('4', '01', 72000, 18, { state: 'closed', kind: 'period', ...noticed('4', 'sent') }),
      ],
    },
  }
}

/** 締めの期間は頼まれた期間を返す（本物と同じ）。無いときは見本の期間。 */
export function settlementPreviewRead(pathname, query, preview) {
  if (pathname !== '/api/affiliate-settlements/preview') return null
  return { success: true, data: { ...preview, periodFrom: query.get('periodFrom') ?? preview.periodFrom, periodTo: query.get('periodTo') ?? preview.periodTo } }
}
