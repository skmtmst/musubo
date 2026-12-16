import { ApiError, type PhotoSafetyEvent, type PhotoSafetyHistory, type PhotoSafetyScanStatus, type PhotoSafetyStatus } from '@/lib/api'
import { isSaveConflict } from '@/components/shared/api-error-message'

/** 確認中の担当が止まったと見なすまでの時間。API の隔離の条件（11分）と同じ。 */
export const SAFETY_INTERRUPT_AFTER_MS = 11 * 60 * 1000

export const SAFETY_STATUS_LABEL: Record<PhotoSafetyStatus, string> = {
  missing: 'まだ再確認していない',
  pending: '再確認が必要',
  ready: '判断待ち',
  reupload: '出し直しが必要',
  approved: '掲載してよいと判断済み',
  rejected: '掲載しないと判断済み',
}

export const SAFETY_STATUS_TONE: Record<PhotoSafetyStatus, 'warning' | 'info' | 'danger' | 'success' | 'neutral'> = {
  missing: 'warning',
  pending: 'warning',
  ready: 'info',
  reupload: 'danger',
  approved: 'success',
  rejected: 'neutral',
}

/** 確認中・隔離は状態の名前より先に伝える。隔離と却下は検査記録の状態で見分ける。 */
export function safetyStatusLabel(status: PhotoSafetyStatus, options: { checking?: boolean; scanStatus?: PhotoSafetyScanStatus } = {}): string {
  if (options.checking) return '確認中'
  if (status === 'rejected' && options.scanStatus === 'quarantined') return '隔離した'
  return SAFETY_STATUS_LABEL[status] ?? '状態が分からない'
}

/** 判断がまだ要る状態か。判断済み（掲載してよい・掲載しない・隔離）は数えない。 */
export function safetyNeedsAction(status: PhotoSafetyStatus): boolean {
  return status === 'missing' || status === 'pending' || status === 'ready' || status === 'reupload'
}

/** 状態ごとに、今どうなっていて次に何をするかを1文で出す。 */
export function safetyStatusExplanation(status: PhotoSafetyStatus, scanStatus?: PhotoSafetyScanStatus): string {
  if (status === 'rejected' && scanStatus === 'quarantined') return '安全のため隔離しました。この写真はどこにも出ません。'
  switch (status) {
    case 'missing': return 'まだ再確認していない古い写真です。再確認するまで、どこにも出ません。'
    case 'pending': return 'まだ確かめ終わっていません。再確認するまで、どこにも出ません。'
    case 'ready': return '再確認で問題は見つかりませんでした。掲載してよいかを、人が判断してください。'
    case 'reupload': return '元の画像が変わっていないと確かめられないため、掲載できません。飼い主さんに写真を出し直してもらってください。'
    case 'approved': return '掲載してよいと判断済みです。'
    case 'rejected': return '掲載しないと判断済みです。この写真はどこにも出ません。'
  }
}

export type SafetyAction = 'recheck' | 'approve' | 'reject' | 'interrupt'

export type SafetyActionState = { available: boolean; reason?: string }

/** 確認中のまま11分を過ぎたか。時刻が読めないときは過ぎたことにしない。 */
export function safetyCheckStalled(history: Pick<PhotoSafetyHistory, 'checking' | 'checkingAt'>, now: number): boolean {
  if (!history.checking || !history.checkingAt) return false
  const started = Date.parse(history.checkingAt)
  return Number.isFinite(started) && now - started >= SAFETY_INTERRUPT_AFTER_MS
}

export type SafetyPreviewStatus = 'unavailable' | 'loading' | 'loaded' | 'conflict' | 'error'

/**
 * 状態から押せる操作を決める。権限は別に判定する（ここは状態だけ）。
 * 分からない状態は、どの操作も押せないほうへ倒す。
 */
/** 審査用の画像が無いときの理由。写真を見ないまま掲載を認めない。 */
export const SAFETY_PREVIEW_REQUIRED_REASON = '写真を確かめられるようになるまで、掲載の判断はできません'
/** 審査用の画像を読み込んでいる間の理由。表示が終わるまで掲載を認めない。 */
export const SAFETY_PREVIEW_LOADING_REASON = '確認用の写真を読み込んでいます。表示が終わってから判断できます'
/** 審査用の画像を読み込めなかったときの理由。読み直しが終わるまで掲載を認めない。 */
export const SAFETY_PREVIEW_ERROR_REASON = '確認用の写真を読み込めなかったため、掲載の判断はできません。読み直してください'
/** 審査用の画像の版が合わなかったときの理由。最新の版を読み直すまで掲載を認めない。 */
export const SAFETY_PREVIEW_CONFLICT_REASON = '画像の版が変わったため、読み直して写真を確かめてから判断できます'

