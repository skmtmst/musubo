'use client'

import { useCallback, useState } from 'react'

/**
 * 一覧と実行結果で共通利用するカーソル式ページ送りのスタックフック。
 *
 * 戻る・進む・巻き戻しだけを受け持ち、取得は呼び出し側のままにする。
 *
 * `initialStack` を渡すとそのスタックから開始し、詳細から一覧へ戻るときに
 * URL に残したカーソル列で同じページを再現できる。
 * `[null, c1, c2]` なら3ページ目に居る状態になり、「前へ」も正しくたどれる。
 */
export function useCursorStack(initialStack?: Array<string | null>) {
  const [stack, setStack] = useState<Array<string | null>>(() =>
    initialStack && initialStack.length > 0 ? initialStack : [null],
  )
  const reset = useCallback(() => setStack([null]), [])
  const goPrev = useCallback(
    () => setStack((current) => (current.length > 1 ? current.slice(0, -1) : current)),
    [],
  )
  const goNext = useCallback((nextCursor: string | null | undefined) => {
    if (nextCursor) setStack((current) => [...current, nextCursor])
  }, [])
  return {
    stack,
    cursor: stack[stack.length - 1],
    page: stack.length,
    canPrev: stack.length > 1,
    reset,
    goPrev,
    goNext,
  }
}
