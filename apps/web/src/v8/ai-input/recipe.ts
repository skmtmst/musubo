import type { AiValues } from '@line-crm/shared'

/** 保存の口。メソッドと道を、画面が呼ぶ物とちょうど合わせる。 */
export type SaveCall = readonly [method: string, path: RegExp]

/** 1つの画面の入れ方。段に分かれた画面は、その段が出た時に続きを入れる。 */
export interface AiInputRecipe {
  /** この画面の住所（道と `?` の後ろ）。ここから離れたら、やめたと見る。 */
  area: RegExp
  /** 入力した窓が、まだ開いているか。一覧の上に窓を出す画面だけが持つ。閉じたら、やめたと見る。 */
  isOpen?: () => unknown
  /** 人の保存と見る更新。最初の1回だけ印を取る。 */
  save: SaveCall
  /** 最後の段を入れた後、これが通ったら続きへ進む。無ければ save と同じ。 */
  finish?: SaveCall
  stages: ReadonlyArray<{
    /** この段に入れる物があるか。無い段は数えない。 */
    needed?: (values: AiValues) => boolean
    /** この段が画面に出たか。最初の段は、住所が開いた時。 */
    ready: () => unknown
    fill: (values: AiValues) => Promise<void>
  }>
}
