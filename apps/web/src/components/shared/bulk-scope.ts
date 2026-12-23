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

/** 途中で止めた時の数。done＝終わった、failed＝断られた、missing＝一覧に無く送らなかった、uncertain＝送ったが結果が分からない、notSent＝まだ送っていない。 */
export type BulkStopCounts = { done: number; failed: number; missing: number; uncertain: number; notSent: number }

/* 数の項目を混ぜずに並べる。0件の項目は出さない（「終わりました」だけは 0 件でも出す）。 */
function stopParts({ done, failed, missing, uncertain, notSent }: BulkStopCounts): string {
  return [
    `${done}件は終わりました。`,
    failed > 0 ? `${failed}件はできませんでした。` : '',
    missing > 0 ? `${missing}件は一覧にないため、していません。` : '',
    uncertain > 0 ? `${uncertain}件は送りましたが、結果を確かめられませんでした。一覧で確かめてください。` : '',
    notSent > 0 ? `残り${notSent}件はしていません。` : '',
  ].join('')
}

/** 途中で止めたときに必ず伝える言葉。 */
export function bulkStoppedMessage(counts: BulkStopCounts): string {
  return `${stopParts(counts)}一覧を読み直します。`
}

/** 途中で店が切り替わって止めたとき。切り替えた後の店の画面に出るので、どの店の話かを頭に付ける。前の店は読み直さない。 */
export function bulkStoppedElsewhereMessage(place: string, counts: BulkStopCounts): string {
  return `「${place}」で${stopParts(counts)}`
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
