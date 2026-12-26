import type { AiValues } from '@line-crm/shared'

/** 1つの画面の入れ方。段に分かれた画面は、その段が出た時に続きを入れる。 */
export interface AiInputRecipe {
  /** この画面の中とみなす住所の頭。ここから離れたら、やめたと見る。 */
  area: readonly string[]
  /** 人が押す保存のボタンの名前。 */
  saveButtons: RegExp
  /** 保存に当たる更新か。人数の計算や見本のような、残らない呼び出しは含めない。 */
  isSave: (method: string, path: string) => boolean
  stages: ReadonlyArray<{
    /** この段が画面に出たか。最初の段は、住所が開いた時。 */
    ready: () => unknown
    fill: (values: AiValues) => Promise<void>
  }>
}
