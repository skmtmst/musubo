import type { Env } from '../../worker-env.js';

export const SHOPIFY_API_VERSION = '2026-10';
export const SHOPIFY_CALLBACK = '/api/shopping/callback';
/** 商品・注文・発送・お店の表示を読むための許可。お店の中身への書き込みは求めない。unauthenticated_ は、公開前で閉じているお店の商品とカートを扱うため。 */
export const SHOPIFY_SCOPES = ['read_products', 'read_orders', 'read_fulfillments', 'read_legal_policies',
  'unauthenticated_read_product_listings', 'unauthenticated_read_checkouts', 'unauthenticated_write_checkouts'] as const;

export class ShoppingError extends Error {
  constructor(public code: string, public status: 400 | 401 | 403 | 404 | 409 | 410 | 429 | 503 = 503) { super(code); }
}

export interface ShoppingConfig {
  clientId: string;
  clientSecret: string;
  installUrl: string;
  callbackUrl: string;
  adminUrl: string;
  /** 売れた商品の代金にかける率（%）と、30日ごとの上限（円）。 */
  feePercent: number;
  feeCap: number;
  /** 試験の請求か。本番の請求にする時だけ false を書く。 */
  feeTest: boolean;
}

/** 設定がそろっていない環境では null。画面は「準備中」にして、つなぐボタンを出さない。 */
export function shoppingConfig(env: Env['Bindings']): ShoppingConfig | null {
  const feePercent = Number(env.SHOPIFY_FEE_PERCENT);
  const feeCap = Number(env.SHOPIFY_FEE_CAP_JPY);
  if (!env.SHOPIFY_CLIENT_ID || !env.SHOPIFY_CLIENT_SECRET || !env.SHOPIFY_INSTALL_URL || !env.WORKER_URL || !env.ADMIN_PUBLIC_URL || !env.LINE_CREDENTIAL_ENCRYPTION_KEY) return null;
  if (!(feePercent > 0 && feePercent < 100) || !(Number.isInteger(feeCap) && feeCap > 0)) return null;
  let install: URL;
  try { install = new URL(env.SHOPIFY_INSTALL_URL); } catch { return null; }
  if (install.protocol !== 'https:' || !/^(?:admin|apps)\.shopify\.com$/.test(install.host)) return null;
  return {
    clientId: env.SHOPIFY_CLIENT_ID, clientSecret: env.SHOPIFY_CLIENT_SECRET, installUrl: install.href,
    callbackUrl: `${env.WORKER_URL.replace(/\/+$/, '')}${SHOPIFY_CALLBACK}`,
    adminUrl: env.ADMIN_PUBLIC_URL.trim().replace(/\/+$/, ''),
    feePercent, feeCap, feeTest: env.SHOPIFY_FEE_TEST !== 'false',
  };
}

export const isShopDomain = (value: string): boolean => /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(value) && value.length <= 100;
