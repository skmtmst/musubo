/** Affiliate offer (案件) as returned by the worker. */
export type AffiliateOffer = {
  id: string
  folderId?: string | null
  name: string
  description: string | null
  rewardAmount: number | null
  rewardMiles: number
  mileageProgramId: string
  lineAccountId: string | null
  tagId: string | null
  scenarioId: string | null
  isActive: boolean
  createdAt: string
}

/** 案件の決まりの版 (#823)。保存するたびに増え、前の版は変わらない。 */
export type OfferVersion = {
  id: string
  offerId: string
  versionNumber: number
  rewardAmount: number
  rewardMiles: number
  windowDays: number
  capTotal: number | null
  capMonthlyPerAffiliate: number | null
  receptionFrom: string | null
  receptionTo: string | null
  effectiveFrom: string | null
  createdAt: string
}

/** 今の決まりと上限の残り (#823)。空は「上限なし」。 */
export type OfferCapStatus = {
  version: OfferVersion | null
  capped: boolean
  capTotal: number | null
  totalUsed: number
  totalRemaining: number | null
  capMonthlyPerAffiliate: number | null
  monthlyUsed: number
  monthlyRemaining: number | null
}

/** 付け方の判断の理由。画面には人の言葉で出す。#823 */
export type AttributionSkipReason =
  | 'out_of_window'
  | 'self_referral'
  | 'inactive_link'
  | 'inactive_affiliate'
  | 'other_account'
  | 'reception_closed'
  | 'capped_total'
  | 'capped_monthly'

/** 成果の付け方の記録 (#823)。候補1件ずつの結果を持つ。 */
export type AttributionDecisionView = {
  conversionEventId: string
  affiliateId: string | null
  refCode: string | null
  offerId: string | null
  offerVersionId: string | null
  reason: string
  windowDays: number
  candidates: Array<{
    affiliateId: string
    affiliateName: string
    refCode: string
    touchedAt: string
    offerId: string | null
    offerName: string | null
    chosen: boolean
    skipReason: AttributionSkipReason | null
    windowDays: number
  }>
  createdAt: string
}

/** Approval queue row as returned by /api/conversions/approvals */
export type ConversionApprovalItem = {
  eventId: string
  createdAt: string
  friendId: string
  friendName: string | null
  affiliateId: string
  affiliateName: string | null
  /** 案件ID。名前は同じものを作れるので、集計はこちらで結ぶ */
  offerId: string | null
  offerName: string | null
  /** 案件の付与マイル。案件に結びつかない成果は null */
  offerRewardMiles: number | null
  conversionPointName: string | null
  value: number | null
  approvalStatus: 'pending' | 'approved' | 'rejected'
  duplicateFlag: boolean
  /** 承認済みで案件の付帯動作(タグ付与・シナリオ開始)が未完の行だけ true */
  offerActionsIncomplete: boolean
  /** 成果地点が属するLINEアカウント。アカウント絞りはこの値で数える。未割当は null */
  lineAccountId: string | null
  /** アカウント名。削除済み・未割当は null */
  lineAccountName: string | null
  /** 成果の起こりになった注文番号。注文由来でない成果は null */
  orderNumber: string | null
  /** その注文の最新状態。注文が見つからない・注文由来でない成果は null */
  orderStatus: 'current' | 'refunded' | 'cancelled' | null
  /** 同じ注文・同じ成果地点の帰属成果がほかにもあるとき true（二重計上の候補） */
  sameOrderDuplicate: boolean
  /** 承認時に固定された報酬額。承認前・計算不可は null（未確定） */
  rewardAmount: number | null
  /** 支払い確定の行の状態。settled/paid/reversed 等。無ければ null */
  rewardEntryStatus: 'pending' | 'approved' | 'held' | 'payable' | 'settled' | 'paid' | 'reversed' | null
}

/** 支払台帳を作る前に安全に表示できる、承認済み報酬の読み取り専用集計。 */
export type AffiliatePaymentSummary = {
  affiliateId: string
  affiliateName: string
  code: string
  holdDays: number | null
  payoutCycle: string | null
  approvedConversions: number
  approvedReward: number
  heldConversions: number
  heldReward: number
  holdStatusUnknown: number
  unsettledConversions: number
  unsettledReward: number
  settledConversions: number
  settledReward: number
}

export type AffiliateArchiveImpact = {
  affiliateId: string
  affiliateName: string
  lifecycle: 'active' | 'paused' | 'archived'
  activeLinks: number
  unsettledConversions: number
  unsettledReward: number
  pendingConversions: number
  checkedAt: string
}

export type AffiliateSettlementPreview = {
  retainedNameAccess?: boolean
  retainedName?: string | null
  affiliateId: string
  affiliateName: string
  code: string
  amount: number
  /** 振り込む物があるか。古いWorkerでは付かない。 */
  transferRequired?: boolean
  conversionCount: number
  periodFrom: string | null
  periodTo: string
  closeDate: string | null
  paymentDate: string | null
  bankDestination: string | null
  breakdown: Array<{
    offerName: string
    conversions: number
    unitReward: number | null
    subtotal: number
  }>
  /** 確定の対象の版。確定する時に添える。 */
  targetVersion: string
}

