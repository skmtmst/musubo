import type { MusuboMailSummaryRow } from './musubo-mail-layout.js';
import { musuboNoticeMailHtml as notice, type NoticeMailBlock } from './musubo-notice-mail.js';

/** お知らせのメールの飾りの版。文字だけの版は各送信元が持ち、必ず一緒に送る。作れない時は undefined。 */
type Html = string | undefined;
const text = (value: string): NoticeMailBlock => ({ kind: 'text', text: value });
const note = (value: string): NoticeMailBlock => ({ kind: 'note', text: value });
const button = (url: string, label: string): NoticeMailBlock => ({ kind: 'button', url, label });

export const unfamiliarLoginMailHtml = (input: { name: string; at: string; device: string; origin: string }): Html => notice({
  eyebrow: 'ログインのお知らせ', title: 'いつもと違う端末・場所からのログインがありました', greeting: `${input.name} 様`,
  blocks: [
    text('musubo の管理画面に、いつもと違う端末または場所からのログインがありました。'),
    { kind: 'rows', title: 'ログインの内容', rows: [{ label: '日時', value: input.at }, { label: '端末', value: input.device }, { label: '接続元', value: input.origin }] },
    text('このログインに心当たりがない場合は、パスワードの変更と他の端末のログイン解除を行い、管理者へ連絡してください。'),
  ],
});

export const trustedLoginMailHtml = (input: { name: string; origin: string }): Html => notice({
  eyebrow: 'ログインのお知らせ', title: 'ログインを本人として確認しました', greeting: `${input.name} 様`,
  blocks: [
    text('musubo のログインが本人の操作として確認されました。'),
    { kind: 'rows', title: 'ログインの内容', rows: [{ label: '接続元', value: input.origin }] },
    text('心当たりがない場合はパスワードを変更し、他のログインを終了してください。'),
  ],
});

export const permissionChangedMailHtml = (input: { name: string; at: string }): Html => notice({
  eyebrow: '権限のお知らせ', title: 'あなたの権限が変わりました', greeting: `${input.name} 様`,
  blocks: [
    text('musubo の管理画面で、あなたの役割または見せる範囲が変わりました。'),
    { kind: 'rows', title: '変更の内容', rows: [{ label: '日時', value: input.at }] },
    text('心当たりがない場合は、管理者へ連絡してください。'),
  ],
});

export const passwordResetMailHtml = (input: { name: string; resetUrl: string }): Html => notice({
  eyebrow: 'ログイン', title: 'パスワードの再設定', greeting: `${input.name} 様`,
  blocks: [
    text('次のボタンを開いて、新しいパスワードを設定してください。'),
    button(input.resetUrl, 'パスワードを設定する'),
    note('このボタンの有効期限は 1 時間です。設定すると、ほかの端末のログインはすべて解除されます。'),
    note('お心当たりが無い場合は、このメールを破棄してください。パスワードは変わりません。'),
  ],
});

export const alreadyRegisteredMailHtml = (input: { loginUrl: string; forgotUrl: string }): Html => notice({
  eyebrow: 'お申し込み', title: 'このメールアドレスはすでに登録されています',
  blocks: [
    text('musubo への登録のお申し込みを受け付けましたが、このメールアドレスはすでに登録されています。'),
    button(input.loginUrl, 'ログインはこちら'),
    { kind: 'link', url: input.forgotUrl, label: 'パスワードを忘れた場合はこちら' },
    note('お心当たりが無い場合は、このメールを破棄してください。'),
  ],
});

export const opsInviteMailHtml = (input: { inviterName: string; acceptUrl: string; existingAccount: boolean }): Html => notice({
  eyebrow: '運営メンバーの招待', title: '運営コンソールへの招待',
  blocks: [
    text(`${input.inviterName} さんから、musubo 運営コンソールの運営メンバーに招待されました。`),
    text(input.existingAccount
      ? '次のボタンを開いてログインすると、2要素認証の登録に進みます。登録が終わると運営コンソールに入れます。'
      : '次のボタンを開いて、お名前とパスワードを設定してください。続けて 2要素認証の登録が終わると運営コンソールに入れます。'),
    button(input.acceptUrl, '招待を受ける'),
    note('このボタンの有効期限は 24 時間です。期限が過ぎたときは、招待した運営メンバーに送り直しを依頼してください。'),
    note('お心当たりが無い場合は、このメールを破棄してください。登録は行われません。'),
  ],
});