export function safetyActionState(
  history: PhotoSafetyHistory,
  action: SafetyAction,
  now: number,
  options: { previewStatus?: SafetyPreviewStatus } = {},
): SafetyActionState {
  if (action === 'interrupt') {
    return safetyCheckStalled(history, now) ? { available: true } : { available: false, reason: '11分以上止まった確認だけ隔離できます' }
  }
  if (history.checking) return { available: false, reason: 'ほかの人が確認しています。終わってから読み直してください' }
  const status = history.status
  if (action === 'recheck') {
    if (status === 'missing' || status === 'pending' || status === 'ready' || status === 'reupload') return { available: true }
    return { available: false, reason: '判断済みの写真は再確認できません' }
  }
  if (status === 'ready') {
    if (action === 'approve') {
      const previewStatus = options.previewStatus ?? 'unavailable'
      if (previewStatus === 'loaded') return { available: true }
      if (previewStatus === 'loading') return { available: false, reason: SAFETY_PREVIEW_LOADING_REASON }
      if (previewStatus === 'conflict') return { available: false, reason: SAFETY_PREVIEW_CONFLICT_REASON }
      if (previewStatus === 'error') return { available: false, reason: SAFETY_PREVIEW_ERROR_REASON }
      return { available: false, reason: SAFETY_PREVIEW_REQUIRED_REASON }
    }
    return { available: true }
  }
  if (status === 'reupload') return { available: false, reason: '元の画像を確かめられないため、掲載の判断はできません。出し直しが必要です' }
  if (status === 'missing' || status === 'pending') return { available: false, reason: '先に再確認してください' }
  return { available: false, reason: '判断済みです' }
}

export type SafetyFailure =
  | { kind: 'conflict' }
  | { kind: 'reupload' }
  | { kind: 'checkFailed' }
  | { kind: 'forbidden' }
  | { kind: 'invalid'; message: string }
  | { kind: 'unknown' }

/**
 * 失敗の分け方。成功か失敗か分からないもの（通信の切断・5xx など）は unknown にして、
 * 成功にも失敗にもせず読み直しを促す。
 */
export function classifySafetyFailure(error: unknown): SafetyFailure {
  if (!(error instanceof ApiError)) return { kind: 'unknown' }
  if (error.status === 403) return { kind: 'forbidden' }
  if (error.status === 400) return { kind: 'invalid', message: error.message || '入力を確かめてください' }
  if (isSaveConflict(error)) {
    if (error.code === 'PHOTO_REUPLOAD_REQUIRED') return { kind: 'reupload' }
    if (error.code === 'PHOTO_RECHECK_FAILED') return { kind: 'checkFailed' }
    return { kind: 'conflict' }
  }
  return { kind: 'unknown' }
}

export function safetyFailureMessage(failure: SafetyFailure): string {
  switch (failure.kind) {
    case 'conflict': return 'ほかの人が操作しました。読み直してから、もう一度判断してください。'
    case 'reupload': return '元の画像が変わっていないと確かめられませんでした。この写真は掲載できません。出し直しが必要です。'
    case 'checkFailed': return '再確認を終えられませんでした。写真は止まったままです。少し待ってから、もう一度再確認してください。'
    case 'forbidden': return 'この操作をする権限がありません。オーナーか、掲載を管理する管理者に頼んでください。'
    case 'invalid': return failure.message
    case 'unknown': return '結果を確かめられませんでした。成功したかどうかは、読み直して確かめてください。'
  }
}

const ACTION_LABEL: Record<string, string> = {
  start: '確認を始めた',
  recheck: '再確認',
  decision: '判断',
  interrupt: '止まった確認を隔離',
  preview: '写真を確認',
}

const OUTCOME_LABEL: Record<string, string> = {
  pending: '再確認が必要',
  ready: '問題なし（判断待ち）',
  reupload: '出し直しが必要',
  approved: '掲載してよい',
  rejected: '掲載しない',
  external_flagged: '外部の検査で止めた',
  check_interrupted: '隔離した',
  loaded: '表示した',
}

export function safetyEventLabel(event: PhotoSafetyEvent): string {
  const action = ACTION_LABEL[event.action] ?? '操作'
  const outcome = event.outcome ? OUTCOME_LABEL[event.outcome] ?? event.outcome : ''
  return outcome ? `${action}：${outcome}` : action
}

/** 画像の版は、指紋（SHA-256）の頭12文字で見分ける。全文は title で見せる。 */
export function shortFingerprint(value: string | null | undefined): string | null {
  return value ? value.slice(0, 12) : null
}

/** 最後に確かめた原本の指紋。無ければ null。 */
export function latestFingerprint(events: PhotoSafetyEvent[]): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index].original_sha256) return events[index].original_sha256
  }
  return null
}
