import { ApiError, describeSaveFailure, extractApiErrorMessage } from '@/lib/api/transport/errors'

export interface ApiErrorShape {
  status: number
  message: string
  code?: string
  data?: unknown
  retryAfterSeconds?: number
}

/** 実体の ApiError と、単体試験モックの同名 ApiError クラスの両方を判定する。 */
export function isApiErrorInstance(err: unknown): err is ApiError | ApiErrorShape {
  return err instanceof ApiError || (
    err instanceof Error
    && (err.name === 'ApiError' || err.constructor?.name === 'ApiError')
    && typeof (err as { status?: unknown }).status === 'number'
  )
}

/**
 * APIの失敗を原因どおりに言い分ける（R32・m23mで429を分離）。
 *
 * どの失敗も「通信を確かめて」に畳むと、権限不足の人が通信環境を
 * 調べたり同じ操作を繰り返したりする。ここでは5つに分ける。
 * - forbidden … 権限がない（403）。店舗と統括それぞれの頼む先を案内する
 * - invalid … 入力の直しが要る（400/422）。欄の下の直し方と組み合わせる
 * - missing … 見つからない（404）。開き直しを案内する
 * - rateLimited … 混み合っている（429）。待ち秒数を添えて待つ案内にする
 * - retryable … 通信・サーバーの失敗（ネットワーク・5xx・その他）。もう一度を案内する
 *
 * 401・409・428 は `describeSaveFailure` の言い方をそのまま使う
 * （二重の正本を作らない）。
 */
/**
 * 403の「誰に頼めばよいか」。owner は管理者でも通らない口（要件 v6-33 §15）に使う。
 * ops は運営（musubo の運営）だけが触れる口（マニュアルの対応表など）に使う。
 */
export type PermissionScope = 'store' | 'hq' | 'owner' | 'ops'

/** 保存先の409を判定する。特定の競合コードだけ扱う画面はcodeも渡す。 */
export function isSaveConflict(error: unknown, code?: string): error is ApiError {
  return isApiErrorInstance(error) && error.status === 409 && (code === undefined || error.code === code)
}
const PERMISSION_REQUEST = { store: 'オーナーか管理者に頼んでください。', hq: '統括の管理者に頼んでください。', owner: 'オーナーに頼んでください。', ops: '運営に頼んでください。' } as const
/** 403を記録ではなく状態の名前で持つ画面も、同じ入口から文を出す。 */
export const permissionDeniedMessage = (scope: PermissionScope = 'store') => describeApiFailure({ status: 403 }, '表示', { scope })

export function withPermissionFailure(err: unknown, fallback: string, scope: PermissionScope = 'store'): string {
  return classifyApiFailure(err) === 'forbidden' ? describeApiFailure(err, '保存', { scope }) : fallback
}

export type ApiFailureKind = 'forbidden' | 'invalid' | 'missing' | 'rateLimited' | 'retryable'

export function classifyApiFailure(err: unknown): ApiFailureKind {
  if (err == null) return 'retryable'
  if (err && typeof err === 'object' && 'status' in err && err.status === 403) return 'forbidden'
  if (isApiErrorInstance(err)) {
    if (err.status === 403) return 'forbidden'
    if (err.status === 400 || err.status === 422) return 'invalid'
    if (err.status === 404) return 'missing'
    if (err.status === 429) return 'rateLimited'
    return 'retryable'
  }
  return 'retryable'
}

/**
 * 429の待ち秒数。`Retry-After` 応答ヘッダ由来（`ApiError.retryAfterSeconds`）
 * を先に見て、無ければ運び屋（`data.retryAfterSeconds`）を見る。どちらも
 * 無い応答では `undefined`——画面は秒数なしの待ち案内にするだけ。
 */
export function retryAfterSecondsOf(err: unknown): number | undefined {
  if (!isApiErrorInstance(err) || err.status !== 429) return undefined
  if (typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0) {
    return Math.ceil(err.retryAfterSeconds)
  }
  const data = err.data as { retryAfterSeconds?: unknown } | null | undefined
  if (data && typeof data.retryAfterSeconds === 'number' && data.retryAfterSeconds > 0) {
    return Math.ceil(data.retryAfterSeconds)
  }
  return undefined
}

/** 429の待ち案内。秒数があれば「○秒ほど待って」と添える。 */
export function describeRateLimited(seconds: number | undefined): string {
  return seconds !== undefined
    ? `混み合っています。${seconds}秒ほど待ってから、もう一度お試しください。`
    : '混み合っています。少し待ってから、もう一度お試しください。'
}

