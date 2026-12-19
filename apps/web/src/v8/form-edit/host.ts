/*
 * 店の回答フォーム編集画面を統括の回答フォーム（ひな形）から共通利用するためのホスト契約。
 *
 * 渡さないときは店の画面として動作し、渡したときは：
 *   - 読み込み・保存は呼ぶ側（統括のひな形API）。画面は中身を組み立てて渡すだけ
 *   - 右の列は「回答用URL」の代わりに「配った先」、下の帯の主ボタンは［保存して配る］
 *   - 店のアカウントに結びつく欄（登録メディアの画像・背景の画像・リンクの見え方・自動保存・
 *     公開前の確認）は出さない（ひな形APIに置き場が無く、配布先ごとの ID に変換できないため）
 */
import type { ReactNode } from 'react'
import type { FormLayout } from '@line-crm/shared'
import type { FormRefs } from '@/components/forms/form-refs'

/** 画面が組み立てて渡す中身。 */
export interface FormHostContent {
  name: string
  description: string
  layout: FormLayout
  onSubmitTagId: string
}

export interface FormEditHost {
  /** 統括側が持つ編集対象の識別子（新規は 'new'）。対象別の二重送信防止キーに使う。 */
  targetId?: string | null
  /** 板の頭の「← 回答フォームへ」の行き先。 */
  backHref: string
  /** 読み込んだ中身（新しく作るときは空のフォーム）。 */
  initial: FormHostContent
  /** 復元入力とは別の保存済み基準。未送信入力の離脱確認に使う。 */
  baseline?: FormHostContent
  /** 選べる参照先（配った先で直せるものだけ）。 */
  refs: FormRefs
  /** スマホの見本の頭に出す名前。 */
  accountName: string
  /** 題の下の1行（下書き・配ったことがあるか）。 */
  statusLine: string
  /** 右の列「配った先」の文。 */
  distributedLine: string
  /** 呼ぶ側の保存中。 */
  busy: boolean
  /** 頭の下に出す知らせ（保存の失敗・版の衝突など）。 */
  notice?: ReactNode
  /** 保存の確定を待つ。下書きはdistribute=false、保存して配るはtrue。失敗・未確定はfalse。 */
  onSave: (content: FormHostContent, distribute: boolean) => Promise<boolean>
  /** 未送信の入力を呼ぶ側へ渡す（保存・正規化はしない）。 */
  onDraftChange?: (content: FormHostContent) => void
  onCancel: () => void
  /** 閲覧のみ（押せる操作を出さない）。 */
  readOnly?: boolean
}
