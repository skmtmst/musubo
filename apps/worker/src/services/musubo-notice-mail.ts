import { escapeMailHtml, musuboMailShell, musuboMailSummary, safeMailUrl, type MusuboMailSummaryRow } from './musubo-mail-layout.js';

/** お知らせのメールの中身。値はすべて文字として扱い、HTMLとしては動かさない。 */
export type NoticeMailBlock =
  | { kind: 'text'; text: string }
  | { kind: 'rows'; title: string; rows: readonly MusuboMailSummaryRow[] }
  | { kind: 'quote'; title?: string; text: string }
  | { kind: 'button'; url: string; label: string }
  | { kind: 'link'; url: string; label: string }
  | { kind: 'note'; text: string };

/** 幅を決め打ちしないボタン。幅320のスマホでも横にはみ出さない。 */
const button = (url: string, label: string): string => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:26px auto;"><tr><td align="center" bgcolor="#087c43" style="border-radius:9px;"><a href="${escapeMailHtml(safeMailUrl(url))}" style="display:block;min-width:160px;padding:17px 28px;color:#fff;text-decoration:none;text-align:center;font-size:17px;font-weight:700;line-height:1.35;">${escapeMailHtml(label)}</a></td></tr></table>`;

const lines = (value: string): string => escapeMailHtml(value).replace(/\r\n|\r|\n/g, '<br>');

function block(item: NoticeMailBlock): string {
  if (item.kind === 'text') return `<p style="margin:0 0 20px;color:#425364;font-size:16px;line-height:1.8;">${lines(item.text)}</p>`;
  if (item.kind === 'rows') return `${musuboMailSummary(item.title, item.rows)}<div style="height:24px;line-height:24px;font-size:0;">&nbsp;</div>`;
  if (item.kind === 'quote') {
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #dfe5e7;border-radius:11px;"><tr><td style="padding:20px 22px;">
${item.title ? `<p style="margin:0 0 10px;color:#087c43;font-size:14px;font-weight:700;">${escapeMailHtml(item.title)}</p>` : ''}<p style="margin:0;color:#202428;font-size:15px;line-height:1.8;white-space:pre-wrap;">${escapeMailHtml(item.text)}</p>
</td></tr></table><div style="height:24px;line-height:24px;font-size:0;">&nbsp;</div>`;
  }
  if (item.kind === 'button') return button(item.url, item.label);
  if (item.kind === 'link') return `<p style="margin:0 0 20px;text-align:center;font-size:15px;line-height:1.7;"><a href="${escapeMailHtml(safeMailUrl(item.url))}" style="color:#087c43;font-weight:700;">${escapeMailHtml(item.label)}</a></p>`;
  return `<p style="margin:0 0 12px;color:#59687b;font-size:14px;line-height:1.7;">${lines(item.text)}</p>`;
}

type NoticeMail = { eyebrow: string; title: string; greeting?: string; blocks: readonly NoticeMailBlock[] };

function render(input: NoticeMail): string {
  return musuboMailShell(`<div style="overflow-wrap:anywhere;word-break:break-word;"><p style="margin:0 0 12px;color:#087c43;font-size:14px;font-weight:700;">${escapeMailHtml(input.eyebrow)}</p>
<h1 style="margin:0 0 26px;color:#202428;font-size:26px;line-height:1.45;">${escapeMailHtml(input.title)}</h1>
${input.greeting ? `<p style="margin:0 0 14px;color:#202428;font-size:16px;line-height:1.7;">${escapeMailHtml(input.greeting)}</p>` : ''}
${input.blocks.map(block).join('\n')}</div>`);
}

/**
 * 飾りの版を作る。URLが空・https でないなどで作れない時は undefined を返し、呼び出し側は文字だけの版で送る。
 * 飾りのせいでメールが届かなくなることを防ぐ。
 */
export function musuboNoticeMailHtml(input: NoticeMail): string | undefined {
  try { return render(input); } catch { return undefined; }
}
