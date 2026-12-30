/**
 * 受け取ったメールの DKIM 署名を確かめる（RFC 6376 の rsa-sha256 だけ）。
 *
 * 予約サイトのメールは配送会社（SendGrid・Amazon SES など）経由で届き、配送用の差出人
 * （エンベロープ）がサイトのドメインにならないことがある。表の差出人（From）で媒体を見分けるときは、
 * その差出人のドメインで署名が合格したことを先に確かめる（From は送る人が自由に書けるため）。
 * 公開鍵は DNS over HTTPS で引く。確かめられないときは「合格しない」として扱う。
 */

/** 原文は1バイト1文字で読む（latin1）。ハッシュは元のバイト列に戻してから取る。 */
function latin1Bytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i) & 0xff;
  return bytes;
}

type HeaderField = { name: string; raw: string };

export type DkimResult = { pass: true; domain: string } | { pass: false; reason: string };

/** 原文を見出しと本文に分け、見出しは折り返しを保ったまま1つずつ取り出す。改行は CRLF にそろえる。 */
function splitMessage(raw: string): { headers: HeaderField[]; body: string } {
  const text = raw.replace(/\r?\n/g, '\r\n');
  const end = text.indexOf('\r\n\r\n');
  const head = end === -1 ? text : text.slice(0, end);
  const body = end === -1 ? '' : text.slice(end + 4);
  const headers: HeaderField[] = [];
  for (const line of head.split('\r\n')) {
    if (/^[ \t]/.test(line) && headers.length) {
      headers[headers.length - 1].raw += `\r\n${line}`;
    } else if (line.includes(':')) {
      headers.push({ name: line.slice(0, line.indexOf(':')).trim().toLowerCase(), raw: line });
    }
  }
  return { headers, body };
}

function parseTags(value: string): Map<string, string> {
  const tags = new Map<string, string>();
  for (const part of value.split(';')) {
    const at = part.indexOf('=');
    if (at === -1) continue;
    tags.set(part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).replace(/[ \t\r\n]+/g, '').trim());
  }
  return tags;
}

function canonicalHeader(raw: string, mode: string): string {
  if (mode === 'simple') return raw;
  const at = raw.indexOf(':');
  const name = raw.slice(0, at).trim().toLowerCase();
  // 外すのは空白とタブだけ。trim() は日本語の文字の最後の1バイト（0xA0 など）まで削ってしまう。
  const value = raw.slice(at + 1).replace(/\r\n/g, '').replace(/[ \t]+/g, ' ').replace(/^ | $/g, '');
  return `${name}:${value}`;
}

