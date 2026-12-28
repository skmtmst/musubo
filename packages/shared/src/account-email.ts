/**
 * 店舗のメール受信箱（転送用アドレス方式）の口の形。
 * 口は `/api/account-email/:accountId/*`。どの口も LINE アカウントを URL に必ず含め、
 * 既存の共通メール（`/api/support/*`）には戻らない。
 */

/** 接続の状態。未接続・設定中・受信確認待ち・接続済み・接続切れの5つ。 */
export type AccountEmailStatus = 'disconnected' | 'setup' | 'pending' | 'connected' | 'revoked'

/**
 * 接続の情報。転送用アドレス・お店のメールアドレス・転送の確認文は、
 * オーナーと管理者にだけ値が入る。ほかの人には null で届く（無いのではなく見せない）。
 */
export type AccountEmailConnection = {
  status: AccountEmailStatus
  /** 接続世代の非秘密ID。閲覧権限のある全員に入る。解除のときに If-Match で送り、別の接続を消さない。 */
  connectionId: string | null
  address: string | null
  mailbox: string | null
  /** login＝お店のメールにログインして読み書きする。forward＝転送で受け取るだけ。 */
  method?: AccountEmailMethod | null
  /** ログインでつないだ時に選んだ種類。つなぎ直す時に同じ物を選んでおく。 */
  provider?: AccountEmailProvider | null
  /** 受信箱から返信できるか。転送だけの店では false。 */
  canReply: boolean
  /** 返信の差出人に出す名前。返信できない時は null。 */
  replyFromName?: string | null
  /** Gmail・Yahoo!メールなどが転送先へ送る確認コード、または確認用 URL の文字列。文字としてだけ出す。 */
  forwardingConfirmation: string | null
  /**
   * 詰まりの判定。確認メールを送って5分たっても届かない・確認の期限が切れた（転送が止まった疑い）・
   * 自動のメール（自動返信など）を受け取った。問題がないときは null。
   */
  issue: AccountEmailIssue | null
  /** 最後に受信を確かめた日時。まだ無いときは null。 */
  checkedAt: string | null
}

export type AccountEmailProvider = 'gmail' | 'domain' | 'yahoo' | 'outlook'
export type AccountEmailMethod = 'login' | 'forward'

/** login_failed は、パスワードの変更などでお店のメールに入れなくなった時。unreachable は、しばらく読みに行けていない時。 */
export type AccountEmailIssue = 'login_failed' | 'unreachable' | 'confirmation_delayed' | 'verification_expired' | 'automated_mail'

/** 会話の対応状況。既存のメール・LINE と同じ4つ。 */
export type AccountEmailThreadStatus = 'unread' | 'in_progress' | 'on_hold' | 'resolved'

/** 一覧の1件。既存のメール一覧と同じ形。 */
export type AccountEmailInboxItem = {
  id: string
  channel: 'email'
  accountId: string
  connectionId: string
  canReply: boolean
  threadId: string
  customerName: string
  customerIdentifier?: string
  subject: string
  preview: string
  status: AccountEmailThreadStatus
  revision: number
  assignedStaffId?: string | null
  assignedStaffName?: string | null
  lastMessageAt?: string | null
  lastIncomingAt: string
  isUnread: boolean
}

export type AccountEmailInboxList = {
  items: AccountEmailInboxItem[]
  offset?: number
  nextOffset?: number | null
  limit?: number
  /** sort=latest は時刻の降順。省略時は未読を先に表示する。 */
  sort?: { field: string; direction: 'asc' | 'desc' }[]
  summary?: { total?: number; email?: number; emailUnread?: number }
}

/** 受け取ったメールの添付。中身は認証付きの口から取る。 */
export type AccountEmailAttachment = {
  id: string
  filename: string
  contentType: string
  size: number
  /** 押した時にできること。view はその場で見る、save は保存、shop_mail はお店のメールで見る（転送で受け取る店）。 */
  access: 'view' | 'save' | 'shop_mail'
  /** 中身が musubo に残っているか。false は、押した時にお店のメールから取り寄せる。 */
  kept: boolean
}

export type AccountEmailMessage = {
  id: string
  direction: 'incoming' | 'outgoing'
  /** 返信の結果。unknown は、届いたかを確かめられなかった物。 */
  send_status?: 'sent' | 'unknown' | null
  sender_email?: string | null
  sender_name?: string | null
  subject?: string | null
  body_text: string
  created_at: string
  sent_by_staff_name: string | null
  attachments?: AccountEmailAttachment[]
}

/** 返信の宛先と差出人。differsFromSender は、メールが差出人と別の返信先を指している時。 */
export type AccountEmailReplyTarget = { recipientEmail: string; senderEmail: string; fromName: string; differsFromSender: boolean }

/** 会話の詳細。既存のメールの会話と同じ形で、続きの位置も同じ。 */
export type AccountEmailThreadDetail = {
  thread: {
    id: string
    subject: string
    customer_name: string | null
    customer_email: string
    /** 対応状況。店舗の会話でも既存の4つ（未対応・対応中・保留・対応済み）を使う。 */
    status: AccountEmailThreadStatus
    assigned_staff_id: string | null
    notes: string | null
    /** 版。1から始まり、状態の変更と新着で増える。状態を変えるときに送り返す。 */
    revision: number
  }
  accountId: string
  connectionId: string
  channel: 'email'
  canReply: boolean
  /** 返信できる時だけ入る。 */
  reply?: AccountEmailReplyTarget | null
  /** 返信できない理由。 */
  replyBlocked?: 'forward' | 'login_failed' | 'no_reply' | null
  messages: AccountEmailMessage[]
  hasMoreOlder?: boolean
  oldestCursor?: string | null
  newestCursor?: string | null
}

/** 店舗のメールだけを返す。共有メールを混ぜず、失敗時も代替取得しない。 */
export const ACCOUNT_EMAIL_API = '/api/account-email/:accountId';
/** パスワードは送るだけで、どの応答にも返さない。サーバー名は自動で分からない時だけ入れる。 */
export type AccountEmailLoginInput = { provider: AccountEmailProvider; address: string; password: string; imapHost?: string; smtpHost?: string };
export type AccountEmailCreateInput = { mailbox: string };
/** requestId は、押し直しても1通だけ送るための印。 */
export type AccountEmailReplyInput = { text: string; requestId: string };
export type AccountEmailStatusInput = { status: AccountEmailThreadStatus; expectedRevision: number };
