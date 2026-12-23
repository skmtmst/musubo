/*
  はじめの設定の進み具合（札の数・はじめにやること）が見ている保存の道。
  ここに当たる保存が成功した時だけ、札を「確認中…」にして読み直す。
  受信箱の返信・配信・予約の受付など、進み具合が見ていない保存では札を変えない。
  道を足す時は setup-chip-progress.md の一覧も合わせる。
*/
const SEGMENT = '[^/]+'
/* アカウントの番号の位置。並び順・階層など名前の付いた道はアカウントではない。 */
const ACCOUNT_ID = '(?!(?:order|hierarchy|summary|profile-pictures|registration-resume|connect|verify-connection)$)[^/]+'

/*
  道の一部だけが進み具合に関わる所は、判定が見ている保存の道だけを並べる。
  - LINEアカウント：判定はアカウントの有無・稼働・保管・接続確認（Webhook）・予約ページ（LIFF）を見る。
    フォルダの移動・並び順・階層・アカウントのタグ・友だちの取り込み・送信者は見ない。
  - スタイル：判定は選んだスタイル・初期設定の適用・会員の登録を見る。
    予約の担当・参加方法・面談のしかた・体験の印・休業・目標・カードの並びは見ない。
*/
const SETUP_PROGRESS_PATHS: readonly RegExp[] = [
  /^\/api\/line-accounts$/,
  /^\/api\/line-accounts\/connect$/,
  /^\/api\/line-accounts\/verify-connection$/,
  new RegExp(`^/api/line-accounts/${ACCOUNT_ID}$`),
  new RegExp(`^/api/line-accounts/${ACCOUNT_ID}/(activate|deactivate|archive|restore|connection-checks)$`),
  /^\/api\/dashboard\/style$/,
  /^\/api\/dashboard\/style\/activate$/,
  /^\/api\/dashboard\/style\/starter-items\/ensure$/,
  new RegExp(`^/api/dashboard/style/starter-items/${SEGMENT}/accept-update$`),
  new RegExp(`^/api/dashboard/style/members/${SEGMENT}$`),
]

/* 道の下の保存がどれも進み具合に関わる所は、道の頭で見る。 */
const SETUP_PROGRESS_PATH_PREFIXES: readonly string[] = [
  /* 利用機能 */
  '/api/settings/features',
  /* 共通の属性：タグ・友だち情報欄 */
  '/api/tags',
  '/api/tag-groups',
  '/api/friend-fields',
  /* 友だち追加：ルール・受け皿とシナリオへの振り分け */
  '/api/friend-add-rules',
  '/api/entry-routes',
  /* シナリオ（テスト送信による最初の1通を含む） */
  '/api/scenarios',
  /* 最初の1通・はじめの設定の非表示 */
  '/api/getting-started/first-message',
  '/api/getting-started/dismiss',
  /* リッチメニュー */
  '/api/rich-menu-groups',
  '/api/rich-menus',
  /* 飲食店：店舗・卓・メニュー・Googleの接続と営業時間・予約受付時間・予約ページ・予約枠・来店フォロー */
  '/api/restaurant-test/stores',
  '/api/restaurant-test/store-context',
  '/api/restaurant-test/tables',
  '/api/restaurant-test/floors',
  '/api/restaurant-test/menus',
  '/api/restaurant-test/menu',
  '/api/restaurant-test/opening-hours',
  '/api/restaurant-test/google',
  '/api/restaurant-test/reservation-link',
  '/api/restaurant-test/inventory',
  '/api/restaurant-test/inventory-rules',
  '/api/restaurant-test/followups',
  /* サロン・面談：メニュー・担当者・割り当て */
  '/api/booking/admin/menus',
  '/api/booking/admin/staff',
  '/api/booking/admin/staff-menus',
  /* 教室：クラスと開催日時 */
  '/api/events/admin',
  /* EC：ストアの接続・注文を受け取る設定 */
  '/api/ec-commerce/connector',
]

/** この保存がはじめの設定の進み具合に関わるか。道が分からない合図は、取りこぼさないよう関わるものとして扱う。 */
export function affectsSetupProgress(path: string | null | undefined): boolean {
  if (!path) return true
  /* 一覧で個別に並べた道の頭（並び順・フォルダなど）は、頭の一致では拾わない。 */
  if (/^\/api\/(line-accounts|dashboard\/style)(\/|$)/.test(path)) return SETUP_PROGRESS_PATHS.some(pattern => pattern.test(path))
  return SETUP_PROGRESS_PATH_PREFIXES.some(prefix => path === prefix || path.startsWith(`${prefix}/`))
}
