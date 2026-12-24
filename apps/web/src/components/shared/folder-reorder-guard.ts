import { useRef } from 'react'

/**
 * フォルダの並べ替えを1回ずつにする。React の状態は押した同じ瞬間には変わらないので、
 * 連打で入れ替えが2回飛ばないよう同期の印で止める。店を替えたら前の店の結果を捨てられるよう、
 * 仕事には「まだ同じ店か」を渡す。前の店の並べ替えの応答を待つ間も、新しい店では並べ替えられる。
 */
export function useFolderReorderGuard(accountId: string | null | undefined) {
  const scope = useRef<{ accountId: string | null | undefined }>({ accountId })
  if (scope.current.accountId !== accountId) scope.current = { accountId }
  const running = useRef<object | null>(null)
  return async (job: (stillCurrent: () => boolean) => Promise<void>): Promise<void> => {
    const mine = scope.current
    if (running.current === mine) return
    running.current = mine
    try {
      await job(() => scope.current === mine)
    } finally {
      if (running.current === mine) running.current = null
    }
  }
}
