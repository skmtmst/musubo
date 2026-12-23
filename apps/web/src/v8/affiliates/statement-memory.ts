import type { AffiliateSettlementResume } from '@/lib/api'

export type FailedStatementRecord = {
  affiliateId: string
  affiliateName: string
  kind: 'failed' | 'uncertain'
  reason: string
}

export type StatementNoticeState = {
  status: 'sent' | 'failed' | 'unknown' | 'skipped'
  retryable: boolean
}

export type ScopedStatementMemory = {
  issuedIds: Set<string>
  problems: FailedStatementRecord[]
  noticeStates: Record<string, StatementNoticeState>
  /** 送り直せたか確認できない人。台帳を読んで、その人の状態が分かった時だけ外す。 */
  uncertainNoticeIds: Set<string>
  /** その人へ最後に送った時点の番号。これより後に始めた読み取りだけが、その人の状態を変えられる。 */
  sentAt: Map<string, number>
}

export function newStatementMemory(): ScopedStatementMemory {
  return { issuedIds: new Set(), problems: [], noticeStates: {}, uncertainNoticeIds: new Set(), sentAt: new Map() }
}

/** 送信の開始と、結果を書き留めた時に番号を進める。読み取りは、始めた時の `now()` を持つ。 */
export function createStatementClock() {
  let current = 0
  return {
    now: () => current,
    stamp: (memory: ScopedStatementMemory, affiliateIds: string[]) => {
      current += 1
      for (const id of affiliateIds) memory.sentAt.set(id, current)
    },
  }
}

/**
 * 読んだ台帳を控えへ写し、画面に出してよい台帳を返す。
 * 読み取りを始めた後に送った人だけは、古い返事を捨てて控えの状態のまま返す。
 */
export function acceptLedger(memory: ScopedStatementMemory, ledger: AffiliateSettlementResume, readAt: number): AffiliateSettlementResume {
  const affiliates = ledger.affiliates.map((item) => {
    if (readAt >= (memory.sentAt.get(item.affiliateId) ?? 0)) return item
    const notice = memory.noticeStates[item.affiliateId]
    return {
      ...item,
      statementIssued: memory.issuedIds.has(item.affiliateId),
      statementNotificationStatus: notice?.status,
      statementNotificationRetryable: notice?.retryable,
    }
  })
  const issued = affiliates.filter((item) => item.statementIssued)
  memory.issuedIds = new Set(issued.map((item) => item.affiliateId))
  memory.problems = memory.problems.filter((item) => !memory.issuedIds.has(item.affiliateId))
  memory.noticeStates = Object.fromEntries(issued.flatMap((item) => {
    const status = item.statementNotificationStatus
    const notice = status === undefined
      ? memory.noticeStates[item.affiliateId]
      : { status, retryable: status === 'failed' && Boolean(item.statementNotificationRetryable) }
    return notice ? [[item.affiliateId, notice]] : []
  }))
  const known = new Set(ledger.affiliates
    .filter((item) => item.statementNotificationStatus !== undefined && readAt >= (memory.sentAt.get(item.affiliateId) ?? 0))
    .map((item) => item.affiliateId))
  memory.uncertainNoticeIds = new Set([...memory.uncertainNoticeIds].filter((id) => !known.has(id)))
  return { ...ledger, affiliates }
}
