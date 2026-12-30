import { fetchApi } from '@/lib/api'

export interface ShoppingConnection {
  /** musubo の Shopify アプリが使える環境か。 */
  ready: boolean
  connected: boolean
  shopName: string | null
  /** つながっているが、今の Shopify の状態を読めない。つなぎ直しと解除だけができる。 */
  unreadable: boolean
  adminUrl: string | null
  /** musubo の利用料を、お店が Shopify で承認したか。まだの間は公開できない。 */
  billingApproved: boolean
  billingUrl: string | null
  /** Shopify に特定商取引法の表示が登録してあるか。無い間は公開できない。 */
  legalNotice: boolean
  published: boolean
  /** 見せる商品。null はすべて。 */
  collectionId: string | null
  collections: Array<{ id: string; name: string; productCount: number }>
}

const path = (accountId: string, tail = '') => `/api/shopping/connection${tail}?account_id=${encodeURIComponent(accountId)}`

export const shoppingApi = {
  connection: (accountId: string) => fetchApi<{ success: true; data: ShoppingConnection }>(path(accountId)),
  /** shop は、Shopify の中の musubo の画面から来た時に、もう決まっているお店。 */
  install: (accountId: string, shop?: string) => fetchApi<{ success: true; data: { installUrl: string } }>(path(accountId, '/install'), { method: 'POST', body: JSON.stringify(shop ? { shop } : {}) }),
  save: (accountId: string, body: { published: boolean; collectionId: string | null }) => fetchApi<{ success: true }>(path(accountId), { method: 'PUT', body: JSON.stringify(body) }),
  disconnect: (accountId: string) => fetchApi<{ success: true }>(path(accountId), { method: 'DELETE' }),
}
