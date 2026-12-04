type SupportEmailInboxQuery = {
  status: string
  query?: string
  limit?: number
  /** 2ページ目以降の開始位置。「さらに読み込む」で遡るときに渡す。 */
  offset?: number
  assignee?: string
  unreadOnly?: boolean
  quickFilter?: 'reply' | 'overdue'
  /** 選んでいる店。付けると、その店にひもづくメールだけが返り、どの店にもひもづかない共有メールは返らない。店にひもづくメールがまだ無い間は0件になる。 */
  accountId?: string | null
}

/**
 * 受信箱のメール一覧の問い合わせ。店を選んでいるときは account_id を付け、
 * その店にひもづくメールだけを読む。店を選ばない統括では付けず、共有メールも含めて読む。
 */
export function buildSupportEmailInboxQuery({
  status,
  query,
  limit = 200,
  offset = 0,
  assignee,
  unreadOnly,
  quickFilter,
  accountId,
}: SupportEmailInboxQuery): string {
  return new URLSearchParams({
    channel: 'email',
    status,
    limit: String(limit),
    ...(offset > 0 ? { offset: String(offset) } : {}),
    ...(query ? { q: query } : {}),
    ...(assignee && assignee !== 'all' ? { assignee } : {}),
    ...(unreadOnly ? { unreadOnly: '1' } : {}),
    ...(quickFilter ? { quickFilter } : {}),
    ...(accountId ? { account_id: accountId } : {}),
  }).toString()
}
