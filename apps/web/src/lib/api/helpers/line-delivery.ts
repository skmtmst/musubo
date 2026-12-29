import { fetchApi } from '@/lib/api/transport/request'
import type { LineIntake } from '@/lib/restaurant-delivery-api'

/** LINE の中のデリバリー注文。配達だけを Uber Direct に頼む。 */
export interface UberDirectConnection {
  /** この環境・この店で使えるか。使えない間は、画面のどこにも出さない。 */
  ready: boolean
  connected: boolean
  /** つないだ後に、鍵が使えなくなった。 */
  broken: boolean
  /** 本物の配達が動かない試験の鍵。 */
  testMode: boolean
  customerIdTail: string | null
  connectedAt: string | null
  /** まだ終わっていない注文の数。ある間は解除できない。 */
  openOrders: number
}
export type DeliveryFeeMode = 'included' | 'customer' | 'fixed' | 'free_over'
/** 料理に足せる物（大盛りなど）。値段は LINE の値段に足す。 */
export interface LineMenuOption { id: string; name: string; price: number; soldOut: boolean }
/** メニュー管理の単品。名前・写真・説明・分類・店の値段はメニュー管理が持ち、ここは LINE の値段と出すかだけを持つ。 */
export interface LineDeliveryMenu { id: string; name: string; /** 分類。まだ選んでいない料理は null。 */ category: string | null; /** 店の値段。 */ price: number; /** LINE で出す値段。 */ linePrice: number; alcohol: boolean; shown: boolean; /** きょうだけの売り切れ。翌日に自動で戻る。 */ soldOut: boolean; photoUrl?: string | null; options: LineMenuOption[] }
export interface LineDeliverySettings {
  accepting: boolean
  /** 新しい注文を、お店が押さなくても受け付ける。 */
  autoAccept: boolean
  uberDirect: boolean
  payments: boolean
  legalNotice: boolean
  /** 配達パートナーが受け取りに行くお店。最初は1つの LINE アカウントで1店。 */
  store: { name: string; address: string | null; phone: string | null } | null
  hoursMode: 'business' | 'custom'
  opensAt: string
  closesAt: string
  prepMinutes: number
  /** 配達の料金がこの額までの所へ届ける。値段の最低も、この額で計算する。 */
  costLimit: number
  feeMode: DeliveryFeeMode
  fee: number
  freeOver: number
  /** 1品売れた時に、店の値段の何%を純利益として残したいか。値段の最低に使う。 */
  keepPercent: number
  /** 運営が決める musubo の利用料（%）。未設定の間は受け付けられない。 */
  ratePercent: number | null
  menus: LineDeliveryMenu[]
}
/** カード決済の手数料（%）。 */
const CARD_PERCENT = 3.6
type PriceRule = Pick<LineDeliverySettings, 'feeMode' | 'fee' | 'costLimit' | 'keepPercent' | 'ratePercent'>
const lineKeeps = (rule: PriceRule) => 1 - (CARD_PERCENT + (rule.ratePercent ?? 0)) / 100
/** 配達料のうち、お店が払う分。お客さまの配達料にかかるカード決済の手数料も入れる。一番遠い所で数える。 */
const shopShare = (rule: PriceRule, customerFee: number) => rule.costLimit - customerFee * (1 - CARD_PERCENT / 100)
export const customerFee = (rule: PriceRule) => rule.feeMode === 'customer' ? rule.costLimit : rule.feeMode === 'included' ? 0 : Math.min(rule.fee, rule.costLimit)

/** 1品売れた時に、純利益の目標。 */
export const keepTarget = (price: number, rule: Pick<PriceRule, 'keepPercent'>) => Math.round(price * rule.keepPercent / 100)
/** 一番遠い所へ1品だけ届けた時に、お店の純利益。材料費は引いていない。 */
export const lineNet = (linePrice: number, rule: PriceRule) => Math.floor(linePrice * lineKeeps(rule) - shopShare(rule, customerFee(rule)))

