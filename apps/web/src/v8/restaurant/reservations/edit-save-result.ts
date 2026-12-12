import { ApiError } from '@/lib/api'
import { isSaveConflict } from '@/components/shared/api-error-message'

/** 入力を残して、その編集窓で直せる失敗だけを返す。 */
export type ReservationEditSaveResult = { saved: boolean; inputError?: unknown }

export function isReservationInputError(error: unknown): error is ApiError {
  return error instanceof ApiError && (error.status === 400 || error.status === 422
    || isSaveConflict(error, 'availability_conflict') || isSaveConflict(error, 'table_conflict'))
}