/** アカウント単位で締める前に確認する、追記台帳の対象。 */
export type AffiliateAccountSettlementPreview = {
  lineAccountId: string
  periodFrom: string
  periodTo: string
  currency: 'JPY'
  totalAmount: number
  conversionCount: number
  affiliates: Array<{
    affiliateId: string
    affiliateName: string
    code: string
    /** 今回払う額。取消の差し引き後。 */
    amount: number
    /** 差し引き前の報酬額。 */
    grossAmount: number
    /** 今回差し引く取消額。無いときは 0。 */
    deduction: number
    /** 前に差し引いた後で認め直され、今回返す額。古いWorkerでは付かない。 */
    returned?: number
    conversionCount: number
    /** 管理画面へ口座番号を返さず、登録の有無だけを扱う。 */
    bankProfileRegistered: boolean
    /** 振り込む物があるか。差し引きなどで0円になった人は false。古いWorkerでは付かない。 */
    transferRequired?: boolean
  }>
  /**
   * 報酬0円で締め対象から外れた成果(N-219)。除外自体は仕様どおりだが、
   * 件数と対象を運用者が締めの前に確認できるよう返す。
   * 古いWorkerでは付かないので、画面側は未設定でも動くこと。
   */
  excludedZeroAmount?: {
    count: number
    rows: Array<{
      conversionEventId: string
      affiliateId: string
      affiliateName: string
      code: string
      approvedAt: string
      rewardAmount: number
    }>
  }
  /**
   * 期間の始まりより前に承認され、まだ締められていない繰越分(R44)。
   * 古いWorkerでは付かないので、画面側は未設定でも動くこと。
   */
  carriedOver?: {
    count: number
    amount: number
  }
  /**
   * R288: 今回差し引く取消額の合計と、引ききれず次回へ繰り越す分。
   * 古いWorkerでは付かないので、画面側は未設定でも動くこと。
   */
  totalDeduction?: number
  /** 前に差し引いた後で認め直され、今回返す額の合計。古いWorkerでは付かない。 */
  totalReturned?: number
  carriedDeduction?: {
    count: number
    amount: number
  }
  /**
   * 取り消しか承認の反映が終わっていない成果。1件でもあれば見込みの額は当てにならず、締められない。
   * unfixableCount は画面から直せない件数。friendNames は直せる成果の先頭の何件かだけ。古いWorkerでは付かない。
   */
  unsyncedRewards?: {
    count: number
    unfixableCount: number
    friendNames: string[]
  }
  /** まだ送れていない承認の知らせの件数。もう一度送れる。締めは止めない。古いWorkerでは付かない。 */
  approvalNoticesLeft?: number
  /** 届いたか分からない承認の知らせの件数。送り直さず、確かめた後も残る。締めは止めない。古いWorkerでは付かない。 */
  approvalNoticesUnknown?: number
  previewVersion: string
}

/** 判断と報酬の記録が食い違い、締めを止めている成果。別の店の物は、その店のことが分かる名前を持たない。 */
export type AffiliateUnsyncedReward = {
  eventId: string
  affiliateName: string | null
  amount: number
  occurredAt: string
  kind: 'reversal' | 'approval'
  friendName: string | null
  place: 'here' | 'other' | 'none'
  fixable: boolean
}
/** 承認は済み、LINEの知らせだけが済んでいない成果。refused はもう一度送れる。unknown は送り直さない。 */
export type AffiliateApprovalNotice = Pick<AffiliateUnsyncedReward, 'eventId' | 'affiliateName' | 'occurredAt' | 'friendName' | 'place'> & {
  amount: number | null
  kind: 'refused' | 'unknown'
}
/** count は全ページの件数、page は今のページ。notices は、古いWorkerでは付かない。 */
export type AffiliateUnsyncedRewards = {
  count: number
  unfixableCount: number
  items: AffiliateUnsyncedReward[]
  page?: number
  notices?: { count: number; items: AffiliateApprovalNotice[]; page?: number }
}

