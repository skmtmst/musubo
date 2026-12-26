import type { FeatureId } from '../feature-catalog.js'

/** 外のAIが中身を用意できる画面の決まり。Worker（AIへ渡す説明と検査）と管理画面（欄へ入れる）が同じ物を読む。 */

/** 店ごとに違う選択肢の出どころ。渡すのは呼び名だけ。 */
export type AiChoiceSource =
  | 'tags' | 'restaurantFloors' | 'bookingMenus' | 'bookingStaff'

interface AiFieldBase {
  key: string
  /** AIとお店の人に見せる欄の名前。画面の言葉にそろえる。 */
  label: string
  /** 無いと保存できない欄。足りなければ、AIに聞き直してもらう。 */
  required?: boolean
  /** 入れ方の注意。AIだけが読む。 */
  note?: string
}
export type AiField = AiFieldBase & (
  | { kind: 'text'; max: number; multiline?: boolean }
  | { kind: 'number'; min: number; max: number }
  | { kind: 'choice'; options: readonly string[] }
  | { kind: 'source'; source: AiChoiceSource; many?: boolean }
  | { kind: 'words'; max: number; maxLength: number }
  | { kind: 'date'; future?: boolean }
  | { kind: 'dates'; max: number; future?: boolean }
  | { kind: 'time' }
  | { kind: 'datetime'; future?: boolean }
  | { kind: 'list'; max: number; min?: number; fields: readonly AiField[] }
)

export interface AiScreen {
  key: string
  title: string
  /** どんな時に使う画面か。AIが画面を選ぶ手がかり。 */
  purpose: string
  /** 開く管理画面の道。 */
  path: string
  fields: readonly AiField[]
  /** この画面の機能。機能設定でオフの店には出さない。 */
  featureId: FeatureId
  /** この画面で変えるのに要る権限。中身を見せる前にも確かめる。 */
  permissionKey: string
  /** 飲食店だけの画面か、予約の店だけの画面か。無ければどの店でも。 */
  store?: 'restaurant' | 'booking'
  /** 欄どうしの決まり。合わない時は、AIに返す文を出す。 */
  check?: (values: AiValues) => string | null
}

export type AiValue = string | number | readonly string[] | readonly AiValues[]
export interface AiValues { readonly [key: string]: AiValue }
