import { fetchApi } from '@/lib/api/transport/request'

/** LINE の中のデリバリー注文。配達だけを Uber Direct に頼む。 */
export interface UberDirectConnection {
  /** この環境・この店で使えるか。使えない間は、画面のどこにも出さない。 */
  ready: boolean
  connected: boolean
  /** つないだ後に、鍵が使えなくなった。 */
  broken: boolean
  /** 本物の配達員が来ない試験の鍵。 */
  testMode: boolean
  customerIdTail: string | null
  connectedAt: string | null
  /** まだ終わっていない注文の数。ある間は解除できない。 */
  openOrders: number
}
export type DeliveryFeeMode = 'included' | 'customer' | 'fixed' | 'free_over'
/** メニュー管理の単品。名前・写真・説明・分類・店の値段はメニュー管理が持ち、ここは LINE の値段と出すかだけを持つ。 */
export interface LineDeliveryMenu { id: string; name: string; /** 分類。まだ選んでいない料理は null。 */ category: string | null; /** 店の値段。 */ price: number; /** LINE で出す値段。 */ linePrice: number; alcohol: boolean; shown: boolean; /** きょうだけの売り切れ。翌日に自動で戻る。 */ soldOut: boolean }
export interface LineDeliverySettings {
  accepting: boolean
  uberDirect: boolean
  payments: boolean
  legalNotice: boolean
  /** 配達員が受け取りに行くお店。最初は1つの LINE アカウントで1店。 */
  store: { name: string; address: string | null; phone: string | null } | null
  hoursMode: 'business' | 'custom'
  opensAt: string
  closesAt: string
  prepMinutes: number
  /** Uber の配達料がこの額までの所へ届ける。値段の最低も、この額で計算する。 */
  costLimit: number
  feeMode: DeliveryFeeMode
  fee: number
  freeOver: number
  /** 比べる相手の Uber Eats の手数料（%・税別）。 */
  uberEatsPercent: number
  /** Uber Eats では、店の値段より何%高く売っているか。 */
  uberEatsMarkup: number
  /** Uber Eats で使っている広告と割引の費用（売上に対する%）。利益の比べ方だけに使い、値段の最低には入れない。 */
  uberEatsAdPercent: number
  /** 運営が決める musubo の利用料（%）。未設定の間は受け付けられない。 */
  ratePercent: number | null
  menus: LineDeliveryMenu[]
}
/** カード決済の手数料（%）。 */
const CARD_PERCENT = 3.6
type PriceRule = Pick<LineDeliverySettings, 'feeMode' | 'fee' | 'costLimit' | 'uberEatsPercent' | 'uberEatsMarkup' | 'ratePercent'>
const lineKeeps = (rule: PriceRule) => 1 - (CARD_PERCENT + (rule.ratePercent ?? 0)) / 100
/** 配達料のうち、お店が払う分。お客さまの配達料にかかるカード決済の手数料も入れる。一番遠い所で数える。 */
const shopShare = (rule: PriceRule, customerFee: number) => rule.costLimit - customerFee * (1 - CARD_PERCENT / 100)
export const customerFee = (rule: PriceRule) => rule.feeMode === 'customer' ? rule.costLimit : rule.feeMode === 'included' ? 0 : Math.min(rule.fee, rule.costLimit)

/** 1品だけ売れた時に、お店の手元に残る額。 */
export const uberEatsNet = (price: number, rule: PriceRule) => Math.floor(price * (1 + rule.uberEatsMarkup / 100) * (1 - rule.uberEatsPercent * 1.1 / 100))
export const lineNet = (linePrice: number, rule: PriceRule) => Math.floor(linePrice * lineKeeps(rule) - shopShare(rule, customerFee(rule)))

/**
 * LINE で出す値段の最低。一番遠い所へ1品だけ届けても、Uber Eats で売った時より手元に残る額が減らない。
 * どの料理もこれを守れば、何品の注文でも Uber Eats より安くならない。お客さまの注文に最低額を付けずに済む。
 */
export function priceFloor(price: number, rule: PriceRule): number {
  const uberEats = price * (1 + rule.uberEatsMarkup / 100) * (1 - rule.uberEatsPercent * 1.1 / 100)
  return Math.ceil((uberEats + shopShare(rule, customerFee(rule))) / lineKeeps(rule) / 10) * 10
}

/** 「○円以上は0円」にできる額の最低。0円の時はお店が配達料を全部払うので、そこでも Uber Eats を下回らないようにする。 */
export function freeOverFloor(menus: LineDeliveryMenu[], rule: PriceRule): number {
  const shares = menus.filter((menu) => menu.shown && !menu.alcohol).map((menu) => lineKeeps(rule) - menu.price * (1 + rule.uberEatsMarkup / 100) * (1 - rule.uberEatsPercent * 1.1 / 100) / menu.linePrice)
  const least = Math.min(...shares)
  return shares.length === 0 || least <= 0 ? 0 : Math.ceil(rule.costLimit / least / 100) * 100
}
/** 届け終えた LINE の注文1件のお金。比べる条件は、注文した時の物を残しておく。 */
export interface ProfitOrder {
  id: string
  orderNumber: string
  at: string
  summary: string
  /** 商品の代金（LINE の値段）と、お客さまの配達料。 */
  items: number
  customerFee: number
  /** 実際にかかった額。Uber・決済会社・musubo の記録から。 */
  courierCost: number
  cardFee: number
  musuboFee: number
  /** 同じ料理の店の値段の合計。 */
  shopPrice: number
  uberEats: { percent: number; markup: number; adPercent: number }
}
export const lineKept = (order: ProfitOrder) => order.items + order.customerFee - order.courierCost - order.cardFee - order.musuboFee
/** 同じ料理を Uber Eats で受けていた時。実際の注文ではないので、いつも概算。 */
export function uberEatsEstimate({ shopPrice, uberEats }: Pick<ProfitOrder, 'shopPrice' | 'uberEats'>): { sales: number; fee: number; ads: number; kept: number } {
  const sales = Math.round(shopPrice * (1 + uberEats.markup / 100))
  const fee = Math.round(sales * uberEats.percent * 1.1 / 100)
  const ads = Math.round(sales * uberEats.adPercent / 100)
  return { sales, fee, ads, kept: sales - fee - ads }
}
type Reply<T> = { success: true; data: T }
const query = (accountId: string) => `?account_id=${encodeURIComponent(accountId)}`

export const lineDeliveryApi = {
  connection: (accountId: string) => fetchApi<Reply<UberDirectConnection>>(`/api/line-delivery/connection${query(accountId)}`),
  connect: (accountId: string, keys: { customerId: string; clientId: string; clientSecret: string }) => fetchApi<Reply<UberDirectConnection>>(`/api/line-delivery/connection${query(accountId)}`, { method: 'PUT', body: JSON.stringify(keys) }),
  disconnect: (accountId: string) => fetchApi<Reply<null>>(`/api/line-delivery/connection${query(accountId)}`, { method: 'DELETE' }),
  settings: (accountId: string) => fetchApi<Reply<LineDeliverySettings>>(`/api/line-delivery/settings${query(accountId)}`),
  /** 1か月分。month は 2026-12 の形。 */
  profit: (accountId: string, month: string) => fetchApi<Reply<{ orders: ProfitOrder[] }>>(`/api/line-delivery/profit${query(accountId)}&month=${encodeURIComponent(month)}`),
  save: (accountId: string, settings: LineDeliverySettings) => fetchApi<Reply<LineDeliverySettings>>(`/api/line-delivery/settings${query(accountId)}`, { method: 'PUT', body: JSON.stringify(settings) }),
}
