/*
  はじめの設定の進み具合のための取得で、「読めなかった」に数える失敗。
  - 数える：つながらない・サーバーの失敗（5xx）・混雑（429）・時間切れ（408）・ログインが切れた（401）、
    処理できなかった応答（success: false）。読み直せば変わり得るので、保存の後は「読み込めません」にする。
  - 数えない：権限で断られた（403）・対象が無い（404）・入力の誤り（400・422）。
    読み直しても変わらないので、今までどおり未確認として数え、読み直しを促さない。
*/

/** 例外のうち、読み直せば変わり得る通信の失敗か。 */
export function isRetryableReadError(error: unknown): boolean {
  const status = error && typeof error === 'object' && typeof (error as { status?: unknown }).status === 'number'
    ? (error as { status: number }).status : null
  /* 応答の番号が無い失敗（つながらない・途中で切れた）は読み直せば変わり得る。 */
  if (status === null) return true
  return status >= 500 || status === 429 || status === 408 || status === 401
}

/** 応答が「処理できなかった」（success: false）か。 */
export function isFailedResponse(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && (value as { success?: unknown }).success === false)
}
