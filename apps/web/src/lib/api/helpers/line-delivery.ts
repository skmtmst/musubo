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
export type DeliveryFeeMode = 'customer' | 'fixed' | 'free_over'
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
  fee: number
  freeOver: number
  /** Uber の配達料がこの額をこえるお届け先には出さない。お店の負担と、届ける広さを1つの数で決める。 */
  costLimit: number
  /** 運営が決める musubo の利用料（%）。未設定の間は受け付けられない。 */
  ratePercent: number | null
  menus: LineDeliveryMenu[]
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
