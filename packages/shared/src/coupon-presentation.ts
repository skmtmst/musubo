/** Optional presentation values shared by the editor, LINE card and customer view. */
export interface CouponPresentationInput {
  couponType?: unknown;
  discount?: unknown;
  cashback?: unknown;
  startsAt?: unknown;
  endsAt?: unknown;
  conditions?: unknown;
  code?: unknown;
  instructions?: unknown;
  description?: unknown;
  title?: unknown;
  oncePerFriend?: unknown;
  maxUsesPerFriend?: unknown;
}

export type CouponDiscount =
  | { mode: 'none' }
  | { mode: 'amount'; amountYen: number }
  | { mode: 'percent'; percent: number }
  | { mode: 'price'; beforeYen: number; afterYen: number };

export type CouponCashback =
  | { mode: 'none' }
  | { mode: 'amount'; amountYen: number }
  | { mode: 'percent'; percent: number };

/** 'none' は以前の「種類の表示なし」。新しく作るクーポンは残りの5つから選ぶ。 */
export const COUPON_TYPES = ['discount', 'free', 'present', 'cashback', 'other'] as const;
export type CouponType = typeof COUPON_TYPES[number];
export const COUPON_TYPE_LABELS: Record<CouponType, string> = {
  discount: '割引', free: '無料', present: 'プレゼント', cashback: 'キャッシュバック', other: 'その他',
};
export function isCouponType(value: unknown): value is CouponType {
  return typeof value === 'string' && (COUPON_TYPES as readonly string[]).includes(value);
}
/** お客さまの画面を開く行き先。受け取りの記録もこの形からクーポンを読む（migration 803）。 */
export function couponViewUrl(assetId: string): string {
  return `https://liff.line.me/{{liff_id}}/?page=coupons&couponId=${encodeURIComponent(assetId)}`;
}

function text(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function integer(value: unknown, min: number, max: number): boolean {
  return Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
}

/** Missing new values preserve the existing card rather than inventing a discount. */
export function hasCouponPresentation(payload: CouponPresentationInput): boolean {
  return payload.couponType !== undefined || payload.discount !== undefined || payload.cashback !== undefined
    || payload.conditions !== undefined || payload.code !== undefined;
}

export function couponPresentationError(payload: CouponPresentationInput): string | null {
  if (!hasCouponPresentation(payload)) return null;
  if (payload.couponType !== undefined && payload.couponType !== 'none' && !isCouponType(payload.couponType)) {
    return 'クーポンの種類を選び直してください';
  }
  if (payload.title !== undefined && (typeof payload.title !== 'string' || text(payload.title).length > 60)) {
    return 'クーポン名は60文字以内で入力してください';
  }
  if (payload.conditions !== undefined && (typeof payload.conditions !== 'string' || text(payload.conditions).length > 30)) {
    return '利用条件は30文字以内で入力してください';
  }
  if (payload.instructions !== undefined && (typeof payload.instructions !== 'string' || text(payload.instructions).length > 500)) {
    return '利用ガイドは500文字以内で入力してください';
  }
  if (payload.code !== undefined && payload.code !== null) {
    const code = record(payload.code), value = code && text(code.text);
    if (!code || !value || value.length > 100 || /[\u0000-\u001f\u007f]/.test(String(code.text))) {
      return 'クーポンコードは改行なしの100文字以内で入力してください';
    }
  }
  if (payload.discount !== undefined) {
    const discount = record(payload.discount);
    if (!discount || !['none', 'amount', 'percent', 'price'].includes(String(discount.mode))) {
      return '割引の表示方法を選び直してください';
    }
    if (discount.mode !== 'none' && payload.couponType !== 'discount') return '割引の種類を選んでください';
    if (discount.mode === 'amount' && !integer(discount.amountYen, 1, 9_999_999)) return '円引きは1〜9,999,999円の整数で入力してください';
    if (discount.mode === 'percent' && !integer(discount.percent, 1, 99)) return '割引率は1〜99%の整数で入力してください';
    if (discount.mode === 'price' && (!integer(discount.beforeYen, 1, 9_999_999)
      || !integer(discount.afterYen, 0, 9_999_999) || Number(discount.beforeYen) <= Number(discount.afterYen))) {
      return '割引前より低い割引後の金額を0〜9,999,999円の整数で入力してください';
    }
  }
  if (payload.cashback !== undefined) {
    const cashback = record(payload.cashback);
    if (!cashback || !['none', 'amount', 'percent'].includes(String(cashback.mode))) {
      return 'キャッシュバックの表示方法を選び直してください';
    }
    if (cashback.mode !== 'none' && payload.couponType !== 'cashback') return 'キャッシュバックの種類を選んでください';
    if (cashback.mode === 'amount' && !integer(cashback.amountYen, 1, 9_999_999)) return 'キャッシュバックは1〜9,999,999円の整数で入力してください';
    if (cashback.mode === 'percent' && !integer(cashback.percent, 1, 100)) return 'キャッシュバック率は1〜100%の整数で入力してください';
  }
  return null;
}

function dateParts(value: unknown): { y: number; m: number; d: number; time: string } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(text(value));
  if (!match) return null;
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]), time: `${Number(match[4] ?? 0)}:${match[5] ?? '00'}` };
}
/** 入力は日本時間の文字。カードは短く、詳細は年から出す。読めない値は元の文字のまま出す。 */
export function couponPeriodLabels(payload: Pick<CouponPresentationInput, 'startsAt' | 'endsAt'>) {
  const from = dateParts(payload.startsAt), until = dateParts(payload.endsAt);
  const long = (p: { y: number; m: number; d: number; time: string }) => `${p.y}年${p.m}月${p.d}日 ${p.time}`;
  return {
    /** 配信のカード用。曜日を付けて、期限を読み間違えないようにする。 */
    card: until ? `${until.m}/${until.d}（${'日月火水木金土'[new Date(Date.UTC(until.y, until.m - 1, until.d)).getUTCDay()]}）${until.time} まで` : text(payload.endsAt),
    short: until ? `${until.m}/${until.d} ${until.time} まで` : text(payload.endsAt),
    long: from && until ? `${long(from)} 〜 ${long(until)}` : `${text(payload.startsAt)} 〜 ${text(payload.endsAt)}`,
    startShort: from ? `${from.m}/${from.d}` : text(payload.startsAt),
  };
}

