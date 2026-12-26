import type { Delivery } from './types.js';

export const EMPTY_DELIVERY: Delivery = { lastName: '', firstName: '', phone: '', email: '', postalCode: '', prefecture: '', city: '', addressLine1: '', addressLine2: '' };
const NAMES: Partial<Record<keyof Delivery, string>> = { lastName: '姓', firstName: '名', postalCode: '郵便番号', prefecture: '都道府県', city: '市区町村', addressLine1: '番地', phone: '電話番号', email: 'メールアドレス' };
const digits = (value: string): string => value.normalize('NFKC').replace(/[^0-9]/g, '');

/** 全角や余分な空白をそろえる。サーバーと同じ形にしてから確かめる。 */
export const tidyDelivery = (value: Delivery): Delivery => ({
  ...(Object.fromEntries(Object.entries(value).map(([key, text]) => [key, text.trim()])) as unknown as Delivery),
  postalCode: digits(value.postalCode).replace(/^(\d{3})(\d{4})$/, '$1-$2'), phone: value.phone.normalize('NFKC').trim(), email: value.email.normalize('NFKC').trim(),
});

export function deliveryErrors(value: Delivery): Partial<Record<keyof Delivery, string>> {
  const errors: Partial<Record<keyof Delivery, string>> = {};
  for (const [key, label] of Object.entries(NAMES) as Array<[keyof Delivery, string]>) if (!value[key].trim()) errors[key] = `${label}を入れてください`;
  if (!errors.postalCode && digits(value.postalCode).length !== 7) errors.postalCode = '郵便番号は 123-4567 のように入れてください';
  if (!errors.phone && !/^0\d{9,10}$/.test(digits(value.phone))) errors.phone = '電話番号は 090-1234-5678 のように入れてください';
  if (!errors.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email.trim())) errors.email = 'メールアドレスを確かめてください';
  return errors;
}

/** 支払いの画面へ行って戻るまでの間だけ、このスマホの中に置く。LIFF を閉じると消える。 */
export interface PayTrip { attempt: string; delivery: Delivery; total: number }
const KEY = 'musubo-shopping-pay';
export const payTrip = {
  read(): PayTrip | null { try { return JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as PayTrip | null; } catch { return null; } },
  write(trip: PayTrip): void { try { sessionStorage.setItem(KEY, JSON.stringify(trip)); } catch { /* 置けなくても、支払いと知らせは進む。 */ } },
  clear(): void { try { sessionStorage.removeItem(KEY); } catch { /* 読めない所には残っていない。 */ } },
};
