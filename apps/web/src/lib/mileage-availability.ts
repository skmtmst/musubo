import { ApiError } from '@/lib/api'

/**
 * 店でマイルを使っていない（機能オフ）と、サーバーが返した応答だけを見分ける。
 * 顧客の画面で補助として読むマイルに使い、取得の失敗と分けて再試行を出さないための判定。
 * 権限不足の403・ほかの機能のオフ・サーバーの失敗・通信断は含めない（失敗として読み直せるようにする）。
 */
export function isMileageFeatureOff(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.code === 'FEATURE_DISABLED' && error.featureId === 'mileage'
}
