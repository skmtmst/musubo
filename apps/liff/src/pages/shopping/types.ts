/** Shopify の商品。値段は税込の円。 */
export interface ShopVariant { id: string; label: string; price: number; compareAt: number | null; available: boolean; left: number | null }
export interface ShopProduct { id: string; name: string; description: string; images: string[]; variants: ShopVariant[]; collection: string }
export interface CartLine { product: ShopProduct; variant: ShopVariant; quantity: number }
export interface Delivery { lastName: string; firstName: string; phone: string; email: string; postalCode: string; prefecture: string; city: string; addressLine1: string; addressLine2: string }
export interface OrderSummary { number: string; lines: CartLine[]; subtotal: number; shipping: number; /** 送り方の名前。別の送り方は支払いの画面で選べる。 */ shippingName: string; total: number }

export const yen = (value: number): string => `${value.toLocaleString('ja-JP')}円`
export const cartCount = (lines: readonly CartLine[]): number => lines.reduce((sum, line) => sum + line.quantity, 0)
export const cartTotal = (lines: readonly CartLine[]): number => lines.reduce((sum, line) => sum + line.quantity * line.variant.price, 0)

export type OrderState = 'awaiting_payment' | 'preparing' | 'partly_shipped' | 'shipped' | 'cancelled' | 'refunded'
/** 注文履歴の1件。状態は開くたびに Shopify から読む。 */
export interface PastOrder { id: string; number: string; date: string; state: OrderState; items: Array<{ name: string; quantity: number; image: string | null }>; total: number; statusUrl: string; trackingUrl: string | null }
