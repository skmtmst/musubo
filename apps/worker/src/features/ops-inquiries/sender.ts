import { logger } from '@line-crm/shared/server';
import { dkimDomainCovers, verifyDkimForDomain } from '../../services/dkim-verify.js';

/** 原文を文字に広げて確かめるため、メモリーに収まる大きさまで。超えた物は確かめず、疑いに分ける。 */
const MAX_BYTES = 5 * 1024 * 1024;
/** 改行だらけのメールは、行に分けるだけでメモリーを使い切る。5MBの添付でも7万行ほど。 */
const MAX_LINES = 150_000;
const MAX_HEAD = 64 * 1024;
const MAX_FROM = 1000;
/** 署名を大量に並べて、計算と DNS の問い合わせを続けさせるメールを止める。 */
const MAX_SIGNATURES = 3;
const MAX_SIGNATURE_LENGTH = 4096;
const DNS_TIMEOUT_MS = 4000;

type Field = { name: string; value: string; raw: string };

/** 1バイトを1文字に。TextDecoder の latin1 は 0x80〜0x9f を別の文字に変え、日本語の本文の署名が合わなくなる。 */
function byteText(raw: ArrayBuffer): string {
  const bytes = new Uint8Array(raw);
  const parts: string[] = [];
  for (let at = 0; at < bytes.length; at += 0x8000) parts.push(String.fromCharCode(...bytes.subarray(at, at + 0x8000)));
  return parts.join('');
}

/**
 * 見出しを厳しく読む。決まりから外れた行が1つでもあれば null。
 * 署名を確かめる側と、差出人を読む側（PostalMime）で行の切り方が違うと、
 * 自分の署名を付けたまま、他人の名前に見せるメールを作れてしまう。
 */
function strictFields(head: string): Field[] | null {
  const fields: Field[] = [];
  for (const line of head.split(/\r?\n/)) {
    if (/[\x00-\x08\x0b-\x1f\x7f]/.test(line)) return null;
    if (/^[ \t]/.test(line)) {
      const last = fields.at(-1);
      if (!last) return null;
      last.raw += `\r\n${line}`;
      last.value += line;
      continue;
    }
    const name = /^[!-9;-~]+(?=:)/.exec(line)?.[0];
    if (!name) return null;
    fields.push({ name: name.toLowerCase(), value: line.slice(name.length + 1), raw: line });
  }
  return fields;
}

/** From が、ちょうど1人のこのアドレスか。複数の差出人や、読み方の分かれる書き方は本物にしない。 */
function isOnlyFrom(value: string, sender: string): boolean {
  if (value.length > MAX_FROM) return false;
  const plain = value.replace(/"(?:\\.|[^"\\])*"/g, '').replace(/^[ \t]+|[ \t]+$/g, '');
  const address = /^[^<>,;"]*<([^<>,;"\s]+)>$/.exec(plain)?.[1] ?? plain;
  return address.toLowerCase() === sender;
}

