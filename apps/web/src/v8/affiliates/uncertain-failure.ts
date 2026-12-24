import { isApiErrorInstance } from '@/components/shared/api-error-message'
import { NETWORK_FAILURE_MESSAGE } from '@/lib/api/transport/errors'

/** 断られた理由の後ろに文を続けられるよう、句点で終える。 */
export function asSentence(text: string): string {
  return `${text.replace(/。+$/, '')}。`
}

/** 送った操作の成否が分からない失敗か。返事が無い・時間切れ・5xx は、届いているかもしれない。 */
export function isUncertainFailure(err: unknown): boolean {
  if (isApiErrorInstance(err)) return err.status >= 500 || err.status === 408 || err.status <= 0
  if (err instanceof TypeError || err instanceof SyntaxError) return true
  if (
    err
    && typeof err === 'object'
    && 'name' in err
    && (err.name === 'AbortError' || err.name === 'TimeoutError')
  ) {
    return true
  }
  if (err instanceof Error) {
    if (err.message === NETWORK_FAILURE_MESSAGE) return true
    if (/failed to fetch|network\s*error|load failed|timeout|timed out|socket hang up|econnreset|通信できませんでした|時間内に応答がありませんでした/i.test(err.message)) {
      return true
    }
    /* 運用者向けの理由が付いた失敗だけを、できなかったと言い切る。 */
    return !/[ぁ-んァ-ヶ一-龠]/u.test(err.message)
  }
  return true
}
