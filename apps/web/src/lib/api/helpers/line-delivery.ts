import type { DeliveryFeeMode } from '@line-crm/shared'
import { fetchApi } from '@/lib/api/transport/request'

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
  /** ほかの配達サービスの受注も、この画面で使っている店。 */
  otherServices: boolean
}
export type { DeliveryFeeMode }
/** 料理に足せる物（大盛りなど）。値段は LINE の値段に足す。 */
export interface LineMenuOption { id: string; name: string; price: number; soldOut: boolean }
/** メニュー管理の単品。名前・写真・説明・分類・店の値段はメニュー管理が持ち、ここは LINE の値段と出すかだけを持つ。 */
export interface LineDeliveryMenu { id: string; name: string; /** 分類。まだ選んでいない料理は null。 */ category: string | null; /** 店の値段。 */ price: number; /** LINE で出す値段。 */ linePrice: number; alcohol: boolean; shown: boolean; /** きょうだけの売り切れ。翌日に自動で戻る。 */ soldOut: boolean; options: LineMenuOption[] }
export interface LineDeliverySettings {
  /** 見ていた時の版。ほかの人が先に保存していたら、サーバーが断る。 */
  version: number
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
export { customerDeliveryFee as customerFee, deliveryKeepTarget as keepTarget, deliveryNet as lineNet, deliveryPriceFloor as priceFloor, deliveryFreeOverFloor as freeOverFloor } from '@line-crm/shared'
type Reply<T> = { success: true; data: T }
const query = (accountId: string) => `?account_id=${encodeURIComponent(accountId)}`

export const lineDeliveryApi = {
  connection: (accountId: string) => fetchApi<Reply<UberDirectConnection>>(`/api/restaurant-test/delivery/line/connection${query(accountId)}`),
  connect: (accountId: string, keys: { customerId: string; clientId: string; clientSecret: string }) => fetchApi<Reply<UberDirectConnection>>(`/api/restaurant-test/delivery/line/connection${query(accountId)}`, { method: 'PUT', body: JSON.stringify(keys) }),
  disconnect: (accountId: string) => fetchApi<Reply<null>>(`/api/restaurant-test/delivery/line/connection${query(accountId)}`, { method: 'DELETE' }),
  settings: (accountId: string) => fetchApi<Reply<LineDeliverySettings>>(`/api/restaurant-test/delivery/line/settings${query(accountId)}`),
  save: (accountId: string, settings: LineDeliverySettings) => fetchApi<Reply<LineDeliverySettings>>(`/api/restaurant-test/delivery/line/settings${query(accountId)}`, { method: 'PUT', body: JSON.stringify(settings) }),
}