/**
 * LINE で出す値段の最低。一番遠い所へ1品だけ届けても、お店が決めた純利益の目標に届く。
 * どの料理もこれを守れば、何品の注文でも目標を下回らない。お客さまの注文に最低額を付けずに済む。
 */
export const priceFloor = (price: number, rule: PriceRule) => Math.ceil((keepTarget(price, rule) + shopShare(rule, customerFee(rule))) / lineKeeps(rule) / 10) * 10

/** 「○円以上は0円」にできる額の最低。0円の時はお店が配達料を全部払うので、そこでも目標を下回らないようにする。 */
export function freeOverFloor(menus: LineDeliveryMenu[], rule: PriceRule): number {
  const shares = menus.filter((menu) => menu.shown && !menu.alcohol).map((menu) => lineKeeps(rule) - keepTarget(menu.price, rule) / menu.linePrice)
  const least = Math.min(...shares)
  return shares.length === 0 || least <= 0 ? 0 : Math.ceil(rule.costLimit / least / 100) * 100
}
/** 届け終えた LINE の注文1件のお金。 */
export interface ProfitOrder {
  id: string
  orderNumber: string
  at: string
  summary: string
  /** 総売上（商品の代金）と、お客さまからいただいた配達料。 */
  items: number
  customerFee: number
  /** 実際にかかった額。配達・決済会社・musubo の記録から。 */
  courierCost: number
  cardFee: number
  musuboFee: number
}
/** 配達の料金のうち、お店が払った分。 */
export const deliveryShare = (order: ProfitOrder) => order.courierCost - order.customerFee
/** 手数料。総売上から引くと純利益になるよう、お客さまからいただいた配達料は先に差し引く。 */
export const orderFees = (order: ProfitOrder) => deliveryShare(order) + order.cardFee + order.musuboFee
/** 純利益。材料費は引いていない。 */
export const orderProfit = (order: ProfitOrder) => order.items - orderFees(order)
type Reply<T> = { success: true; data: T }
const query = (accountId: string) => `?account_id=${encodeURIComponent(accountId)}`

export const lineDeliveryApi = {
  connection: (accountId: string) => fetchApi<Reply<UberDirectConnection>>(`/api/line-delivery/connection${query(accountId)}`),
  connect: (accountId: string, keys: { customerId: string; clientId: string; clientSecret: string }) => fetchApi<Reply<UberDirectConnection>>(`/api/line-delivery/connection${query(accountId)}`, { method: 'PUT', body: JSON.stringify(keys) }),
  disconnect: (accountId: string) => fetchApi<Reply<null>>(`/api/line-delivery/connection${query(accountId)}`, { method: 'DELETE' }),
  settings: (accountId: string) => fetchApi<Reply<LineDeliverySettings>>(`/api/line-delivery/settings${query(accountId)}`),
  /** 1か月分。month は 2026-12 の形。 */
  profit: (accountId: string, month: string) => fetchApi<Reply<{ orders: ProfitOrder[] }>>(`/api/line-delivery/profit${query(accountId)}&month=${encodeURIComponent(month)}`),
  /** 受け付けの状態を変える。minutes は busy なら足す時間、paused なら休む時間（null はあすまで）。 */
  intake: (accountId: string, change: { status: LineIntake['status']; minutes: number | null }) => fetchApi<Reply<LineIntake>>(`/api/line-delivery/intake${query(accountId)}`, { method: 'PUT', body: JSON.stringify(change) }),
  /** 返金。items は料理の並び順の番号。null は配達料も入れた全額。 */
  refund: (accountId: string, orderId: string, change: { items: number[] | null; reason: string }) => fetchApi<Reply<null>>(`/api/line-delivery/orders/${encodeURIComponent(orderId)}/refund${query(accountId)}`, { method: 'POST', body: JSON.stringify(change) }),
  save: (accountId: string, settings: LineDeliverySettings) => fetchApi<Reply<LineDeliverySettings>>(`/api/line-delivery/settings${query(accountId)}`, { method: 'PUT', body: JSON.stringify(settings) }),
}
