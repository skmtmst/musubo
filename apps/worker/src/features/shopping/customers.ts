import { decryptCredential, encryptCredential } from '@line-crm/db';
import type { Env } from '../../worker-env.js';
import type { CartItem } from './catalog.js';
import { ShoppingError } from './config.js';
import { iso } from './connection.js';

export interface ShoppingCustomer { ref: string; connection_id: string; friend_id: string; cart_json: string; cart_version: number; delivery_encrypted: string | null; attempt: string | null }
export interface Delivery { lastName: string; firstName: string; phone: string; email: string; postalCode: string; prefecture: string; city: string; addressLine1: string; addressLine2: string }

const LIMITS: Record<keyof Delivery, [max: number, required: boolean]> = {
  lastName: [50, true], firstName: [50, true], phone: [20, true], email: [254, true], postalCode: [8, true], prefecture: [10, true], city: [100, true], addressLine1: [200, true], addressLine2: [200, false],
};
const PREFECTURES = '北海道 青森県 岩手県 宮城県 秋田県 山形県 福島県 茨城県 栃木県 群馬県 埼玉県 千葉県 東京都 神奈川県 新潟県 富山県 石川県 福井県 山梨県 長野県 岐阜県 静岡県 愛知県 三重県 滋賀県 京都府 大阪府 兵庫県 奈良県 和歌山県 鳥取県 島根県 岡山県 広島県 山口県 徳島県 香川県 愛媛県 高知県 福岡県 佐賀県 長崎県 熊本県 大分県 宮崎県 鹿児島県 沖縄県'.split(' ');
/** Shopify は都道府県を JP-01〜JP-47 で受ける。 */
export const prefectureCode = (name: string): string => `JP-${String(PREFECTURES.indexOf(name) + 1).padStart(2, '0')}`;

export function readDelivery(value: unknown): Delivery {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const result = {} as Delivery;
  for (const [name, [max, required]] of Object.entries(LIMITS) as Array<[keyof Delivery, [number, boolean]]>) {
    const text = typeof input[name] === 'string' ? (input[name] as string).trim() : '';
    if (text.length > max || (required && !text)) throw new ShoppingError('invalid_delivery', 400);
    result[name] = text;
  }
  result.postalCode = result.postalCode.replace(/[^0-9]/g, '');
  result.phone = result.phone.replace(/[^0-9]/g, '');
  if (!/^\d{7}$/.test(result.postalCode) || !/^0\d{9,10}$/.test(result.phone) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email) || !PREFECTURES.includes(result.prefecture)) throw new ShoppingError('invalid_delivery', 400);
  return result;
}

const FIND = 'SELECT * FROM shopping_customers WHERE connection_id=? AND friend_id=?';
/** 目印は推測できない文字だけ。LINE の番号や名前を Shopify へ渡さない。 */
export async function openCustomer(db: D1Database, connectionId: string, friendId: string, now: number): Promise<ShoppingCustomer> {
  const find = () => db.prepare(FIND).bind(connectionId, friendId).first<ShoppingCustomer>();
  const current = await find();
  if (current) return current;
  await db.prepare('INSERT OR IGNORE INTO shopping_customers(ref,connection_id,friend_id,created_at,updated_at) VALUES(?,?,?,?,?)')
    .bind(crypto.randomUUID().replace(/-/g, ''), connectionId, friendId, iso(now), iso(now)).run();
  const created = await find();
  if (!created) throw new ShoppingError('customer_unavailable');
  return created;
}

export const cartOf = (customer: ShoppingCustomer): CartItem[] => JSON.parse(customer.cart_json) as CartItem[];
const MAX_LINES = 30;
export const MAX_QUANTITY = 99;

/** 1つの商品の数を決める（0 で外す）。add は今の数に足す。二重に押しても、片方だけが勝つ。 */
export async function setCartItem(db: D1Database, customer: ShoppingCustomer, variantId: string, quantity: number, add: boolean, now: number): Promise<CartItem[]> {
  const items = cartOf(customer);
  const index = items.findIndex((item) => item.v === variantId);
  const next = Math.min(MAX_QUANTITY, quantity + (add ? items[index]?.q ?? 0 : 0));
  if (index >= 0 && next <= 0) items.splice(index, 1);
  else if (index >= 0) items[index]!.q = next;
  else if (next > 0) items.push({ v: variantId, q: next });
  if (items.length > MAX_LINES) throw new ShoppingError('cart_full', 400);
  const saved = await db.prepare('UPDATE shopping_customers SET cart_json=?,cart_version=cart_version+1,updated_at=? WHERE ref=? AND cart_version=?').bind(JSON.stringify(items), iso(now), customer.ref, customer.cart_version).run();
  if (!saved.meta.changes) throw new ShoppingError('cart_changed', 409);
  return items;
}

export async function savedDelivery(env: Env['Bindings'], customer: ShoppingCustomer): Promise<Delivery | null> {
  if (!customer.delivery_encrypted) return null;
  try { return JSON.parse(await decryptCredential(customer.delivery_encrypted, env.LINE_CREDENTIAL_ENCRYPTION_KEY)) as Delivery; } catch { return null; }
}

/** 「次回から入力を省く」を選んだ人だけ、暗号にして残す。外して進んだ時は消す。 */
export async function keepDelivery(env: Env['Bindings'], ref: string, delivery: Delivery | null, now: number): Promise<void> {
  const sealed = delivery ? await encryptCredential(JSON.stringify(delivery), env.LINE_CREDENTIAL_ENCRYPTION_KEY) : null;
  await env.DB.prepare('UPDATE shopping_customers SET delivery_encrypted=?,updated_at=? WHERE ref=?').bind(sealed, iso(now), ref).run();
}
