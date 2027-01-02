import { boundedHttpRequest } from '../../lib/external-call/bounded-http.js';
import { SHOPIFY_API_VERSION, ShoppingError } from './config.js';

const LIMITS = { timeoutMs: 10_000, maxResponseBytes: 4 * 1024 * 1024 };

type ReplyError = { message?: string; extensions?: { code?: string } };
type Reply = { data?: unknown; errors?: string | ReplyError[]; incremental?: Array<{ path?: Array<string | number>; data?: Record<string, unknown> | null; errors?: ReplyError[] }> };
/** 後から届く分（@defer）は、いくつかの塊に分かれて来る。1つの返事にまとめる。 */
async function readReply(response: Response): Promise<Reply | null> {
  const boundary = /^multipart\/mixed;.*boundary="?([^";]+)"?/i.exec(response.headers.get('Content-Type') ?? '')?.[1];
  if (!boundary) return await response.json().catch(() => null) as Reply | null;
  let whole: Reply | null = null;
  const errors: ReplyError[] = [];
  for (const part of (await response.text()).split(`--${boundary}`)) {
    const start = part.indexOf('{');
    if (start < 0) continue;
    let piece: Reply;
    try { piece = JSON.parse(part.slice(start)) as Reply; } catch { return null; }
    if (!whole) whole = piece;
    if (Array.isArray(piece.errors)) errors.push(...piece.errors);
    for (const { path, data, errors: failed } of piece.incremental ?? []) {
      errors.push(...failed ?? []);
      const target = (path ?? []).reduce<unknown>((node, key) => (node as Record<string | number, unknown> | null | undefined)?.[key], whole.data);
      if (target && typeof target === 'object' && data) Object.assign(target, data);
    }
  }
  return whole && (errors.length ? { ...whole, errors } : whole);
}

async function graphql<T>(url: string, headers: Record<string, string>, query: string, variables: Record<string, unknown>): Promise<T> {
  let response: Response;
  try {
    response = await boundedHttpRequest(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers }, body: JSON.stringify({ query, variables }),
    }, LIMITS);
  } catch { throw new ShoppingError('shopify_unreachable'); }
  if (response.status === 429) throw new ShoppingError('shopify_busy');
  const body = await readReply(response);
  const errors = Array.isArray(body?.errors) ? body.errors : [{ message: String(body?.errors ?? '') }] as Array<{ message?: string; extensions?: { code?: string } }>;
  if (errors.some((error) => /channel is locked/i.test(error.message ?? ''))) throw new ShoppingError('store_locked');
  if (response.status === 401 || response.status === 403) throw new ShoppingError('shopify_denied');
  // お店の側の文は、お客さまの情報が混ざるかもしれないので外へ出さない。
  if (errors.some((error) => error.extensions?.code === 'THROTTLED')) throw new ShoppingError('shopify_busy');
  if (!response.ok || !body?.data) throw new ShoppingError('shopify_failed');
  return body.data as T;
}

/** お店が渡した鍵で読む口（注文・お店の表示・利用料）。 */
export const shopifyAdmin = <T>(shop: string, token: string, query: string, variables: Record<string, unknown> = {}): Promise<T> =>
  graphql<T>(`https://${shop}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, { 'X-Shopify-Access-Token': token }, query, variables);

/** お店のサイトと同じ範囲だけが見える口（商品・カート）。公開しているお店は鍵がいらない。 */
export const shopifyStorefront = <T>(shop: string, query: string, variables: Record<string, unknown> = {}, token: string | null = null): Promise<T> =>
  graphql<T>(`https://${shop}/api/${SHOPIFY_API_VERSION}/graphql.json`, token ? { 'X-Shopify-Storefront-Access-Token': token } : {}, query, variables);

export interface ShopifyTokens { accessToken: string; expiresIn: number; refreshToken: string }

/** 鍵を受け取る・新しくする。中身は記録に残さない。 */
export async function requestShopifyTokens(shop: string, fields: Record<string, string>): Promise<ShopifyTokens> {
  let response: Response;
  try {
    response = await boundedHttpRequest(`https://${shop}/admin/oauth/access_token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(fields).toString(),
    }, { timeoutMs: 10_000, maxResponseBytes: 64 * 1024 });
  } catch { throw new ShoppingError('shopify_unreachable'); }
  if (response.status >= 400 && response.status < 500 && response.status !== 429) throw new ShoppingError('shopify_denied');
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok || typeof body?.access_token !== 'string' || typeof body.refresh_token !== 'string' || !(Number(body.expires_in) > 0)) throw new ShoppingError('shopify_failed');
  return { accessToken: body.access_token, refreshToken: body.refresh_token, expiresIn: Number(body.expires_in) };
}