/** 宛先の行に、受け付けのアドレスがそのまま書いてあるか。 */
const isAddressedTo = (value: string, address: string): boolean =>
  value.toLowerCase().split(/[\s<>,;:"()]+/).includes(address);

/** 使ってよい署名か。`needed` の見出しを全部守っている物だけ。 */
function covers(field: Field, domain: string, needed: string[], recipients: string[]): boolean {
  if (field.raw.length > MAX_SIGNATURE_LENGTH) return false;
  const tag = (name: string) => new RegExp(`(?:^|;)[ \\t]*${name}[ \\t]*=([^;]*)`, 'i').exec(field.value)?.[1].replace(/[ \t]/g, '').toLowerCase() ?? '';
  const signed = tag('h').split(':');
  return dkimDomainCovers(tag('d'), domain) && needed.every((name) => signed.includes(name)) && recipients.some((name) => signed.includes(name));
}

/** 鍵の問い合わせ。一時の失敗で本物を疑いに入れないよう、1回だけやり直す。 */
const lookup: typeof fetch = async (input, init) => {
  const once = () => fetch(input, { ...init, signal: AbortSignal.timeout(DNS_TIMEOUT_MS) });
  const first = await once().catch(() => null);
  return first?.ok ? first : once();
};

type Reason = 'too_large' | 'malformed' | 'other_recipient' | 'weak_signature' | 'no_signature' | 'key_unavailable' | 'mismatch' | 'error';

async function check(raw: ArrayBuffer, sender: string, address: string): Promise<'pass' | Reason> {
  const top = byteText(raw.slice(0, MAX_HEAD));
  const blank = /\r?\n\r?\n/.exec(top);
  if (!blank) return 'malformed';
  const fields = strictFields(top.slice(0, blank.index));
  const only = (name: string) => fields?.filter((field) => field.name === name) ?? [];
  if (!fields || only('from').length !== 1 || ['subject', 'to', 'cc'].some((name) => only(name).length > 1) || !isOnlyFrom(only('from')[0].value, sender)) return 'malformed';
  const domain = sender.slice(sender.lastIndexOf('@') + 1);
  // ほかの人に宛てた本物のメールを、ここへ送り直して使えないようにする。
  const recipients = ['to', 'cc'].filter((name) => only(name).some((field) => isAddressedTo(field.value, address)));
  if (!recipients.length) return 'other_recipient';
  if (raw.byteLength > MAX_BYTES) return 'too_large';
  let lines = 0;
  for (const byte of new Uint8Array(raw)) if (byte === 10 && (lines += 1) > MAX_LINES) return 'malformed';
  // 件名の番号で前のやり取りに入れるので、件名があれば、それも守られていること。
  const needed = ['from', ...only('subject').map((field) => field.name)];
  const signatures = only('dkim-signature').filter((field) => covers(field, domain, needed, recipients)).slice(0, MAX_SIGNATURES);
  if (!signatures.length) return only('dkim-signature').some((field) => covers(field, domain, [], ['from'])) ? 'weak_signature' : 'no_signature';
  // 使わない署名を外してから渡す。
  const head = [...signatures, ...fields.filter((field) => field.name !== 'dkim-signature')].map((field) => field.raw).join('\r\n');
  const result = await verifyDkimForDomain(`${head}\r\n\r\n${byteText(raw.slice(blank.index + blank[0].length))}`, domain, { fetcher: lookup });
  if (result.pass) return 'pass';
  return result.reason === 'key_unavailable' ? 'key_unavailable' : 'mismatch';
}

/** genuine＝本物。unverified＝確かめる手がかりが無い（署名を付けていない会社など）。suspect＝手がかりと合わない。 */
export type SenderTrust = 'genuine' | 'unverified' | 'suspect';
const NO_EVIDENCE = new Set<string>(['too_large', 'no_signature', 'key_unavailable']);

/**
 * 差出人が本物か。差出人のドメインが付けた電子署名（DKIM）を、自分で確かめる。
 * メールの中の「確認済み」の行（Authentication-Results など）は、送り主が書けるので使わない
 * （Cloudflare の行は、Worker に届く原文に付いていないことがあり、付いている物と見分けられない）。
 */
export async function checkSender(raw: ArrayBuffer, sender: string, address: string): Promise<SenderTrust> {
  const result = await check(raw, sender, address).catch(() => 'error' as const);
  // 本物を確かめられなかった時に、理由の種類だけを後から追えるようにする（アドレスや中身は残さない）。
  if (result === 'too_large') logger.log('ops_inquiries.sender_check.too_large');
  if (result === 'malformed') logger.log('ops_inquiries.sender_check.malformed');
  if (result === 'other_recipient') logger.log('ops_inquiries.sender_check.other_recipient');
  if (result === 'weak_signature') logger.log('ops_inquiries.sender_check.weak_signature');
  if (result === 'no_signature') logger.log('ops_inquiries.sender_check.no_signature');
  if (result === 'key_unavailable') logger.log('ops_inquiries.sender_check.key_unavailable');
  if (result === 'mismatch') logger.log('ops_inquiries.sender_check.mismatch');
  if (result === 'error') logger.log('ops_inquiries.sender_check.error');
  return result === 'pass' ? 'genuine' : NO_EVIDENCE.has(result) ? 'unverified' : 'suspect';
}
