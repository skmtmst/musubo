import { boundedHttpRequest } from '../../lib/external-call/bounded-http.js';
import type { FetchLike } from '../../services/uber-eats.js';

export interface UberDirectKeys { customerId: string; clientId: string; clientSecret: string }
/** keys＝鍵が違う、customer＝Customer ID が違う・使えない、unavailable＝いまは確かめられない。 */
export type UberDirectCheck = { ok: true; testMode: boolean } | { ok: false; reason: 'keys' | 'customer' | 'unavailable' };

const TOKEN_URL = 'https://auth.uber.com/oauth/v2/token';
const API = 'https://api.uber.com/v1/customers';
const LIMITS = { timeoutMs: 8_000, maxResponseBytes: 256 * 1024 };

/** 3つの値で本当に使えるかを、注文や請求の出ない読み取りだけで確かめる。相手の本文は外へ出さない。 */
export async function checkUberDirect(keys: UberDirectKeys, fetch?: FetchLike): Promise<UberDirectCheck> {
  try {
    const signIn = await boundedHttpRequest(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: keys.clientId, client_secret: keys.clientSecret, grant_type: 'client_credentials', scope: 'eats.deliveries' }).toString(),
    }, { ...LIMITS, fetch: fetch as never });
    if (signIn.status === 400 || signIn.status === 401 || signIn.status === 403) return { ok: false, reason: 'keys' };
    if (!signIn.ok) return { ok: false, reason: 'unavailable' };
    const token = (await signIn.json() as { access_token?: unknown }).access_token;
    if (typeof token !== 'string' || !token) return { ok: false, reason: 'unavailable' };
    const list = await boundedHttpRequest(`${API}/${encodeURIComponent(keys.customerId)}/deliveries?limit=1`, { headers: { Authorization: `Bearer ${token}` } }, { ...LIMITS, fetch: fetch as never });
    if ([400, 401, 403, 404].includes(list.status)) return { ok: false, reason: 'customer' };
    if (!list.ok) return { ok: false, reason: 'unavailable' };
    const body = await list.json() as { data?: Array<{ live_mode?: unknown }> };
    // 配達の記録が1件も無い間は、試験の鍵かどうかを決められない。分かった時だけ「試験モード」と出す。
    return { ok: true, testMode: Array.isArray(body.data) && body.data[0]?.live_mode === false };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}
