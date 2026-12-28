const KEY = '_musubo_return';
const LIFF = /^https:\/\/liff\.line\.me\/[0-9]+-[0-9A-Za-z]+\/\?page=shopping&paid=[0-9a-f]{32}$/;

/** カートに付けた行き先を読む。LINE のショッピング以外の行き先は使わない。 */
export function returnUrl(attributes) {
  const value = attributes.find((item) => item.key === KEY)?.value;
  return value && LIFF.test(value) ? value : null;
}
