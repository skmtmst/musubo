/** つなげるサービスの一覧。1つのサービスを1行で出す。並びは、お店がよく使う順。 */
export interface ConnectionService {
  key: string
  name: string
  /** つなぐと何ができるか。1行。 */
  note: string
  /** `public/service-icons` の公式アイコン。無ければ共通の線のアイコンを出す。 */
  icon?: string
  generic?: 'mail' | 'delivery'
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
  { key: 'retty', name: 'Retty', note: RESERVATION_NOTE, icon: 'retty', site: 'retty' },
  { key: 'ikyu', name: '一休.com レストラン', note: RESERVATION_NOTE, icon: 'ikyu', site: 'ikyu' },
] }

const DELIVERY: ConnectionGenre = { title: 'デリバリー', services: [
  { key: 'uber-direct', name: 'Uber Direct', note: 'LINE で受けた注文を、Uber の配達員が届けます', generic: 'delivery', site: 'uber-direct' },
] }

const SALON_SITES: ConnectionGenre = { title: '予約サイト・予定', services: [
  { key: 'hotpepper-beauty', name: 'ホットペッパービューティー', note: '予約の重なりを防ぎます', icon: 'hotpepper-beauty', href: '/booking/menus?tab=channels' },
  { key: 'epark', name: 'EPARK', note: '予約のお知らせメールを読みます', icon: 'epark', href: '/booking/menus?tab=channels' },
  { key: 'google-calendar', name: 'Google カレンダー', note: 'スタッフの予定と重ならないようにします', icon: 'google-calendar', href: '/booking/menus?tab=channels' },
] }

const COMMON: ConnectionGenre[] = [
  { title: 'SNS', services: [
    { key: 'instagram', name: 'Instagram', note: 'DM を受信箱で読んで返します', icon: 'instagram', href: '/settings/sns?service=instagram' },
    { key: 'google', name: 'Google ビジネス', note: '口コミに返信し、営業時間を取り込みます', icon: 'google', href: '/settings/sns?service=google' },
  ] },
  { title: 'メール', services: [
    { key: 'mail', name: 'メール', note: 'お店に届くメールを受信箱で読んで返します', generic: 'mail', site: 'mail' },
  ] },
  { title: 'AI', services: [
    { key: 'claude', name: 'Claude', note: '話しかけるだけで、画面の入力が進みます', icon: 'claude', href: '/settings/ai-connect?app=claude' },
    { key: 'chatgpt', name: 'ChatGPT', note: '話しかけるだけで、画面の入力が進みます', icon: 'chatgpt', href: '/settings/ai-connect?app=chatgpt' },
  ] },
  { title: 'お支払い', services: [
    { key: 'stripe', name: 'Stripe', note: 'お店の Stripe でカード払いを受けます', icon: 'stripe', site: 'stripe' },
  ] },
  { title: 'ネットショップ', services: [
    { key: 'shopify', name: 'Shopify', note: 'Shopify の商品を LINE の中で売ります', icon: 'shopify', site: 'shopify' },
  ] },
  { title: 'データ', services: [
    { key: 'sheets', name: 'Google スプレッドシート', note: '友だちとフォームの回答を書き出します', icon: 'google-sheets', href: '/webhooks?tab=sheets' },
  ] },
]

/**
 * すでにつないでいるネットショップ。新しくつなぐ行は、注文を受け取る仕組みができてから足す。
 * 今つないでいる店が「EC連携」の画面へ行けなくならないように、つないでいる物だけを出す。
 */
const EC_SHOPS = {
  ec_cube: { key: 'shop', name: 'EC-CUBE', note: '注文と会員の情報を取り込みます', icon: 'ec-cube', href: '/ec-commerce' },
} satisfies Record<string, ConnectionService>

export function connectionGenres({ restaurant, ecShop, hidden }: { restaurant: boolean; ecShop: keyof typeof EC_SHOPS | null; hidden: (key: string) => boolean }): ConnectionGenre[] {
  const genres = [...(restaurant ? [RESTAURANT_SITES, DELIVERY] : [SALON_SITES]), ...COMMON]
  return genres
    .map((genre) => ({ ...genre, services: [...genre.services, ...(ecShop && genre.title === 'ネットショップ' ? [EC_SHOPS[ecShop]] : [])].filter((service) => !hidden(service.key)) }))
    .filter((genre) => genre.services.length > 0)
}