/** 日本語の本文だけを運用者に見せる。英語の検証文は欄の直し方へ回す。 */
export function japaneseDetailOf(err: unknown): string {
  if (isApiErrorInstance(err) && err.status !== 403) {
    const detail = extractApiErrorMessage(JSON.stringify({ error: err.message }), err.status)
    if (/[ぁ-んァ-ヶ一-龠]/u.test(detail)) return detail
  }
  return ''
}

export function describeApiFailure(
  err: unknown,
  action: string,
  options?: { scope?: PermissionScope; /** @deprecated 頼む先はscopeで決まる */ forbidden?: string },
): string {
  const kind = classifyApiFailure(err)
  if (kind === 'forbidden') {
    return `この操作の権限がありません。${PERMISSION_REQUEST[options?.scope ?? 'store']}`
  }
  if (kind === 'invalid') {
    const detail = japaneseDetailOf(err)
    return detail ? `入力を直してください。${detail}` : '入力を直してください。'
  }
  if (kind === 'missing') {
    return '対象が見つかりませんでした。一覧から開き直してください。'
  }
  if (kind === 'rateLimited') {
    return describeRateLimited(retryAfterSecondsOf(err))
  }
  if (isApiErrorInstance(err) && [401, 409, 410, 428].includes(err.status)) {
    return describeSaveFailure(err instanceof ApiError ? err : new ApiError(err.status, err.message, err.code, err.data))
  }
  // 画面内の検証や、旧APIのsuccess:falseをErrorへ包んだ理由も共通の
  // 本文検査に通す。日本語を含むだけでSQL・HTML・秘密値を表示しない。
  if (!isApiErrorInstance(err) && err instanceof Error && !(err instanceof TypeError) && !(err instanceof SyntaxError)) {
    const detail = extractApiErrorMessage(JSON.stringify({ error: err.message }), 400)
    if (/[ぁ-んァ-ヶ一-龠]/u.test(detail)) return detail
  }
  return `${action}に失敗しました。時間をおいて、もう一度お試しください。`
}

/**
 * 読み込み失敗の1枚（m23m）。
 *
 * 画面は捕まえた失敗をそのまま渡すだけで、403 と 429 を言い分けた
 * 見出し・案内・再試行の有無が返る。
 * - 403 … 押しても直らないので再試行は出さない（`retryable: false`）。
 *   見る権限の案内にする。
 * - 429 … 待ち秒数（`Retry-After` があれば使う）を添え、再試行は残す。
 * - それ以外 … 今までどおりの1枚。再試行は残す。
 */
export function loadFailureCopy(
  err: unknown,
  target: string,
  scope: PermissionScope = 'store',
): { title: string; description: string; retryable: boolean } {
  const kind = classifyApiFailure(err)
  if (kind === 'forbidden') {
    return {
      title: `${target}を見る権限がありません`,
      description: describeApiFailure(err, '表示', { scope }),
      retryable: false,
    }
  }
  if (kind === 'rateLimited') {
    return {
      title: '混み合っています',
      description: retryAfterSecondsOf(err) !== undefined
        ? `${retryAfterSecondsOf(err)}秒ほど待ってから、もう一度読み込んでください。`
        : '少し待ってから、もう一度読み込んでください。',
      retryable: true,
    }
  }
  return {
    title: '表示できませんでした',
    description: '再読み込みしても直らない場合はエラー報告へ。',
    retryable: true,
  }
}

/**
 * 403・429だけ特別な1枚にするか。画面が独自の失敗文を持っているとき、
 * この2つだけ共通文へ切り替える目安にする（それ以外は画面の文のまま）。
 */
export function isForbiddenOrRateLimited(err: unknown): boolean {
  const kind = classifyApiFailure(err)
  return kind === 'forbidden' || kind === 'rateLimited'
}

/**
 * 403だけか。429は待ち直せば直るので、再試行の口を残す側で使う（R539）。
 * 403は押しても直らないので、再試行の口を出さない。
 */
export function isForbidden(err: unknown): boolean {
  return classifyApiFailure(err) === 'forbidden'
}

/**
 * 帯（Notice）や赤字1行に出す読み込み失敗の1行（m23m）。
 * 生の `API error: NNN` を出さず、見出しと案内をつなげた1行にする。
 */
export function loadFailureNotice(err: unknown, target: string, scope: PermissionScope = 'store'): string {
  const view = loadFailureCopy(err, target, scope)
  return `${view.title}。${view.description}`
}