function canonicalBody(body: string, mode: string): string {
  let lines = body.split('\r\n');
  if (mode === 'relaxed') lines = lines.map((line) => line.replace(/[ \t]+/g, ' ').replace(/ $/, ''));
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (!lines.length) return mode === 'relaxed' ? '' : '\r\n';
  return `${lines.join('\r\n')}\r\n`;
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function sha256Base64(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', latin1Bytes(text)));
  let binary = '';
  for (const byte of digest) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** `selector._domainkey.domain` の TXT から公開鍵（p=）を引く。 */
export async function fetchDkimKey(selector: string, domain: string, fetcher: typeof fetch = fetch): Promise<string | null> {
  const name = `${selector}._domainkey.${domain}`;
  const response = await fetcher(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=TXT`, {
    headers: { accept: 'application/dns-json' },
  });
  if (!response.ok) return null;
  const json = await response.json() as { Status?: number; Answer?: Array<{ type?: number; data?: string }> };
  if (json.Status !== 0) return null;
  for (const answer of json.Answer ?? []) {
    if (answer.type !== 16 || typeof answer.data !== 'string') continue;
    const txt = answer.data.match(/"([^"]*)"/g)?.map((piece) => piece.slice(1, -1)).join('') ?? answer.data;
    const tags = parseTags(txt);
    const key = tags.get('p');
    if (key && (tags.get('k') ?? 'rsa') === 'rsa') return key;
  }
  return null;
}

/** 署名のドメインが表の差出人のドメインと同じか、その親ドメインか。 */
export function dkimDomainCovers(signingDomain: string, fromDomain: string): boolean {
  const d = signingDomain.toLowerCase().replace(/\.$/, '');
  const f = fromDomain.toLowerCase().replace(/\.$/, '');
  return Boolean(d) && d.includes('.') && (f === d || f.endsWith(`.${d}`));
}

/**
 * 原文（latin1 で読んだ文字列）の DKIM 署名のうち、`fromDomain` を受け持つ署名が1つでも合格すれば pass。
 * rsa-sha256 以外、l= 付き（本文の一部だけの署名）、期限切れは合格にしない。
 */
export async function verifyDkimForDomain(
  raw: string,
  fromDomain: string,
  options: { fetcher?: typeof fetch; now?: Date } = {},
): Promise<DkimResult> {
  const { headers, body } = splitMessage(raw);
  const signatures = headers.filter((header) => header.name === 'dkim-signature');
  if (!signatures.length) return { pass: false, reason: 'no_signature' };
  // From が2つ以上あると、表示と署名で別の行が使われうる。
  if (headers.filter((header) => header.name === 'from').length !== 1) return { pass: false, reason: 'from_not_single' };
  let reason = 'no_matching_domain';
  for (const signature of signatures) {
    const tags = parseTags(signature.raw.slice(signature.raw.indexOf(':') + 1));
    const domain = tags.get('d') ?? '';
    if (!dkimDomainCovers(domain, fromDomain)) continue;
    if (tags.get('v') !== '1' || tags.get('a') !== 'rsa-sha256') { reason = 'unsupported_algorithm'; continue; }
    if (tags.has('l')) { reason = 'partial_body_signature'; continue; }
    const expires = Number(tags.get('x') ?? '');
    if (Number.isFinite(expires) && expires > 0 && expires * 1000 < (options.now ?? new Date()).getTime()) { reason = 'expired'; continue; }
    const selector = tags.get('s');
    const signed = tags.get('h');
    const b = tags.get('b');
    const bh = tags.get('bh');
    if (!selector || !signed || !b || !bh) { reason = 'malformed_signature'; continue; }
    if (!signed.toLowerCase().split(':').includes('from')) { reason = 'from_not_signed'; continue; }
    const [headerMode = 'simple', bodyMode = 'simple'] = (tags.get('c') ?? 'simple/simple').toLowerCase().split('/');
    if (await sha256Base64(canonicalBody(body, bodyMode)) !== bh) { reason = 'body_hash_mismatch'; continue; }

    // h= の順に並べ、同じ名前の見出しは下にあるものから順に使う。
    const used = new Map<string, number>();
    const lines: string[] = [];
    for (const wanted of signed.toLowerCase().split(':').map((name) => name.trim()).filter(Boolean)) {
      const matches = headers.filter((header) => header.name === wanted);
      const count = used.get(wanted) ?? 0;
      const field = matches[matches.length - 1 - count];
      used.set(wanted, count + 1);
      if (field) lines.push(`${canonicalHeader(field.raw, headerMode)}\r\n`);
    }
    const withoutB = signature.raw.replace(/(\bb[ \t\r\n]*=)[^;]*/i, '$1');
    const signedText = lines.join('') + canonicalHeader(withoutB, headerMode);

    const key = await fetchDkimKey(selector, domain, options.fetcher).catch(() => null);
    if (!key) { reason = 'key_unavailable'; continue; }
    try {
      const publicKey = await crypto.subtle.importKey('spki', base64ToBytes(key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
      const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, base64ToBytes(b), latin1Bytes(signedText));
      if (ok) return { pass: true, domain };
      reason = 'signature_mismatch';
    } catch {
      reason = 'key_invalid';
    }
  }
  return { pass: false, reason };
}
