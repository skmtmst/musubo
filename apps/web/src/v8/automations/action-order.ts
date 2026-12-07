import type { CommonActionStep } from '@/lib/api'
/* 写し：app/common-actions/action-order.ts（src/v8 は古い画面ファイルを import できない）。 */

/*
 * 通常処理と分岐は1本の順序付きリストとして保存する。
 * 編集画面では通常処理と分岐を分けて並べるため、分岐の添字位置を保ったまま
 * 空いた枠へ編集後の通常処理を詰める（通常処理の編集で分岐が末尾へずれないようにする）。
 *
 * - 値だけの変更：順序は完全に保持される
 * - 削除：詰めて分岐の相対位置を保つ
 * - 追加・並べ替え：編集側の順序を枠に流し込む。分岐は動かさない
 *   （分岐をまたぐ移動はこの画面ではできない。順序変更は明示操作に限る）
 */
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function mergeOrderedActions(
  current: CommonActionStep[],
  nextPlain: CommonActionStep[],
): CommonActionStep[] {
  const safeCurrent = Array.isArray(current)
    ? current.filter((step): step is CommonActionStep => Boolean(step) && typeof step === 'object')
    : []
  const safeNext = Array.isArray(nextPlain)
    ? nextPlain.filter((step): step is CommonActionStep => Boolean(step) && typeof step === 'object')
    : []
  const branchAt = new Set<number>()
  safeCurrent.forEach((step, index) => {
    if (step.type === 'branch') branchAt.add(index)
  })
  const queue = [...safeNext]
  const merged: CommonActionStep[] = []
  for (let index = 0; index < safeCurrent.length; index++) {
    if (branchAt.has(index)) {
      merged.push(safeCurrent[index])
      continue
    }
    const next = queue.shift()
    if (next) merged.push(next)
  }
  // 編集側で足された分は末尾へ。
  merged.push(...queue)
  return merged
}

/* 全体の実行順での番号表。分岐の見出しと通常処理の番号を一致させる。 */
export function stepNumbers(steps: CommonActionStep[]): Record<string, number> {
  const numbers: Record<string, number> = {}
  if (!Array.isArray(steps)) return numbers
  steps.forEach((step, index) => {
    if (!step || typeof step !== 'object' || typeof step.id !== 'string' || !step.id || FORBIDDEN_KEYS.has(step.id)) {
      return
    }
    numbers[step.id] = index + 1
  })
  return numbers
}