export const agencyInviteMailHtml = (input: { agencyName: string; contactName: string; acceptUrl: string; existingAccount: boolean }): Html => notice({
  eyebrow: '代理店のご招待', title: '代理店の画面へのご招待', greeting: `${input.agencyName} ${input.contactName} 様`,
  blocks: [
    text('musubo の代理店の画面にご招待します。お店に渡す登録リンクと、月ごとの報酬を見られます。'),
    text(input.existingAccount
      ? '次のボタンを開いて進んでください。パスワードは、いまお使いの musubo と同じです。'
      : '次のボタンを開いて、お名前とパスワードを決めてください。続けて二段階認証を設定すると、画面に入れます。'),
    button(input.acceptUrl, '招待を受ける'),
    note('このボタンの有効期限は 7 日です。期限が過ぎたときは、musubo の担当者に送り直しをご依頼ください。'),
    note('お心当たりが無い場合は、このメールを破棄してください。登録は行われません。'),
  ],
});

export type SupportMailContent = { rows: readonly MusuboMailSummaryRow[]; body: string; attachmentUrls: readonly string[] };

const supportBlocks = (input: SupportMailContent): NoticeMailBlock[] => [
  { kind: 'rows', title: 'お問い合わせの内容', rows: input.rows },
  { kind: 'quote', text: input.body },
  ...input.attachmentUrls.map((url, index): NoticeMailBlock => ({ kind: 'link', url, label: `添付 ${index + 1}` })),
];

export const supportReceiptMailHtml = (input: SupportMailContent & { name: string; followUp: boolean }): Html => notice({
  eyebrow: 'お問い合わせ', title: input.followUp ? 'お問い合わせの続きを受け付けました' : 'お問い合わせを受け付けました', greeting: `${input.name} 様`,
  blocks: [
    text(input.followUp
      ? 'お問い合わせの続きを受け付けました。返信は登録メールアドレスと管理画面のお問い合わせに届きます。'
      : 'お問い合わせを受け付けました。返信は登録メールアドレスに届きます（平日 2営業日以内）。'),
    ...supportBlocks(input),
  ],
});

/** 運営が受け取る通知。 */
export const supportOperatorMailHtml = (input: SupportMailContent & { title: string }): Html => notice({
  eyebrow: '運営への通知', title: input.title, blocks: supportBlocks(input),
});

export const supportReplyMailHtml = (input: { staffName: string; ticketLabel: string; subject: string; reply: string; opsName: string; adminUrl: string }): Html => notice({
  eyebrow: 'お問い合わせ', title: 'お問い合わせへの返信', greeting: `${input.staffName || 'ご担当者'} 様`,
  blocks: [
    text(`お問い合わせ ${input.ticketLabel}「${input.subject}」に、musubo 運営から返信しました。`),
    { kind: 'quote', text: input.reply },
    note(`担当: musubo 運営 ／ ${input.opsName}`),
    note('この返信は管理画面の「お問い合わせ」の履歴にも載っています。'),
    button(`${input.adminUrl}/hq/support`, 'お問い合わせを開く'),
    note('追加のご質問は、管理画面のお問い合わせから同じ件名でお送りください。'),
  ],
});

export const announcementMailHtml = (input: { staffName: string; subject: string; body: string; adminUrl: string }): Html => notice({
  eyebrow: 'musubo お知らせ', title: input.subject, greeting: `${input.staffName || 'ご担当者'} 様`,
  blocks: [
    text('musubo 運営からのお知らせです。'),
    { kind: 'quote', text: input.body },
    note('管理画面の上部にも同じお知らせを出しています'),
    button(`${input.adminUrl}/hq`, '管理画面を開く'),
  ],
});

export const emailChangeConfirmMailHtml = (input: { name: string; confirmUrl: string }): Html => notice({
  eyebrow: 'メールアドレスの変更', title: 'メールアドレス変更の確認', greeting: `${input.name} 様`,
  blocks: [
    text('管理画面のメールアドレスの変更が申し込まれました。このアドレスへ変更するには、次のボタンを開いて確認してください。'),
    button(input.confirmUrl, '変更を確認する'),
    note('このボタンの有効期限は24時間です。覚えのない申し込みのときは、このメールを破棄してください。'),
  ],
});

export const emailChangeNoticeMailHtml = (input: { name: string; next: string }): Html => notice({
  eyebrow: 'メールアドレスの変更', title: 'メールアドレス変更のお知らせ', greeting: `${input.name} 様`,
  blocks: [text(`管理画面のメールアドレスを ${input.next} へ変更する申し込みがありました。`), text('覚えのない申し込みのときは、管理者へ連絡してください。')],
});

export const emailChangeCompletedMailHtml = (input: { name: string; next: string }): Html => notice({
  eyebrow: 'メールアドレスの変更', title: 'メールアドレスを変更しました', greeting: `${input.name} 様`,
  blocks: [text(`管理画面のメールアドレスを ${input.next} へ変更しました。`), text('覚えのない変更のときは、管理者へ連絡してください。')],
});
