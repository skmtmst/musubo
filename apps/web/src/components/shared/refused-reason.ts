import { ApiError } from '@/lib/api'
import { japaneseDetailOf } from './api-error-message'

/** 中身の不足や消えた参照先でサーバーが断った時の、日本語の理由。通信断・権限・競合・サーバーの故障は null。 */
export function refusedReasonOf(caught: unknown): string | null {
  if (!(caught instanceof ApiError) || ![400, 404, 422].includes(caught.status)) return null
  return japaneseDetailOf(caught) || null
}
