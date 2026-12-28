import type { AiValues } from '@line-crm/shared'

/** 保存の口。メソッドと道を、画面が呼ぶ物とちょうど合わせる。同じ口を下書きにも使う画面は、when で分ける。 */
export type SaveCall = readonly [method: string, path: RegExp, when?: () => unknown]

/** 1つの画面の入れ方。段に分かれた画面は、その段が出た時に続きを入れる。 */
export interface AiInputRecipe {
  /** この画面の住所（道と `?` の後ろ）。ここから離れたら、やめたと見る。 */
  area: RegExp
  /** 入力した窓が、まだ開いているか。一覧の上に窓を出す画面だけが持つ。閉じたら、やめたと見る。 */
  isOpen?: () => unknown
  /** 1回の保存で送る口を、送る順に並べる。最初の1つで印を取り、最後の1つが通ったら保存ずみにする。 */
  save: readonly SaveCall[]
  /** 並べた口のどれか1つで保存が済む画面。 */
  anyOf?: boolean
  /** 同じ口を続けて何回も送り、途中で断られたら全部取り消す画面。送り終わってから保存ずみにする。 */
  batch?: boolean
  /** 最後の段を入れた後、これが通ったら続きへ進む。 */
  finish?: SaveCall
  /** 保存した後も同じ画面で確かめる物がある画面。続きは、人が画面を離れてから開く。 */
  stays?: boolean
  stages: ReadonlyArray<{
    /** この段に入れる物があるか。無い段は数えない。 */
    needed?: (values: AiValues) => boolean
    /** この段が画面に出たか。最初の段は、住所が開いた時。 */
    ready: () => unknown
    fill: (values: AiValues) => Promise<void>
  }>
}
