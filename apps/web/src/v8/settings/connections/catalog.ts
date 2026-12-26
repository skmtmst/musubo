/** つなげるサービスの一覧。1つのサービスを1行で出す。並びは、お店がよく使う順。 */
export interface ConnectionService {
  key: string
  name: string
  /** つなぐと何ができるか。1行。 */
  note: string
  /** `public/service-icons` の公式アイコン。無ければ共通の線のアイコンを出す。 */
  icon?: string
  generic?: 'mail' | 'plug' | 'bot'
  /** つなぐ画面。 */
  href?: string
  /** 別の画面へ行かず、この画面の窓でつなぐ物。 */
  site?: string
}
export interface ConnectionGenre { title: string; services: ConnectionService[] }

const RESERVATION_NOTE = '予約を台帳に取り込みます'

const RESTAURANT_SITES: ConnectionGenre = { title: '予約サイト', services: [
  { key: 'tabelog', name: '食べログ', note: RESERVATION_NOTE, icon: 'tabelog', site: 'tabelog' },
  { key: 'hotpepper', name: 'ホットペッパーグルメ', note: RESERVATION_NOTE, icon: 'hotpepper', site: 'hotpepper' },
  { key: 'gurunavi', name: '楽天ぐるなび', note: RESERVATION_NOTE, icon: 'gurunavi', site: 'gurunavi' },
  { key: 'ikyu', name: '一休.com レストラン', note: RESERVATION_NOTE, icon: 'ikyu', site: 'ikyu' },
  { key: 'retty', name: 'Retty', note: RESERVATION_NOTE, icon: 'retty', site: 'retty' },
] }

const SALON_SITES: ConnectionGenre = { title: '予約サイト・予定', services: [
  { key: 'hotpepper-beauty', name: 'ホットペッパービューティー', note: '予約の重なりを防ぎます', icon: 'hotpepper-beauty', href: '/booking/menus/settings?tab=channels' },
  { key: 'epark', name: 'EPARK', note: '予約のお知らせメールを読みます', icon: 'epark', href: '/booking/menus/settings?tab=channels' },
  { key: 'google-calendar', name: 'Google カレンダー', note: 'スタッフの予定と重ならないようにします', icon: 'google-calendar', href: '/booking/menus/settings?tab=channels' },
] }

const COMMON: ConnectionGenre[] = [
  { title: '口コミ・SNS・メール', services: [
    { key: 'google', name: 'Google ビジネス', note: '口コミに返信し、営業時間を取り込みます', icon: 'google', href: '/settings/sns?service=google' },
    { key: 'instagram', name: 'Instagram', note: 'DM を受信箱で読んで返します', icon: 'instagram', href: '/settings/sns?service=instagram' },
    { key: 'mail', name: 'メール', note: 'お店に届くメールを受信箱で読みます', generic: 'mail', href: '/settings/sns?service=mail' },
  ] },
  { title: 'AI', services: [
    { key: 'claude', name: 'Claude', note: '話しかけるだけで、画面の入力が進みます', icon: 'claude', href: '/settings/ai-connect?app=claude' },
    { key: 'chatgpt', name: 'ChatGPT', note: '話しかけるだけで、画面の入力が進みます', icon: 'chatgpt', href: '/settings/ai-connect?app=chatgpt' },
    { key: 'other-ai', name: 'ほかの AI', note: 'URL と鍵でつなぎます', generic: 'bot', href: '/settings/ai-connect?app=other' },
  ] },
  { title: 'お支払い', services: [
    { key: 'stripe', name: 'Stripe', note: 'お店の Stripe でカード払いを受けます', icon: 'stripe', site: 'stripe' },
  ] },
  { title: 'ネットショップ', services: [
    { key: 'shopify', name: 'Shopify', note: '注文と会員の情報を取り込みます', icon: 'shopify', href: '/ec-commerce' },
    { key: 'ec-cube', name: 'EC-CUBE', note: '注文と会員の情報を取り込みます', icon: 'ec-cube', href: '/ec-commerce' },
  ] },
  { title: '広告', services: [
    { key: 'google-ads', name: 'Google 広告', note: '友だち追加や予約の成果を広告に返します', icon: 'google-ads', href: '/inflow-links?tab=ads' },
    { key: 'meta-ads', name: 'Meta 広告', note: '友だち追加や予約の成果を広告に返します', icon: 'meta-ads', href: '/inflow-links?tab=ads' },
    { key: 'tiktok', name: 'TikTok 広告', note: '友だち追加や予約の成果を広告に返します', icon: 'tiktok', href: '/inflow-links?tab=ads' },
  ] },
  { title: 'データ・ほかのサービス', services: [
    { key: 'sheets', name: 'Google スプレッドシート', note: '友だちとフォームの回答を書き出します', icon: 'google-sheets', href: '/webhooks?tab=sheets' },
    { key: 'other', name: 'ほかのサービス', note: 'Webhook や API でつなぎます', generic: 'plug', href: '/webhooks' },
  ] },
]

export const connectionGenres = (restaurant: boolean): ConnectionGenre[] => [restaurant ? RESTAURANT_SITES : SALON_SITES, ...COMMON]
