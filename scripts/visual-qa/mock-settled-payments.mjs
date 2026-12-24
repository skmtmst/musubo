/** 1人の確定した支払いの見本。明細と知らせの状態を1つずつ並べる。ほかの道なら null。 */
export function settledPaymentsRead(pathname) {
  if (!/^\/api\/affiliate-payments\/[^/]+\/settlements$/.test(pathname)) return null
  const row = (id, day, amount, conversionCount, rest) => ({
    settlementId: `settlement-${id}`, state: 'partial', version: 1, kind: 'single',
    periodFrom: `2026-08-${day}T00:00:00.000Z`, periodTo: `2026-08-${day}T03:00:00.000Z`, closedAt: `2026-08-${day}T03:00:00.000Z`,
    amount, conversionCount, matchesKey: false, statementIssuable: true, statement: null, ...rest,
  })
  const statement = (id) => ({ id: `statement-${id}`, createdAt: '2026-08-20T03:00:00.000Z', expiresAt: '2026-09-19T03:00:00.000Z' })
  return {
    success: true,
    data: {
      truncated: false,
      items: [
        row('1', '24', 31400, 12, {}),
        row('2', '20', 5000, 1, { statement: statement('2'), notificationStatus: 'failed', notificationRetryable: true }),
        row('3', '15', 12000, 3, { statement: statement('3'), notificationStatus: 'unknown', notificationRetryable: false }),
        row('4', '01', 72000, 18, { state: 'closed', kind: 'period', statement: statement('4'), notificationStatus: 'sent', notificationRetryable: false }),
      ],
    },
  }
}
