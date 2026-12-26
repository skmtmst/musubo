export type ActionType = string

export interface ActionDraft {
  /** 行を取り違えないための、画面の中だけの番号。 */
  key: number
  /** 読み込んだ処理のID。名前だけの保存や並べ替えで別の処理にしない。 */
  sourceId?: string
  type: ActionType
  tagId: string
  message: string
  scenarioId: string
  /** 共通アクションを呼び出すステップで選択した対象ID。 */
  commonActionId: string
  /** 失敗時の扱い。読み込んだ手順の設定を保存時も保つ。 */
  onFailure?: 'stop' | 'continue'
  /**
   * この画面に入力欄を持たない手順（担当へ知らせる・待機・保存済みの他種別）の設定値。
   * 読み込んだ設定をそのまま保持し、別の種類へ書き換えないために使う。
   */
  kept?: Record<string, unknown>
}
