/** 試験用：メールに DKIM 署名（rsa-sha256・relaxed/relaxed）を付け、公開鍵を返す DNS の代わりを作る。 */

function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function relaxedHeader(line: string): string {
  const at = line.indexOf(':');
  return `${line.slice(0, at).trim().toLowerCase()}:${line.slice(at + 1).replace(/\r\n/g, '').replace(/[ \t]+/g, ' ').replace(/^ | $/g, '')}`;
}

function relaxedBody(body: string): string {
  const lines = body.split('\r\n').map((line) => line.replace(/[ \t]+/g, ' ').replace(/ $/, ''));
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.length ? `${lines.join('\r\n')}\r\n` : '';
}

export type DkimTestKey = { privateKey: CryptoKey; publicKeyBase64: string };

export async function createDkimTestKey(): Promise<DkimTestKey> {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  ) as CryptoKeyPair;
  return { privateKey: pair.privateKey, publicKeyBase64: toBase64(await crypto.subtle.exportKey('spki', pair.publicKey) as ArrayBuffer) };
}

/** 見出しの行（`Name: value`）と本文から、署名を先頭に付けた原文を作る。どちらも1バイト1文字で渡す。 */
export async function signDkim(input: {
  headers: string[];
  body: string;
  domain: string;
  selector: string;
  key: DkimTestKey;
  signedHeaders?: string[];
}): Promise<string> {
  const signed = input.signedHeaders ?? ['from', 'date', 'subject', 'message-id'];
  const bodyHash = toBase64(await crypto.subtle.digest('SHA-256', Uint8Array.from(relaxedBody(input.body), (character) => character.charCodeAt(0))));
  const base = `DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=${input.domain}; s=${input.selector}; h=${signed.join(':')}; bh=${bodyHash}; b=`;
  const lines = signed.flatMap((name) => {
    const found = [...input.headers].reverse().find((line) => line.slice(0, line.indexOf(':')).trim().toLowerCase() === name);
    return found ? [`${relaxedHeader(found)}\r\n`] : [];
  });
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', input.key.privateKey, Uint8Array.from(lines.join('') + relaxedHeader(base), (character) => character.charCodeAt(0)));
  return [`${base}${toBase64(signature)}`, ...input.headers, '', input.body].join('\r\n');
}

/** cloudflare-dns.com の JSON 応答の代わり。`selector._domainkey.domain` だけ鍵を返す。 */
export function dkimDnsFetch(records: Record<string, string>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const name = new URL(String(input)).searchParams.get('name') ?? '';
    const key = records[name];
    return new Response(JSON.stringify(key
      ? { Status: 0, Answer: [{ type: 16, data: `"v=DKIM1; k=rsa; p=${key}"` }] }
      : { Status: 3 }), { headers: { 'content-type': 'application/dns-json' } });
  }) as typeof fetch;
}