/** No persistence or authorization decisions: callers validate before displaying. */
export function couponPresentation(payload: CouponPresentationInput, fallbackName: string) {
  const discount = record(payload.discount), cashback = record(payload.cashback), code = record(payload.code);
  // 作成中の見本は、数が未入力・不正のままでも呼ばれる。数として読めない時は「—」だけを出す。
  const finite = (value: unknown) => Number.isFinite(Number(value)) && value !== null && value !== '';
  const yen = (value: unknown) => Number(value).toLocaleString('ja-JP');
  const EMPTY = '—';
  let benefit = '', beforePrice = '';
  if (payload.couponType === 'discount') {
    if (discount?.mode === 'amount') benefit = finite(discount.amountYen) ? `${yen(discount.amountYen)} 円引き` : EMPTY;
    if (discount?.mode === 'percent') benefit = finite(discount.percent) ? `${Number(discount.percent)}%引き` : EMPTY;
    if (discount?.mode === 'price') {
      beforePrice = finite(discount.beforeYen) ? `${yen(discount.beforeYen)} 円` : '';
      benefit = finite(discount.afterYen) ? `${yen(discount.afterYen)} 円` : EMPTY;
    }
  }
  if (payload.couponType === 'cashback') {
    if (cashback?.mode === 'amount') benefit = finite(cashback.amountYen) ? `${yen(cashback.amountYen)} 円キャッシュバック` : EMPTY;
    if (cashback?.mode === 'percent') benefit = finite(cashback.percent) ? `${Number(cashback.percent)}%キャッシュバック` : EMPTY;
  }
  const period = couponPeriodLabels(payload);
  return {
    title: text(payload.title) || fallbackName || 'クーポン',
    kindLabel: isCouponType(payload.couponType) ? COUPON_TYPE_LABELS[payload.couponType] : '',
    periodShort: period.short, periodCard: period.card, periodLong: period.long,
    countLabel: payload.oncePerFriend === false && payload.maxUsesPerFriend == null ? '期間中は何回でも' : `${Number(payload.maxUsesPerFriend ?? 1)}回のみ使用可能`,
    timezoneNote: '日本時間（UTC+09:00）',
    benefit, beforePrice,
    conditions: text(payload.conditions),
    code: code ? text(code.text) : '',
    instructions: text(payload.instructions) || text(payload.description),
  };
}

export function defaultCouponInstructions(once = true): string {
  return [
    'お会計の際に、この画面をスタッフにご提示ください。',
    once ? '「使用済み」のクーポンは再利用できません。操作前にスタッフへ確認してください。'
      : '有効期間中は何回でも利用できます。ご利用のたびにスタッフへご提示ください。',
    '特典の内容・利用条件は、お店にご確認ください。',
  ].join('\n');
}

export type CustomerCouponState = 'usable' | 'upcoming' | 'used' | 'expired';
/** お客さまの画面に出すクーポン1枚。中身は受け取った時点の写しから作る。 */
export interface CustomerCoupon {
  id: string;
  receiptId: string;
  state: CustomerCouponState;
  title: string;
  kindLabel: string;
  countLabel: string;
  benefit: string;
  beforePrice: string;
  conditions: string;
  code: string;
  instructions: string;
  imageUrl: string;
  periodShort: string;
  periodLong: string;
  startShort: string;
  /** 期限の日までの日数（日本時間の日付で数える）。0 は今日まで。 */
  daysLeft: number;
  usedCount: number;
  /** 何回でも使えるクーポンは null。 */
  remainingUses: number | null;
  lastUsedAt: string | null;
  receivedAt: string;
}
export interface CustomerCouponList { usable: CustomerCoupon[]; past: CustomerCoupon[] }
