import { INQUIRY_TOPICS, INQUIRY_SOURCES } from '@line-crm/shared';

export interface InquiryForm {
  requestId: string;
  company: string;
  name: string;
  email: string;
  topic: string;
  body: string;
  source: string | null;
  seconds: number;
  /** 人には見えない欄。何か入っていれば自動入力の疑い。 */
  trap: string;
}

export const EMAIL_SHAPE = /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[^\s@<>"',;:]+$/;
const LINK = /https?:\/\/|www\./gi;

const line = (value: unknown, max: number): string =>
  (typeof value === 'string' ? value : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max + 1);

/** 届いた物を確かめる。どれか1つでも形が違えば受け付けない（画面側の注意をすり抜けた物だけがここに来る）。 */
export function readInquiryForm(input: Record<string, unknown>): InquiryForm | null {
  const form = {
    requestId: line(input.requestId, 64),
    company: line(input.company, 100),
    name: line(input.name, 60),
    email: line(input.email, 254).toLowerCase(),
    topic: line(input.topic, 60),
    body: (typeof input.body === 'string' ? input.body : '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim(),
    source: line(input.source, 40) || null,
    seconds: typeof input.seconds === 'number' && Number.isFinite(input.seconds) ? input.seconds : 0,
    trap: line(input.website, 100),
  };
  if (!/^[0-9a-f-]{36}$/i.test(form.requestId) || !input.agree) return null;
  if (!form.company || form.company.length > 100 || !form.name || form.name.length > 60) return null;
  if (form.email.length > 254 || !EMAIL_SHAPE.test(form.email) || form.body.length > 2000) return null;
  if (!INQUIRY_TOPICS.includes(form.topic) || (form.source && !INQUIRY_SOURCES.includes(form.source))) return null;
  return form;
}

export const MANUAL_SPAM_REASON = '運営が迷惑メールにした';

export function formSpamReason(form: InquiryForm, history: { blocked: boolean; repeated: boolean }): string | null {
  if (history.blocked) return '前に迷惑メールにしたアドレス';
  if (form.trap) return '人には見えない欄に入力がある';
  if (new RegExp(LINK).test(`${form.company} ${form.name}`)) return '会社名やお名前にリンクがある';
  if ((form.body.match(LINK) ?? []).length >= 3) return 'リンクが3つ以上ある';
  if (form.seconds < 3) return '開いて3秒たたずに送られた';
  if (history.repeated && form.body.length >= 20) return '同じ文が繰り返し届いている';
  return null;
}

export function mailSpamReason(input: { authenticated: boolean; body: string }, history: { blocked: boolean; repeated: boolean }): string | null {
  if (history.blocked) return '前に迷惑メールにしたアドレス';
  if (!input.authenticated) return '差出人が本物か確かめられない';
  if (history.repeated && input.body.length >= 20) return '同じ文が繰り返し届いている';
  return null;
}

const RESULT_HEADERS = new Set(['authentication-results', 'arc-authentication-results']);
export type SenderCheck = 'pass' | 'missing' | 'unreadable' | 'failed';

/**
 * 差出人を名乗るだけの偽物を分ける。受け取った Cloudflare が一番上に付けた結果だけを見る（下の行は送り主が書けるため）。
 * Cloudflare は結果を ARC-Authentication-Results（先頭に i=番号）にだけ書くことがあるので、2つの名前のうち上にある方を読む。
 * DMARC の結果があればそれだけに従い、無い時は、差出人と同じドメインの DKIM・SPF の合格を本物とみなす。
 */
export function checkSender(headers: Array<{ key: string; value: string }>, sender: string): SenderCheck {
  const top = headers.find((header) => RESULT_HEADERS.has(header.key.toLowerCase()));
  const domain = sender.split('@')[1]?.toLowerCase() ?? '';
  if (!top || !domain) return 'missing';
  let result = top.value.toLowerCase();
  if (top.key.toLowerCase().startsWith('arc-')) result = result.replace(/^\s*i=\d+\s*;/, '');
  if (!/^\s*mx\.cloudflare\.net\s*;/.test(result)) return 'unreadable';
  // 署名の頭の数文字は、記号が入ると引用符で囲まれる。判定には使わないので、先に外す。
  result = result.replace(/\bheader\.b="[a-z0-9+/=]*"/g, '');
  // 引用符のある送信元アドレスを使うと、結果に似せた文字をここへ書き込める。そういう行は読まない。
  if (/["\\]/.test(result) || (result.match(/(?<![.\w])dmarc=/g) ?? []).length > 1) return 'unreadable';
  const plain = result.replace(/\([^()]*\)/g, ' ');
  if (/[()]/.test(plain)) return 'unreadable';
  const parts = plain.split(';').map((part) => part.trim());
  const same = (value: string | undefined) => value !== undefined && (value === domain || (value.includes('.') && domain.endsWith(`.${value}`)));
  const dmarc = parts.find((part) => part.startsWith('dmarc='));
  if (dmarc && !/^dmarc=none\b/.test(dmarc)) return /^dmarc=pass\b/.test(dmarc) && dmarc.match(/header\.from=(\S+)/)?.[1] === domain ? 'pass' : 'failed';
  return parts.some((part) =>
    (/^dkim=pass\b/.test(part) && same(part.match(/header\.d=(\S+)/)?.[1] ?? part.match(/header\.i=[^\s@]*@(\S+)/)?.[1]))
    || (/^spf=pass\b/.test(part) && same(part.match(/smtp\.mailfrom=(?:[^\s@]*@)?(\S+)/)?.[1]))) ? 'pass' : 'failed';
}

/** 相手が決めた番号のうち、送るメールのヘッダーにそのまま書いてよい形の物だけ。 */
export const safeMessageId = (value: string | null | undefined): string | null => {
  const id = value?.trim() ?? '';
  return id.length <= 300 && /^<[!#-;=?-~]+@[!#-;=?-~]+>$/.test(id) ? id : null;
};

/** 返信に付いてくる、前のメールの写しを外す。外すと何も残らない時は、そのまま残す。 */
export function withoutQuote(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let end = lines.length;
  while (end > 0 && (/^\s*>/.test(lines[end - 1]) || !lines[end - 1].trim())) end -= 1;
  if (!lines.slice(end).some((value) => /^\s*>/.test(value))) return text.trim();
  // 「○月○日 … <contact@…>:」のような、写しの頭の行。
  if (end > 0 && /(?:wrote|書きました|<[^<>\s]+@[^<>\s]+>)\s*[:：]?\s*$/.test(lines[end - 1])) end -= 1;
  return lines.slice(0, end).join('\n').trim() || text.trim();
}

const TOKEN = /<inq\.([0-9a-f]{32})@/gi;
export const threadHeader = (token: string, address: string): string => `<inq.${token}@${address.split('@')[1]}>`;
export const threadTokens = (value: string): string[] => [...new Set([...value.matchAll(TOKEN)].map((match) => match[1].toLowerCase()))].slice(0, 5);
export const ticketNoInSubject = (subject: string): number | null => {
  const found = subject.match(/#MB-(\d{1,9})/i);
  return found ? Number(found[1]) : null;
};

/** 同じ文かを見る。空白と大文字小文字の違いは同じとみなす。 */
export const sameTextKey = (body: string): string => body.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
