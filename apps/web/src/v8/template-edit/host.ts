/*
 * 店のテンプレートの作成画面を、ほかの入口（統括のテンプレート）から使い回すときの差し替え口
 * （統括側では店の同じ部品を共有しつつ配布用の口だけを追加する）。
 *
 * 渡さないときは今までどおり店の画面（店の口で保存・公開）。渡したときは：
 *   - 保存は呼ぶ側（統括の口）がする。画面は中身を組み立てて渡すだけ
 *   - フォルダの候補・板の頭の説明・下の帯の主ボタン（［保存して配る］）を呼ぶ側が決める
 *   - 店のアカウントに結びつく欄（登録メディア・タグ・シナリオ・行うこと）は出さない（配った先の ID に直せないため）
 */
import type { CouponDraft } from './coupon-draft'
import type { ResearchQuestion } from './asset-initial'
import type { InlineAction } from '@/components/auto-replies/draft-fields'
import type { TapActionKind } from '@/lib/tap-actions'
import type { ReactNode } from 'react'
import type { TemplateImagemapUpload, MessageTemplateMediaDefinition, TapExtras, MediaItem } from '@line-crm/shared'

export interface AssetEditorState {
  couponDraft: CouponDraft; description: string; couponTitle: string; imageUrl: string
  tapExtras?: TapExtras; pickedMedia: MediaItem | null; couponOnce: 'once' | 'unlimited' | 'limited'
  countTouched: boolean; couponVisibility: 'friends' | 'link'; lottery: boolean; lotteryRate: string; winnerLimit: string
  couponStartsAt: string; couponEndsAt: string; couponUseActions: InlineAction[]
  researchStartsAt: string; researchEndsAt: string; targetTagId: string; questions: ResearchQuestion[]; answerActions: InlineAction[]
}

export interface RichEditorState {
  imageUrl: string; pickedMedia: MediaItem | null; shapeValue: string; areas: Record<string, { tapExtras?: TapExtras; kind: 'none' | TapActionKind; uri: string; text: string; refId: string }>; uploaded: TemplateImagemapUpload | null
}

/** 画面が組み立てて渡す中身。メッセージは形と本文、クーポン・リサーチは店と同じ形の payload。 */
export type TemplateHostContent =
  | { kind: 'message'; name: string; messageType: string; messageContent: string }
  | { kind: 'coupon' | 'research'; name: string; payload: Record<string, unknown>; editorState?: AssetEditorState }
  /** 質問：店の質問テンプレートと同じ形（質問文・選択肢）。本文は前文か質問文。 */
  | { kind: 'question'; name: string; question: Record<string, unknown>; messageContent: string }
  /** カルーセル：店のカルーセルと同じ形の本文（LINE のカルーセルの列）。押したら動く選択肢は使わない。 */
  | { kind: 'carousel'; name: string; messageContent: string; tapLimitMode: 'none' | 'once'; tapLimitText: string | null; templateId?: string; carouselActions?: Record<string, Record<string, unknown[]>>; media?: MessageTemplateMediaDefinition[] }
  /** リッチメッセージ：統括の口で作った5サイズの画像（media）と、店と同じ形の payload（面と URL）。 */
  | { kind: 'rich_message'; name: string; payload: Record<string, unknown>; media: TemplateImagemapUpload['media']; editorState?: RichEditorState }
  | { kind: 'rich_video'; name: string; messageContent: string; media: MessageTemplateMediaDefinition[] }

export interface TemplateEditHost {
  /** 統括など呼ぶ側が持つ編集対象の識別子（新規は 'new'）。対象別の二重送信防止キーに使う。 */
  targetId?: string | null
  /** G-9: テンプレートの同じ編集部品を吹き出しへ入れる引き出しで使う。 */
  composer?: { index: number; accountId: string | null; canSaveTemplate?: boolean }
  /** 見え方のスマホの上に出す名前。1つのアカウントへ送る吹き出しの引き出しは、そのアカウント名。渡さなければ「公式アカウント」。 */
  accountName?: string | null

  /** @deprecated 板の頭に戻るリンクは置かない（戻るのは上の帯のパンくずと［キャンセル］）。使わない。 */
  backHref?: string
  /** 板の頭の説明（統括：保存して配ると…）。 */
  description: string
  /** フォルダの候補（value は呼ぶ側が保存に使う値。未分類は ''）。 */
  folders: Array<{ value: string; label: string; color?: string | null }>
  /**
   * フォルダを選ぶ欄からその場で作る（dLffh）。呼ぶ側の種類のフォルダの受け口。名前と色を受け取る。
   * 渡さないと「＋ 新しいフォルダを作る」を出さない。
   */
  createFolder?: import('@/components/shared/folder-select').FolderSelectCreate
  folder: string
  onFolderChange: (value: string) => void
  /** 呼ぶ側の保存・読み込み中。 */
  busy: boolean
  /** 呼ぶ側で走っている保存の向き。押した方のボタンだけに「保存中…」を出すために使う。 */
  savingMode?: 'draft' | 'publish' | null
  /** 頭の下に出す知らせ（保存の失敗・結果不明など）。 */
  notice?: ReactNode
  /** 下書きを保存（distribute=false）・保存して配る（distribute=true）。 */
  onSave: (content: TemplateHostContent, distribute: boolean) => void | boolean | Promise<void | boolean>
  /** 入力が変わるたびの一時下書き（H-18原文の再読込対策）。未完成の入力も記録する。無い呼ぶ側では呼ばない。 */
  onDraftChange?: (content: TemplateHostContent) => void
  onCancel: () => void
  /** 主ボタンの言葉（既定「保存して配る」）。 */
  primaryLabel?: string
  /** 編集のとき、読み込んだ中身（メッセージ）。 */
  initialMessage?: { name: string; messageType: string; messageContent: string }
  /** 編集のとき、読み込んだ中身（カルーセル・質問・クーポン・リサーチ・リッチメッセージ）。保存と同じ形。 */
  initialContent?: TemplateHostContent
  /** 閲覧のみ（押せる操作を出さない）。 */
  readOnly?: boolean
  /** リッチメッセージの画像を統括の置き場へ送り、LINE の5サイズを作る（API-17 の口）。 */
  uploadRichImage?: (file: File) => Promise<TemplateImagemapUpload>
  /** カルーセルの画像はメッセージと同じ統括の口。受け取りを先に記録してからカードに入れる。 */
  uploadCarouselImage?: (file: File) => Promise<MessageTemplateMediaDefinition>
  /** 統括の動画と5サイズのプレビュー画像。店のアカウントは使わない。 */
  uploadRichVideo?: (file: File) => Promise<MessageTemplateMediaDefinition>
  uploadRichVideoPreview?: (file: File) => Promise<TemplateImagemapUpload>
}
