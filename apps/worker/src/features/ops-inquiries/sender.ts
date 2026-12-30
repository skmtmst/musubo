import { logger } from '@line-crm/shared/server';
import { verifyDkimForDomain } from '../../services/dkim-verify.js';

/** 原文を文字に広げて確かめるため、メモリーに収まる大きさまで。超えた物は確かめず、疑いに分ける。 */
const MAX_BYTES = 5 * 1024 * 1024;
/** 署名を大量に並べて、計算と DNS の問い合わせを続けさせるメールを止める。 */
const MAX_SIGNATURES = 5;
const DNS_TIMEOUT_MS = 5000;

/** 1バイトを1文字に。TextDecoder の latin1 は 0x80〜0x9f を別の文字に変え、日本語の本文の署名が合わなくなる。 */
function byteText(raw: ArrayBuffer): string {
  const bytes = new Uint8Array(raw);
  const parts: string[] = [];
  for (let at = 0; at < bytes.length; at += 0x8000) parts.push(String.fromCharCode(...bytes.subarray(at, at + 0x8000)));
  return parts.join('');
}

/**
 * 差出人が本物か。差出人のドメインが付けた電子署名（DKIM）を、自分で確かめる。
 * メールの中の「確認済み」の行（Authentication-Results など）は、送り主が書けるので使わない
 * （Cloudflare の行は、Worker に届く原文に付いていないことがあり、付いている物と見分けられない）。
 */
export async function isGenuineSender(raw: ArrayBuffer, sender: string): Promise<boolean> {
  if (raw.byteLength > MAX_BYTES) {
    logger.log('ops_inquiries.sender_check.too_large');
    return false;
  }
  const text = byteText(raw);
  const head = text.slice(0, text.search(/\r?\n\r?\n/) + 1 || undefined);
  if ((head.match(/^dkim-signature[ \t]*:/gim) ?? []).length > MAX_SIGNATURES) {
    logger.log('ops_inquiries.sender_check.too_many_signatures');
    return false;
  }
  const result = await verifyDkimForDomain(text, sender.slice(sender.lastIndexOf('@') + 1), {
    fetcher: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(DNS_TIMEOUT_MS) }),
  });
  if (result.pass) return true;
  // 本物まで疑いに入った時に、理由の種類だけを後から追えるようにする（アドレスや中身は残さない）。
  if (result.reason === 'no_signature') logger.log('ops_inquiries.sender_check.no_signature');
  else if (result.reason === 'no_matching_domain') logger.log('ops_inquiries.sender_check.no_matching_domain');
  else if (result.reason === 'key_unavailable') logger.log('ops_inquiries.sender_check.key_unavailable');
  else if (result.reason === 'body_hash_mismatch') logger.log('ops_inquiries.sender_check.body_hash_mismatch');
  else if (result.reason === 'signature_mismatch') logger.log('ops_inquiries.sender_check.signature_mismatch');
  else logger.log('ops_inquiries.sender_check.other');
  return false;
}
