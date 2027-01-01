import type { Env } from '../../worker-env.js';
import type { ShoppingConfig } from './config.js';
import { adminFor, storefrontFor, type ShoppingConnectionRow } from './connection.js';

export interface ShopVariant { id: string; label: string; price: number; compareAt: number | null; available: boolean; left: number | null }
export interface ShopProduct { id: string; name: string; description: string; images: string[]; variants: ShopVariant[]; collection: string }

interface Money { amount: string }
interface RawVariant { id: string; title: string; availableForSale: boolean; price: Money; compareAtPrice: Money | null }
interface RawProduct { id: string; title: string; description: string; images: { nodes: Array<{ url: string }> }; variants: { nodes: RawVariant[] } }

export const money = (value: Money): number => Math.round(Number(value.amount));
export const PRODUCT = 'id title description(truncateAt:2000) images(first:8){nodes{url(transform:{maxWidth:900})}} variants(first:50){nodes{id title availableForSale price{amount} compareAtPrice{amount}}}';
/** お店の外から読む口は、1回に頼める量が決まっている。商品は4つずつに分けて読む。 */
const AT_ONCE = 4;
async function readByIds<T>(env: Env['Bindings'], config: ShoppingConfig, row: ShoppingConnectionRow, ids: readonly string[], fields: string): Promise<Array<T | null>> {
  const groups = Array.from({ length: Math.ceil(ids.length / AT_ONCE) }, (_, index) => ids.slice(index * AT_ONCE, (index + 1) * AT_ONCE));
  const parts = await Promise.all(groups.map((part) => storefrontFor<{ nodes: Array<T | null> }>(env, config, row, `query($ids:[ID!]!){nodes(ids:$ids){${fields}}}`, { ids: part })));
  return parts.flatMap((part) => part.nodes);
}
/** 種類が1つの商品は、Shopify が決まった名前（Default Title）を付ける。お客さまには出さない。 */
const variantLabel = (title: string): string => (title === 'Default Title' ? '' : title);

export function toProduct(raw: RawProduct, left: ReadonlyMap<string, number | null> = new Map(), collection = ''): ShopProduct {
  return {
    id: raw.id, name: raw.title, description: raw.description, collection, images: raw.images.nodes.map((image) => image.url),
    variants: raw.variants.nodes.map((variant) => {
      const price = money(variant.price);
      const before = variant.compareAtPrice ? money(variant.compareAtPrice) : 0;
      return { id: variant.id, label: variantLabel(variant.title), price, compareAt: before > price ? before : null, available: variant.availableForSale, left: left.get(variant.id) ?? null };
    }),
  };
}

const LOW = 3;
/** 残りが少ない物だけ数を返す。読めない時は数を出さないだけで、買い物は止めない。 */
async function lowStock(env: Env['Bindings'], config: ShoppingConfig, row: ShoppingConnectionRow, ids: string[]): Promise<Map<string, number | null>> {
  const result = new Map<string, number | null>();
  try {
    for (let i = 0; i < ids.length; i += 250) {
      const data = await adminFor<{ nodes: Array<{ id: string; inventoryQuantity: number | null; inventoryPolicy: string; inventoryItem: { tracked: boolean } } | null> }>(env, config, row,
        'query($ids:[ID!]!){nodes(ids:$ids){...on ProductVariant{id inventoryQuantity inventoryPolicy inventoryItem{tracked}}}}', { ids: ids.slice(i, i + 250) });
      for (const node of data.nodes) {
        if (node?.inventoryItem.tracked && node.inventoryPolicy === 'DENY' && node.inventoryQuantity !== null && node.inventoryQuantity > 0 && node.inventoryQuantity <= LOW) result.set(node.id, node.inventoryQuantity);
      }
    }
  } catch { return new Map(); }
  return result;
}

export interface CatalogPage { collections: Array<{ id: string; name: string }>; products: ShopProduct[]; next: string | null }
const PAGE = 24;
const CACHE_MS = 60_000;
const cache = new Map<string, { until: number; page: CatalogPage }>();

/** 商品の一覧。1つの種類だけを見せる店では、ほかの種類を頼まれても、その種類だけを返す。 */
export async function readCatalog(env: Env['Bindings'], config: ShoppingConfig, row: ShoppingConnectionRow, input: { collection: string | null; after: string | null }, now = Date.now()): Promise<CatalogPage> {
  const collection = row.collection_id ?? input.collection;
  const key = JSON.stringify([row.id, row.version, collection, input.after]);
  const hit = cache.get(key);
  if (hit && hit.until > now) return hit.page;
  const list = `products(first:${PAGE},after:$after){nodes{id} pageInfo{hasNextPage endCursor}}`;
  interface List { nodes: Array<{ id: string }>; pageInfo: { hasNextPage: boolean; endCursor: string | null } }
  const tabs = row.collection_id || input.after ? '' : ' collections(first:20,sortKey:TITLE){nodes{id title products(first:1){nodes{id}}}}';
  const data = collection
    ? await storefrontFor<{ collection: { products: List } | null; collections?: Tabs }>(env, config, row, `query($id:ID!,$after:String){collection(id:$id){${list}}${tabs}}`, { id: collection, after: input.after })
    : await storefrontFor<{ products: List; collections?: Tabs }>(env, config, row, `query($after:String){${list}${tabs}}`, { after: input.after });
  const products = 'products' in data ? data.products : data.collection?.products;
  const nodes = (await readByIds<RawProduct>(env, config, row, (products?.nodes ?? []).map((item) => item.id), `...on Product{${PRODUCT}}`)).filter((item): item is RawProduct => Boolean(item?.id));
  const left = await lowStock(env, config, row, nodes.flatMap((item) => item.variants.nodes.map((variant) => variant.id)));
  const page: CatalogPage = {
    collections: (data.collections?.nodes ?? []).filter((item) => item.products.nodes.length).map((item) => ({ id: item.id, name: item.title })),
    products: nodes.map((item) => toProduct(item, left)),
    next: products?.pageInfo.hasNextPage ? products.pageInfo.endCursor : null,
  };
  if (cache.size >= 200) cache.clear();
  cache.set(key, { until: now + CACHE_MS, page });
  return page;
}
interface Tabs { nodes: Array<{ id: string; title: string; products: { nodes: Array<{ id: string }> } }> }

export interface CartLine { product: ShopProduct; variant: ShopVariant; quantity: number }
export interface CartItem { v: string; q: number }

/** カートの中の商品を、今の値段と在庫で読む。もう売っていない物は落とす。 */
export async function readCartLines(env: Env['Bindings'], config: ShoppingConfig, row: ShoppingConnectionRow, items: readonly CartItem[]): Promise<CartLine[]> {
  if (!items.length) return [];
  const ids = items.map((item) => item.v);
  const [found, left] = await Promise.all([
    readByIds<{ id: string; product: RawProduct }>(env, config, row, ids, `...on ProductVariant{id product{${PRODUCT}}}`),
    lowStock(env, config, row, ids),
  ]);
  return items.flatMap((item) => {
    const node = found.find((entry) => entry?.id === item.v);
    const product = node ? toProduct(node.product, left) : null;
    const variant = product?.variants.find((entry) => entry.id === item.v);
    return product && variant ? [{ product, variant, quantity: item.q }] : [];
  });
}
