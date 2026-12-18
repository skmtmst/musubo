import { tracedFetch } from '@line-crm/shared/server';

/**
 * LINE の ID トークンを確かめる（https://api.line.me/oauth2/v2.1/verify）。
 *
 * お客さまの画面（LIFF）は1回の操作で API を何本も呼ぶので、そのたびに LINE へ問い合わせると遅い。
 * 確かめ済みのトークンは、有効期限まで（最長10分）この Worker の中だけで覚える。
 * - トークンそのものは持たず、チャネル ID と合わせたハッシュで引く
 * - LINE が断ったトークン・通信に失敗したトークンは覚えない
 * - 期限は覚えた分も毎回確かめる。友だちかどうかなどの確認は呼ぶ側で毎回する
 */
export type VerifiedIdToken = { sub: string; aud: string; exp: number; name?: string; picture?: string; email?: string };

const LIMIT = 500;
const MAX_SECONDS = 10 * 60;
const remembered = new Map<string, VerifiedIdToken>();

async function keyOf(token: string, channelId: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${channelId}\n${token}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function remember(key: string, value: VerifiedIdToken): void {
  if (remembered.size >= LIMIT) {
    const oldest = remembered.keys().next().value;
    if (oldest !== undefined) remembered.delete(oldest);
  }
  remembered.set(key, { ...value, exp: Math.min(value.exp, Math.floor(Date.now() / 1000) + MAX_SECONDS) });
}

/** 確かめられたら中身を、だめなら null を返す。aud がチャネル ID と違う・期限切れも null。 */
export async function verifyLineIdToken(
  token: string,
  channelId: string,
  options: { timeoutMs?: number } = {},
): Promise<VerifiedIdToken | null> {
  if (!token || !channelId) return null;
  const now = Date.now() / 1000;
  const key = await keyOf(token, channelId);
  const hit = remembered.get(key);
  if (hit) {
    if (hit.exp > now) return hit;
    remembered.delete(key);
  }
  let body: Partial<VerifiedIdToken>;
  try {
    const response = await tracedFetch('https://api.line.me/oauth2/v2.1/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id_token: token, client_id: channelId }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      // workerd は error を受け付けない。転送は追わず、下の ok で拒否する。
      redirect: 'manual',
    });
    if (!response.ok) return null;
    body = await response.json() as Partial<VerifiedIdToken>;
  } catch {
    return null;
  }
  // LINE の verify は aud と期限も確かめて断る。返ってきた値が食い違うときも念のため断る。
  if (typeof body.sub !== 'string' || !body.sub) return null;
  if (body.aud !== undefined && body.aud !== channelId) return null;
  if (body.exp !== undefined && (typeof body.exp !== 'number' || body.exp <= now)) return null;
  const verified: VerifiedIdToken = {
    sub: body.sub, aud: body.aud ?? channelId, exp: body.exp ?? now + MAX_SECONDS,
    ...(typeof body.name === 'string' ? { name: body.name } : {}),
    ...(typeof body.picture === 'string' ? { picture: body.picture } : {}),
    ...(typeof body.email === 'string' ? { email: body.email } : {}),
  };
  remember(key, verified);
  return verified;
}

/** テスト用：覚えた本人確認を消す。 */
export function resetLineIdTokenCacheForTest(): void {
  remembered.clear();
}
