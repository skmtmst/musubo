import { escapeMailHtml, mailJstDate, musuboMailShell, musuboMailSummary } from './musubo-mail-layout.js';

/**
 * 公式サイトのお問い合わせ（契約前の方）へ送るメール。
 * どちらも返信できる。返ってきた文は、運営コンソールの「新規のお客さま」に続きとして入る。
 */
const REPLY_FOOTER = 'このメールにそのまま返信できます。';
const paragraph = (text: string) => `<p style="margin:0 0 18px;color:#425364;font-size:16px;line-height:1.8;">${escapeMailHtml(text).replace(/\n/g, '<br>')}</p>`;
const shell = (content: string) => musuboMailShell(content).replace('このメールは送信専用です。', REPLY_FOOTER);

/** 署名に入れる、ログインしている人の名前。名前の後ろの（管理者）などの役割は、お客さまに見せない。 */
export const signatureName = (name: string): string => name.replace(/\s*[（(](?:管理者|オーナー|店長|責任者|スタッフ|担当者?|運営|閲覧のみ)[）)]\s*$/, '').trim() || name.trim();

export interface InquiryMailTarget { label: string; company: string; name: string }

/**
 * フォームを受け取った直後に1回だけ。迷惑の疑いで分けた物には送らない。
 * 他人のアドレスを書かれても、好きな文を送り付ける道具にならないよう、本文と会社名は載せない。
 */
export function inquiryReceivedMail(input: { label: string } & { topic: string; receivedAt: string }): { subject: string; html: string; text: string } {
  const rows = [
    { label: '受付番号', value: input.label },
    { label: '受付日時', value: mailJstDate(input.receivedAt, true) },
    { label: '内容', value: input.topic },
  ];
  const lead = 'お問い合わせありがとうございます。2営業日以内に、このメールアドレスへお返事します。';
  const note = '追加で伝えたいことは、このメールに返信してください。心当たりが無い時は、お手数ですが破棄してください。';
  return {
    subject: `【musubo】お問い合わせを受け付けました（${input.label}）`,
    html: shell(`<h1 style="margin:0 0 24px;font-size:26px;line-height:1.45;">お問い合わせを受け付けました</h1>
${paragraph(lead)}
${musuboMailSummary('受け付けた内容', rows)}
<div style="height:18px"></div>${paragraph(note)}`),
    text: [lead, '', ...rows.map((row) => `${row.label}：${row.value}`), '', note, '', 'musubo（ムスボ）', REPLY_FOOTER].join('\n'),
  };
}

/** 運営コンソールからの返信。書いた文をそのまま送り、下に前の文を1つだけ添える。 */
export function inquiryReplyMail(input: InquiryMailTarget & { subject: string; body: string; quoted: { at: string; body: string } | null; /** 本文の最後に署名がある時は、決まった名乗りを重ねない。 */ signed?: boolean }): { subject: string; html: string; text: string } {
  const quote = input.quoted ? `${mailJstDate(input.quoted.at, true)}　${input.name} 様` : '';
  return {
    subject: `Re: ${input.subject}（${input.label}）`,
    html: shell(`${paragraph(input.body)}${input.quoted ? `<div style="margin-top:28px;padding:2px 0 2px 16px;border-left:3px solid #dfe5e7;"><p style="margin:0 0 8px;color:#778698;font-size:13px;">${escapeMailHtml(quote)}</p><p style="margin:0;color:#59687b;font-size:14px;line-height:1.8;">${escapeMailHtml(input.quoted.body).replace(/\n/g, '<br>')}</p></div>` : ''}`),
    text: [input.body, ...(input.quoted ? ['', quote, ...input.quoted.body.split('\n').map((line) => `> ${line}`)] : []), '', ...(input.signed ? [] : ['musubo（ムスボ）']), REPLY_FOOTER].join('\n'),
  };
}
