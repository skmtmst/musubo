import { ApiError, describeSaveFailure } from '../transport/errors'

/** 未送信が確定した共通情報の不備だけ、登録・設定を直せる案内にする。 */
export function commonVarTestFailureMessage(error: unknown): string | null {
  return error instanceof ApiError && error.status === 422 && error.code === 'COMMON_VAR_UNRESOLVED'
    ? describeSaveFailure(error) : null
}
