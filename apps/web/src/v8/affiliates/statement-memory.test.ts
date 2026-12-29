import { afterEach, expect, it } from 'vitest'
import { clearApiReadCache, shareApiRead } from '@/lib/api/transport/read-cache'
import type { AffiliateSettlementResume } from '@/lib/api'
import { acceptLedger, createStatementClock, newStatementMemory, noticeFromLedger, noticeFromResponse, noticeToLedger } from './statement-memory'

afterEach(() => { clearApiReadCache() })

const ledger = (statementNotificationStatus: 'failed' | 'unknown') => ({
  settlementId: 's1',
  affiliates: [{ affiliateId: 'p1', statementIssued: true, statementNotificationStatus, statementNotificationRetryable: statementNotificationStatus === 'failed' }],
}) as unknown as AffiliateSettlementResume

it('送る前に始まった取得中の読み取りに相乗りせず、確認できない人を古い台帳で押せる形に変えない', async () => {
  const answers: Array<(value: AffiliateSettlementResume) => void> = []
  const readLedger = () => shareApiRead<AffiliateSettlementResume>('/api/affiliate-settlements/current?lineAccountId=a', 'ledger', () => new Promise((resolve) => { answers.push(resolve) }), false)
  const clock = createStatementClock()
  const memory = newStatementMemory()

  clock.beginRead()
  void readLedger()
  clock.stamp(memory, ['p1'])
  memory.issuedIds.add('p1')
  memory.uncertainNoticeIds.add('p1')
  clock.stamp(memory, ['p1'])

  const read = clock.beginRead()
  const checking = readLedger()
  answers[0]!(ledger('failed'))
  answers[1]?.(ledger('unknown'))
  const accepted = acceptLedger(memory, await checking, read)
  expect(accepted.affiliates[0]).toMatchObject({ statementNotificationStatus: 'unknown', statementNotificationRetryable: false })
})

it('状態の無い返事と、記録の無い返事は、送れたとも送り直せるとも言わない', () => {
  expect(noticeFromResponse({}, 'st-1')).toEqual({ status: 'unknown', retryable: false, statementId: 'st-1' })
  expect(noticeFromResponse({ notificationStatus: 'unknown', notificationRetryable: true, notificationRecorded: false })).toEqual({ status: 'unknown', retryable: false, unrecorded: true })
})

it('リンクを開けない理由がある時は、送り直せるとは言わず、理由を台帳の形と行き来しても落とさない', () => {
  const notice = noticeFromResponse({ notificationStatus: 'failed', notificationRetryable: true, statementLinkState: 'expired' }, 'st-1')
  expect(notice).toEqual({ status: 'failed', retryable: false, link: 'expired', statementId: 'st-1' })
  expect(noticeFromLedger(noticeToLedger(notice) as AffiliateSettlementResume['affiliates'][number])).toEqual(notice)
})
