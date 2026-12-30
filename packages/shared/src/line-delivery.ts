/** LINE の中のデリバリーの値段の決まり。画面とサーバーが同じ計算を使う。 */
export const DELIVERY_FEE_MODES = ['included', 'customer', 'fixed', 'free_over'] as const;
export type DeliveryFeeMode = (typeof DELIVERY_FEE_MODES)[number];

/** 単品の分類。お酒を選んだ料理は、デリバリーに出せない。 */
export const MENU_CATEGORIES = ['メイン', '前菜・サラダ', 'ご飯・麺', 'デザート', '飲み物', 'お酒', 'その他'] as const;
export const ALCOHOL_CATEGORY = 'お酒';

export interface DeliveryPriceRule {
  feeMode: DeliveryFeeMode;
  fee: number;
  /** 配達の料金がこの額までの所へ届ける。値段の最低も、この額で計算する。 */
  costLimit: number;
  /** 1品売れた時に、店の値段の何%を純利益として残したいか。 */
  keepPercent: number;
  /** musubo の利用料（%）。未設定の間は 0 として計算し、受け付けは始められない。 */
  ratePercent: number | null;
}

/** カード決済の手数料（%）。 */
const CARD_PERCENT = 3.6;
const keeps = (rule: DeliveryPriceRule) => 1 - (CARD_PERCENT + (rule.ratePercent ?? 0)) / 100;
/** 配達料のうち、お店が払う分。お客さまの配達料にかかるカード決済の手数料も入れる。一番遠い所で数える。 */
const shopShare = (rule: DeliveryPriceRule, fee: number) => rule.costLimit - fee * (1 - CARD_PERCENT / 100);
export const customerDeliveryFee = (rule: DeliveryPriceRule): number => rule.feeMode === 'customer' ? rule.costLimit : rule.feeMode === 'included' ? 0 : Math.min(rule.fee, rule.costLimit);

/** 1品売れた時の、純利益の目標。 */
export const deliveryKeepTarget = (price: number, rule: Pick<DeliveryPriceRule, 'keepPercent'>): number => Math.round(price * rule.keepPercent / 100);
/** 一番遠い所へ1品だけ届けた時の、お店の純利益。材料費は引いていない。 */
export const deliveryNet = (linePrice: number, rule: DeliveryPriceRule): number => Math.floor(linePrice * keeps(rule) - shopShare(rule, customerDeliveryFee(rule)));

/**
 * LINE で出す値段の最低。一番遠い所へ1品だけ届けても、お店が決めた純利益の目標に届く。
 * どの料理もこれを守れば、何品の注文でも目標を下回らない。お客さまの注文に最低額を付けずに済む。
 */
export const deliveryPriceFloor = (price: number, rule: DeliveryPriceRule): number => Math.ceil((deliveryKeepTarget(price, rule) + shopShare(rule, customerDeliveryFee(rule))) / keeps(rule) / 10) * 10;

/** 「○円以上は0円」にできる額の最低。0円の時はお店が配達料を全部払うので、そこでも目標を下回らないようにする。 */
export function deliveryFreeOverFloor(menus: ReadonlyArray<{ price: number; linePrice: number; shown: boolean; alcohol: boolean }>, rule: DeliveryPriceRule): number {
  const shares = menus.filter((menu) => menu.shown && !menu.alcohol).map((menu) => keeps(rule) - deliveryKeepTarget(menu.price, rule) / menu.linePrice);
  const least = Math.min(...shares);
  return shares.length === 0 || least <= 0 ? 0 : Math.ceil(rule.costLimit / least / 100) * 100;
}
