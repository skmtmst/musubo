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
export interface LineDeliveryMenu { id: string; name: string; category: string; price: number; alcohol: boolean; shown: boolean }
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
  minimumAmount: number
  feeMode: DeliveryFeeMode
  /** LINE で出す値段を、店の値段より何%高くするか。10円単位に切り上げる。 */
  markupPercent: number
  fee: number
  freeOver: number
  /** Uber Eats で受けた方が手数料の安い注文を受けない。お届け先ごとに最低額を上げる。 */
  beatUberEats: boolean
  /** 比べる相手の Uber Eats の手数料（%・税別）。 */
  uberEatsPercent: number
  /** 運営が決める musubo の利用料（%）。未設定の間は受け付けられない。 */
  ratePercent: number | null
  menus: LineDeliveryMenu[]
}
/** カード決済の手数料（%）。 */
const CARD_PERCENT = 3.6
type FeeRule = Pick<LineDeliverySettings, 'feeMode' | 'fee' | 'freeOver' | 'minimumAmount' | 'beatUberEats' | 'uberEatsPercent' | 'ratePercent'>

/**
 * LINE の手数料の合計が、Uber Eats の手数料と同じになる商品の代金。これより安い注文は Uber Eats の方が安い。
 * お店の負担（配達料の残り）＋カード決済＋musubo の利用料 ＝ 代金 × Uber Eats の手数料（税込）。
 */
export function breakEven(cost: number, customerFee: number, rule: Pick<FeeRule, 'uberEatsPercent' | 'ratePercent'>): number {
  const margin = rule.uberEatsPercent * 1.1 - CARD_PERCENT - (rule.ratePercent ?? 0)
  if (margin <= 0) return Infinity
  return Math.ceil(Math.max(0, cost - customerFee + customerFee * CARD_PERCENT / 100) / margin * 10) * 10
}

/** そのお届け先で、お客さまの配達料・最低額・配達料が0円になる額。Uber の見積もりが出た時に決まる。 */
export function termsFor(cost: number, rule: FeeRule): { fee: number; minimum: number; freeFrom: number | null } {
  const fee = rule.feeMode === 'customer' ? cost : rule.feeMode === 'included' ? 0 : Math.min(rule.fee, cost)
  const floor = (customerFee: number) => rule.beatUberEats ? breakEven(cost, customerFee, rule) : 0
  return { fee, minimum: Math.max(rule.minimumAmount, floor(fee)), freeFrom: rule.feeMode === 'free_over' ? Math.max(rule.freeOver, floor(0)) : null }
}
type Reply<T> = { success: true; data: T }
const query = (accountId: string) => `?account_id=${encodeURIComponent(accountId)}`

export const lineDeliveryApi = {
  connection: (accountId: string) => fetchApi<Reply<UberDirectConnection>>(`/api/line-delivery/connection${query(accountId)}`),
  connect: (accountId: string, keys: { customerId: string; clientId: string; clientSecret: string }) => fetchApi<Reply<UberDirectConnection>>(`/api/line-delivery/connection${query(accountId)}`, { method: 'PUT', body: JSON.stringify(keys) }),
  disconnect: (accountId: string) => fetchApi<Reply<null>>(`/api/line-delivery/connection${query(accountId)}`, { method: 'DELETE' }),
  settings: (accountId: string) => fetchApi<Reply<LineDeliverySettings>>(`/api/line-delivery/settings${query(accountId)}`),
  save: (accountId: string, settings: LineDeliverySettings) => fetchApi<Reply<LineDeliverySettings>>(`/api/line-delivery/settings${query(accountId)}`, { method: 'PUT', body: JSON.stringify(settings) }),
}
