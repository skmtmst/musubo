async function hmac(secret: string, data: BufferSource): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
}

function same(left: string, right: string): boolean {
  let difference = left.length ^ right.length;
  for (let i = 0; i < left.length; i++) difference |= left.charCodeAt(i) ^ (right.charCodeAt(i) || 0);
  return difference === 0;
}

/** Shopify が付けた URL の署名。hmac を除き、名前の順に並べて確かめる。 */
export async function validShopifyQuery(params: URLSearchParams, secret: string): Promise<boolean> {
  const given = params.get('hmac') ?? '';
  const message = [...params].filter(([name]) => name !== 'hmac').sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, value]) => `${name}=${value}`).join('&');
  const digest = await hmac(secret, new TextEncoder().encode(message));
  return same(Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join(''), given);
}

/** お店の管理画面から来た事の証明。中の画面で確かめたお店だけに出し、30分だけ使える。 */
export async function shopProof(shop: string, secret: string, now: number): Promise<string> {
  const body = `${shop}~${Math.floor(now / 1000) + 1800}`;
  return `${body}~${Array.from(await hmac(secret, new TextEncoder().encode(`musubo-link:${body}`)), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}
export async function shopOfProof(proof: string, secret: string, now: number): Promise<string | null> {
  const [shop = '', expires = ''] = proof.split('~');
  return Number(expires) > now / 1000 && same(await shopProof(shop, secret, (Number(expires) - 1800) * 1000), proof) ? shop : null;
}

/** 管理画面の中の画面が送ってくる印（JWT）の署名。 */
export async function validHs256(message: string, signature: string, secret: string): Promise<boolean> {
  const digest = btoa(String.fromCharCode(...await hmac(secret, new TextEncoder().encode(message))));
  return same(digest.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), signature);
}

/** Shopify からの合図の署名。受け取ったままの本文で確かめる。 */
export async function validShopifyWebhook(body: Uint8Array<ArrayBuffer>, signature: string, secret: string): Promise<boolean> {
  return same(btoa(String.fromCharCode(...await hmac(secret, body))), signature);
}
