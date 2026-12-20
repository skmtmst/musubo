import { ApiError } from '@/lib/api'

/** 任意の広告取得だけに使う。権限不足や通信障害を未設定にはしない。 */
export function isAdFeatureUnavailable(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.code === 'FEATURE_DISABLED'
}

export const AD_UNAVAILABLE_TITLE = '未設定・広告連携は利用対象外です'
export const AD_UNAVAILABLE_DESCRIPTION = 'このアカウントでは広告連携を利用できません。利用するには、管理者に広告連携の利用設定と閲覧権限を確認してください。友だち追加URLはこのまま使えます。'
export const AD_OPTIONAL_READ = { suppressFeatureDisabledEvent: true } as const

/** 並行取得は全件を確認し、利用対象外より実際の障害を優先する。 */
export function adReadStatus(results: readonly PromiseSettledResult<{ success: boolean }>[]): 'ready' | 'unavailable' | 'error' {
  let unavailable = false
  for (const result of results) {
    if (result.status === 'rejected') {
      if (!isAdFeatureUnavailable(result.reason)) return 'error'
      unavailable = true
    } else if (!result.value.success) return 'error'
  }
  return unavailable ? 'unavailable' : 'ready'
}
