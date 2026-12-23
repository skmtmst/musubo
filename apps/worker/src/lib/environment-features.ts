/** Google ビジネスは本番でも利用する。飲食店の試験用スイッチには従わない。 */
export function googleBusinessEnabled(env: { GOOGLE_BUSINESS_ENABLED?: string }): boolean {
  return env.GOOGLE_BUSINESS_ENABLED?.trim().toLowerCase() === 'true';
}

/** 本番では、統括の許可の有無によらず「使い方」で飲食店を選んだアカウントだけに開く。 */
export function restaurantChoiceRequired(env: { DEPLOY_ENV?: string }): boolean {
  return env.DEPLOY_ENV?.trim().toLowerCase() === 'production';
}

const RESTAURANT_ENVIRONMENTS = new Set(['production', 'staging', 'development', 'test']);

/**
 * 飲食店の機能のスイッチ。
 *
 * 本番でも使う。どのアカウントで使えるかは、最初の「使い方」で
 * 飲食店を選んだかどうか（tenant-features.ts）で決まる。
 * 値の欠落や打ち間違いは有効扱いにせず、環境が未指定・不明のときも閉じる。
 */
export function restaurantTestEnabled(env: { RESTAURANT_TEST_ENABLED?: string; DEPLOY_ENV?: string }): boolean {
  const environment = env.DEPLOY_ENV?.trim().toLowerCase();
  if (!environment || !RESTAURANT_ENVIRONMENTS.has(environment)) return false;
  return env.RESTAURANT_TEST_ENABLED?.trim().toLowerCase() === 'true';
}
