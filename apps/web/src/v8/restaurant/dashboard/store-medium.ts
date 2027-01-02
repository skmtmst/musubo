/** 予約サイト・グルメ媒体の1行。リンク（店舗ページ・管理画面）は「予約サイト・グルメ媒体」の設定（media-links）で保存したもの。 */
export type StoreMedium = {
  code: string
  name: string
  storePageUrl?: string | null
  adminUrl?: string | null
}