/** R43: 締め済み台帳の再開情報（明細発行・CSV準備の続きに使う）。 */
export type AffiliateSettlementResume = {
  settlementId: string
  state: string
  version: number
  closedAt: string | null
  totalAmount: number
  conversionCount: number
  periodFrom: string
  periodTo: string
  affiliates: Array<{
    affiliateId: string
    affiliateName: string
    code: string
    amount: number
    conversionCount: number
    /** 明細のファイルまで保存できているか。 */
    payoutStatus?: 'received' | 'paid' | 'failed'
    statementIssued: boolean
    statementId?: string
    /** 明細か知らせを処理している途中か。 */
    statementPreparing?: boolean
    /** false の時は送信の記録が無く、知らせたかどうかを言えない。 */
    statementNotificationRecorded?: boolean
    statementNotificationStatus?: 'sent' | 'failed' | 'unknown' | 'skipped'
    statementNotificationRetryable?: boolean
    /** リンクのために知らせを送れない時だけ入る。 */
    statementLinkState?: AffiliateStatementLinkProblem
    bankProfileRegistered: boolean
    /** 振り込む物があるか。差し引きなどで0円になった人は false。古いWorkerでは付かない。 */
    transferRequired?: boolean
  }>
  batch: {
    id: string
    state: string
    lineCount: number
    payeeCount?: number
    version: number
    totalAmount: number
    excludedDeletedCount?: number
    csvPayeeCount?: number
    csvAmount?: number
    receivedDeletedCount?: number
    receivedDeletedAmount?: number
    failedDeletedAmount?: number
    excludedDeletedAmount?: number
  } | null
}

export type AffiliateAccountSettlementResult = {
  kind: 'created' | 'duplicate'
  settlementId: string
  totalAmount: number
  conversionCount: number
  version: number
  closedAt: string
}

export type AffiliatePayoutBatch = {
  id: string
  lineAccountId: string
  settlementId: string
  totalAmount: number
  currency: string
  lineCount: number
  /** 銀行用CSVに出る人の数。古いWorkerでは付かず、lineCount は行の数のことがある。 */
  payeeCount?: number
  /** 口座情報を消去済みのため振込用CSVの除外対象となる削除済みの紹介者の件数。 */
  excludedDeletedCount?: number
  /** 口座情報を消去済みのため振込用CSVの除外対象となる削除済みの紹介者の合計額。 */
  csvPayeeCount?:number
  csvAmount?:number
  receivedDeletedCount?: number
  receivedDeletedAmount?: number
  failedDeletedAmount?: number
  excludedDeletedAmount?: number
  state: string
  bankFormat: string | null
  fileChecksum: string | null
  version: number
  downloadExpiresAt: string | null
  createdAt: string
}

/** 知らせに載せる明細のリンクを、受取人が開けない理由。ending は期限までの残りが1日を切った物、store_unready はお店の LINE の設定が無い物。 */
export type AffiliateStatementLinkProblem = 'ending' | 'expired' | 'store_unready' | 'unopenable'

/** 1人の確定済みの支払い1件。明細と、LINEの知らせの今の状態を持つ。 */
export type AffiliateSettlementRecord = {
  settlementId: string
  state: string
  version: number
  kind: 'single' | 'period'
  periodFrom: string
  periodTo: string
  closedAt: string | null
  amount: number
  /** 振り込む物があるか。古いWorkerでは付かない。 */
  transferRequired?: boolean
  deduction?: number
  returned?: number
  conversionCount: number
  statement: { id: string; createdAt: string; expiresAt: string | null } | null
  /** 渡した確定の操作の鍵で作られた記録か。 */
  matchesKey: boolean
  /** 渡した鍵の記録だけ、確定した対象の版が入る。 */
  targetVersion?: string | null
  statementIssuable: boolean
  /** preparing は処理の途中、stalled は保存できないまま止まった物。どちらも、まだ知らせは送り直せない。 */
  statementState?: 'preparing' | 'stalled' | 'ready'
  notificationStatus?: 'sent' | 'failed' | 'unknown' | 'skipped'
  notificationRetryable?: boolean
  /** false の時は送信の記録が無く、知らせたかどうかを言えない。 */
  notificationRecorded?: boolean
  /** リンクのために知らせを送れない時だけ入る。 */
  statementLinkState?: AffiliateStatementLinkProblem
  /** 保存済みの明細のリンクの期限が切れている。 */
  statementExpired?: boolean
  /** 期限が切れていて、延ばしても知らせられない理由。 */
  statementExtendBlocked?: 'not_linked' | 'store_unready'
  /** 今の期限まで延ばした日時。延ばしていなければ付かない。 */
  statementExtendedAt?: string
}

/** 知らせの送信の結果。明細の発行と、知らせだけの送り直しで同じ形。 */
export type AffiliateStatementNoticeResult = {
  notificationAttempted?: boolean
  notificationStatus?: 'sent' | 'failed' | 'unknown' | 'skipped'
  notificationRetryable?: boolean
  notificationRecorded?: boolean
  statementLinkState?: AffiliateStatementLinkProblem
}

export type AffiliateStatement = {
  id: string
  lineAccountId: string
  affiliateId: string
  settlementId: string
  totalAmount: number
  status: string
  version: number
  expiresAt: string | null
  createdAt: string
}

export type UnpaidSettlementPage = {
  items: Array<{
    settlementId: string
    version: number
    periodFrom: string
    periodTo: string
    totalAmount: number
    payeeCount: number
    excludedDeletedCount?: number
    excludedDeletedAmount?: number
  }>
  hasMore: boolean
}
