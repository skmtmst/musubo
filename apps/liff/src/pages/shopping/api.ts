import { getData, post, unwrapSuccessData } from '../../lib/api.js';
import type { CartLine, Delivery, OrderQuote, PastOrder, PlacedOrder, ShopProduct } from './types.js';

export interface Catalog { storeName: string; taxesIncluded: boolean; collections: Array<{ id: string; name: string }>; products: ShopProduct[]; next: string | null }
export interface CartState { lines: CartLine[]; delivery: Delivery | null }

const BASE = '/api/liff/shopping';
const send = async <T>(path: string, body: unknown): Promise<T> => unwrapSuccessData<T>(await post<unknown>(`${BASE}/${path}`, body), path);

/** LINE の中のショッピングの口。商品と注文の中身は、いつもサーバーが Shopify から読み直して返す。 */
export const shoppingApi = {
  catalog: (collection: string, after: string | null): Promise<Catalog> => getData(`${BASE}/catalog?${new URLSearchParams({ ...(collection ? { collection } : {}), ...(after ? { after } : {}) })}`),
  cart: (): Promise<CartState> => getData(`${BASE}/cart`),
  setCart: (variantId: string, quantity: number, add: boolean): Promise<{ lines: CartLine[] }> => send('cart', { variantId, quantity, add }),
  quote: (delivery: Delivery, remember?: boolean): Promise<OrderQuote> => send('quote', { delivery, remember }),
  checkout: (delivery: Delivery, total: number): Promise<{ checkoutUrl: string; attempt: string }> => send('checkout', { delivery, total }),
  result: (attempt: string): Promise<PlacedOrder | null> => getData(`${BASE}/result?attempt=${encodeURIComponent(attempt)}`),
  orders: (): Promise<{ storeName: string; orders: PastOrder[] }> => getData(`${BASE}/orders`),
};
