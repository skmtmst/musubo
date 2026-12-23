/*
 * まとめて操作の対象を守る共通の決まり（BulkRunDialog・useFolderMove の両方が使う）。
 *
 * - 窓を開いた時の対象（ID）を固定し、件数・名前・送る対象はいつもその ID から出す。
 * - 実行の直前に「今の一覧に見えていて、選ばれていて、対象になれる物」と照らす。
 *   1件でも違えば送らず、今の内容で確かめ直してもらう。
 * - 1件ごと（影響の取得と更新の間も）に、操作の世代（店・条件・権限）が変わっていないかを確かめる。
 */

/** 操作の世代が変わったので、次の更新を始めずに止めたことを表す。 */
export class BulkRunStopped extends Error {
  constructor() { super('一覧の店・条件・権限が変わったため止めました'); this.name = 'BulkRunStopped' }
}

/** 一覧から消えた物を、結果の欄で知らせる言葉。 */
export const BULK_MISSING_REASON = '一覧にありません'

/** 実行の直前に対象が変わっていたときの案内。 */
export const BULK_CHANGED_NOTICE = '一覧が変わりました。今の内容を確かめてから、もう一度押してください。'

/** 途中で止めたときに必ず伝える言葉。 */
export function bulkStoppedMessage(done: number, remaining: number): string {
  return `${done}件は終わりました。残り${remaining}件はしていません。一覧を読み直します。`
}

/** 途中で店が切り替わって止めたとき。切り替えた後の店の画面に出るので、どの店の話かを頭に付ける。前の店は読み直さない。 */
export function bulkStoppedElsewhereMessage(place: string, done: number, remaining: number): string {
  return `「${place}」で${done}件は終わりました。残り${remaining}件はしていません。`
}

export function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every(id => set.has(id))
}

/** 選択の中から、今の一覧に無い ID を外す（戻ってきても選ばれていない）。 */
export function pruneSelection(selected: Set<string>, shownIds: readonly string[]): Set<string> {
  const shown = new Set(shownIds)
  const next = new Set([...selected].filter(id => shown.has(id)))
  return next.size === selected.size ? selected : next
}
