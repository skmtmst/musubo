/** 空きを読んだ後・書く前に、可否に効く内容が変わって止まった印（写し照合・受付の決まり・営業時間の版）。 */
export const RESTAURANT_CHANGE_RETRY = /RESTAURANT_CAPACITY_CHANGED|RESTAURANT_BOOKING_RULES_CHANGED|RESTAURANT_HOURS_CHANGED/;

/**
 * サーバーで1回だけ読み直して判定し直す。まだ空いていればそのまま成立させる。
 * 上限は1回。2回目も同じ照合を通るので、二重予約は今までどおり止まる。止まった理由はそのまま上へ投げる。
 */
export function retryOnceOnRestaurantChange<C>(handler: (c: C) => Promise<Response>): (c: C) => Promise<Response> {
  return async (c: C) => {
    try { return await handler(c); }
    catch (error) { if (!RESTAURANT_CHANGE_RETRY.test(String(error))) throw error; return handler(c); }
  };
}
