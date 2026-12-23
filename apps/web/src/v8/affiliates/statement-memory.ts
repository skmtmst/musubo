import type { AffiliateSettlementResume } from '@/lib/api'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'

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
  /** 最後に受け入れた読み取りの番号と、その台帳。 */
  acceptedRead: number
  ledger: AffiliateSettlementResume | null
}

/** 台帳の読み取り1回。読み始めに取った番号と、返事を写す時点で最も新しい読み取りだったか。 */
export type LedgerRead = { number: number; isLatest: () => boolean }

export function newStatementMemory(): ScopedStatementMemory {
  return { issuedIds: new Set(), problems: [], noticeStates: {}, uncertainNoticeIds: new Set(), sentAt: new Map(), acceptedRead: 0, ledger: null }
}

/** 送信と読み取りに、1つの通し番号を付ける。送信は、始めた時と結果を書き留めた時に番号を進める。 */
export function createStatementClock() {
  let current = 0
  let latestRead = 0
  return {
    /** 取得中の読み取りは送る前の台帳かもしれないので、番号を取った読み取りは相乗りさせず新しく読む。 */
    beginRead: (): LedgerRead => {
      invalidateApiReads('/api/affiliate-settlements')
      current += 1
      const number = current
      latestRead = number
      return { number, isLatest: () => number === latestRead }
    },
    stamp: (memory: ScopedStatementMemory, affiliateIds: string[]) => {
      current += 1
      for (const id of affiliateIds) memory.sentAt.set(id, current)
    },
  }
}

/**
 * 読んだ台帳を控えへ写し、画面に出してよい台帳を返す。
 * - 受け入れ済みより前に始めた読み取りは捨て、控えの台帳を返す。
 * - その人へ送るより前に始めた読み取りは、その人の状態を変えない。
 * - もっと新しい読み取りが始まっている時（失敗した時も）は、控えに状態がある人を変えず、確認できない印も外さない。
 */
export function acceptLedger(memory: ScopedStatementMemory, ledger: AffiliateSettlementResume, read: LedgerRead): AffiliateSettlementResume {
  const accepted = read.number > memory.acceptedRead || !memory.ledger
  const source = accepted ? ledger : memory.ledger!
  const canChange = (id: string) => accepted
    && read.number > (memory.sentAt.get(id) ?? 0)
    && (read.isLatest() || !(memory.noticeStates[id] || memory.uncertainNoticeIds.has(id)))
  const affiliates = source.affiliates.map((item) => {
    if (canChange(item.affiliateId)) return item
    const notice = memory.noticeStates[item.affiliateId]
    return {
      ...item,
      statementIssued: memory.issuedIds.has(item.affiliateId),
      statementNotificationStatus: notice?.status,
      statementNotificationRetryable: notice?.retryable,
    }
  })
  memory.uncertainNoticeIds = new Set([...memory.uncertainNoticeIds].filter((id) =>
    !canChange(id) || affiliates.find((item) => item.affiliateId === id)?.statementNotificationStatus === undefined))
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
  memory.ledger = { ...source, affiliates }
  if (accepted) memory.acceptedRead = read.number
  return memory.ledger
}
