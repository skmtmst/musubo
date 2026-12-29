import { mailJstDate, mailMoney, musuboSimpleMail } from './musubo-mail-layout.js';

export interface MusuboPaidMailInput {
  paidAt: string;
  /** 使える期間。終わりの日は含む。 */
  periodStart: string;
  periodLast: string;
  lines: ReadonlyArray<{ label: string; amountYen: number }>;
  amountYen: number;
  taxYen: number;
  card: string;
  next: { at: string; amountYen: number; label?: string } | null;
  /** 年払いの時だけ。次に年の料金を払う日と額。 */
  renewal?: { at: string; amountYen: number };
  billingUrl: string;
}

/** お支払いのたび（月払い・年払い・追加の料金）に1回だけ送る。請求書は「請求」の画面で開く。 */
export function musuboPaidMail(input: MusuboPaidMailInput): { subject: string; html: string; text: string } {
  return musuboSimpleMail({
    subject: `【musubo】${mailJstDate(input.paidAt)}のお支払いが完了しました`, eyebrow: 'お支払い完了',
    title: `${mailMoney(input.amountYen)}のお支払いが完了しました`, intro: 'musuboをご利用いただきありがとうございます。',
    detail: `${mailJstDate(input.periodStart)}から${mailJstDate(input.periodLast)}までの利用料を、登録のカードで受け取りました。`,
    summaryTitle: 'お支払いの内容',
    rows: [
      { label: 'お支払い日', value: mailJstDate(input.paidAt) },
      ...input.lines.map((line) => ({ label: line.label, value: mailMoney(line.amountYen) })),
      { label: '合計', value: `${mailMoney(input.amountYen)}（税込・うち消費税 ${mailMoney(input.taxYen)}）` },
      { label: 'お支払い方法', value: input.card },
      ...(input.next ? [{ label: '次の請求', value: `${mailJstDate(input.next.at)}　${mailMoney(input.next.amountYen)}（税込・予定）${input.next.label ? `　${input.next.label}` : ''}` }] : []),
      ...(input.renewal ? [{ label: '年払いの更新', value: `${mailJstDate(input.renewal.at)}　${mailMoney(input.renewal.amountYen)}（税込・予定）` }] : []),
    ],
    buttonLabel: '請求書を見る', buttonUrl: input.billingUrl,
    notes: ['請求書のPDFは、管理画面の「請求」でいつでも開けます。できるまで数分かかります。', 'カードの変更と解約も、同じ画面からできます。'],
  });
}

export interface MusuboPriceChangeMailInput {
  chargeAt: string; beforeYen: number; afterYen: number; reason: string; billingUrl: string;
}

/** 友だちの数や割引の終わりで、次の請求額が変わる時に、請求の前に1回だけ送る。 */
export function musuboPriceChangeMail(input: MusuboPriceChangeMailInput): { subject: string; html: string; text: string } {
  return musuboSimpleMail({
    subject: '【musubo】次の請求額が変わります', eyebrow: '請求額のお知らせ',
    title: '次の請求額が変わります', intro: 'musuboをご利用いただきありがとうございます。',
    detail: input.reason, summaryTitle: '次の請求',
    rows: [
      { label: '請求日', value: mailJstDate(input.chargeAt) },
      { label: 'いままで', value: `${mailMoney(input.beforeYen)}（税込）` },
      { label: '次の請求', value: `${mailMoney(input.afterYen)}（税込・予定）` },
    ],
    buttonLabel: '内訳を見る', buttonUrl: input.billingUrl,
    notes: ['金額は、請求する時の友だちの数などで決まります。'],
  });
}
