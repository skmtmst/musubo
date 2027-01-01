import { couponViewUrl } from './coupon-presentation.js';
import { requiredRestaurantFollowupParts } from './line-message-parts.js';
import type { RestaurantFollowupTrigger } from './restaurant-followup.js';

/**
 * LINE来店フォローのカードと、初期の文の正本。
 * 送信・保存・編集画面・見本・説明の見本は、すべてここから作る。
 */

/** カードに使う差し込みの名前・説明・見本の値。送信時の値は Worker が同じキーで用意する。 */
export const RESTAURANT_FOLLOWUP_VARIABLES = {
  restaurant_visit_day: { label: '来店の日（本日・明日）', hint: '送る日から見た来店の日。「本日」「明日」、それより先は「1月3日（日）」', sample: '明日' },
  restaurant_visit_date: { label: '来店の日付', hint: 'この予約の日付。「1月3日（日）」', sample: '1月3日（日）' },
  restaurant_visit_time: { label: '来店の時刻と人数', hint: 'この予約の時刻と人数。「18時30分から2名さま」', sample: '18時30分から2名さま' },
  restaurant_visit_datetime: { label: '来店の日時', hint: 'この予約の日付と時刻。「1月3日（日）18時30分から」', sample: '1月3日（日）18時30分から' },
  restaurant_visit_guests: { label: '来店の人数', hint: 'この予約の人数。「2名さま」', sample: '2名さま' },
  restaurant_visit_summary: { label: '本日何時から何名', hint: '来店の日・時刻・人数を続けた文。「本日18時30分から2名さまで」', sample: '本日18時30分から2名さまで' },
  restaurant_course: { label: 'コース（選んだ時だけ）', hint: '予約で選んだコース。席だけの予約では何も入りません', sample: 'おまかせコース' },
  restaurant_phone: { label: 'お店の電話番号', hint: 'Googleビジネスか共通情報に登録した、お店の電話番号', sample: '03-1234-5678' },
  restaurant_tel: { label: '電話をかけるリンク', hint: 'お店に電話をかけるためのリンク', sample: 'tel:0312345678' },
  restaurant_booking_url: { label: '予約の確認・変更のページ', hint: '本人の予約を確かめるページ', sample: 'https://example.com/sample' },
  restaurant_reserve_url: { label: '予約のページ', hint: 'お店の予約を受け付けるページ', sample: 'https://example.com/sample' },
  restaurant_review_url: { label: '口コミのページ', hint: '口コミを書くページ。編集画面で設定します', sample: 'https://example.com/sample' },
  restaurant_hold_until: { label: 'お席をお取りしておく期限', hint: 'キャンセル待ちの案内に返事ができる期限', sample: '1月3日（日）17時30分まで' },
} as const;
export type RestaurantFollowupVariable = keyof typeof RESTAURANT_FOLLOWUP_VARIABLES;
export const isRestaurantFollowupVariable = (key: string): key is RestaurantFollowupVariable => Object.hasOwn(RESTAURANT_FOLLOWUP_VARIABLES, key);

const token = (key: RestaurantFollowupVariable) => `{{var.${key}}}`;
/** 口コミのページがまだ決まっていない印。この印が残る内容は試すことも送り始めることもできない。 */
export const RESTAURANT_REVIEW_URL_TOKEN = token('restaurant_review_url');
export const RESTAURANT_REVIEW_URL_REQUIRED = '口コミのページのURLを入れるまで、送り始められません';
export const RESTAURANT_FOLLOWUP_HEADING_MAX = 60;
export const RESTAURANT_FOLLOWUP_MESSAGE_MAX = 500;

export interface RestaurantFollowupCard {
  heading: string;
  message: string;
  /** 口コミのお願いだけ。空はまだ決まっていないこと。 */
  reviewUrl: string;
  /** 誕生日前のご案内だけ。選ばない時は予約のボタンになる。 */
  couponId: string;
}

const COPY: Record<RestaurantFollowupTrigger, Pick<RestaurantFollowupCard, 'heading' | 'message'>> = {
  reservation_created: { heading: 'ご予約が確定しました', message: 'ご予約ありがとうございます。ご来店を心よりお待ちしております。' },
  reservation_24h: { heading: `${token('restaurant_visit_day')}のご来店をお待ちしております`, message: 'ご都合にお変わりはありませんか。下のボタンでお知らせください。' },
  reservation_2h: { heading: `${token('restaurant_visit_summary')}、ご来店をお待ちしております。`, message: 'お気をつけてお越しください。' },
  post_visit: { heading: 'ご来店ありがとうございました', message: 'このたびはお越しいただき、誠にありがとうございました。またお会いできる日を、スタッフ一同心よりお待ちしております。' },
  review_request: { heading: 'ご感想をお聞かせください', message: '先日はご来店いただき、ありがとうございました。よろしければ、お料理やお店で過ごされたご感想を口コミでお聞かせください。いただいたお声は、これからのお店づくりに生かしてまいります。' },
  waitlist_invited: { heading: 'お席のご用意ができました', message: 'お待たせいたしました。ご希望の日時にお席をご用意できます。期限までにお返事をお願いいたします。' },
  anniversary_before: { heading: 'もうすぐお誕生日ですね', message: '少し早いですが、心よりお祝い申し上げます。大切な日のお食事に、ぜひ当店をご利用ください。' },
};

export function initialRestaurantFollowupCard(trigger: RestaurantFollowupTrigger, options: { reviewUrl?: string | null } = {}): RestaurantFollowupCard {
  return { ...COPY[trigger], reviewUrl: trigger === 'review_request' ? options.reviewUrl ?? '' : '', couponId: '' };
}

/** 口コミのページのURLとして使えるか。使えない時は理由を返す。 */
export function restaurantReviewUrlError(value: string): string | null {
  const raw = value.trim();
  if (!raw) return RESTAURANT_REVIEW_URL_REQUIRED;
  if (raw.length > 1000) return '口コミのページのURLは1,000文字以内で入れてください';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !url.hostname.includes('.') || url.username || url.password || /[\s{}]/.test(raw)) throw new Error('invalid');
  } catch { return '口コミのページのURLは https:// から始まる形で入れてください'; }
  return null;
}

const GREEN = '#2E7A45', GRAY = '#4A5565';
type Node = Record<string, unknown>;
const row = (label: string, value: Node): Node => ({ type: 'box', layout: 'baseline', spacing: 'md', contents: [
  { type: 'text', text: label, size: 'sm', color: GRAY, flex: 2 },
  { type: 'text', size: 'sm', wrap: true, flex: 5, ...value },
] });
const visitRows = (): Node[] => [
  row('日時', { text: token('restaurant_visit_datetime'), weight: 'bold' }),
  row('人数', { text: token('restaurant_visit_guests'), weight: 'bold' }),
];
const courseRow = () => row('コース', { text: token('restaurant_course') });
const storeRow = () => row('お店', { text: '{{var.store_name}}' });
const phoneRow = () => row('お電話', { text: token('restaurant_phone'), color: GREEN,
  action: { type: 'uri', label: 'お店に電話する', uri: token('restaurant_tel') } });
const link = (label: string, uri: string, style: 'primary' | 'link' = 'primary'): Node => ({ type: 'button', style, color: GREEN, height: 'sm', action: { type: 'uri', label, uri } });
const answer = (label: string, key: string, style: 'primary' | 'link'): Node => ({ type: 'button', style, color: GREEN, height: 'sm', action: { type: 'postback', label, data: `{{var.${key}}}` } });
const bookingButton = () => link('予約の内容を見る', token('restaurant_booking_url'));

function details(trigger: RestaurantFollowupTrigger): Node[] {
  switch (trigger) {
    case 'reservation_created': return [{ type: 'separator' }, ...visitRows(), courseRow(), storeRow()];
    case 'reservation_24h': return [{ type: 'separator' }, ...visitRows(), courseRow(), storeRow()];
    case 'reservation_2h': return [{ type: 'separator' }, ...visitRows(), storeRow(), phoneRow()];
    case 'waitlist_invited': return [{ type: 'separator' }, ...visitRows(), row('お返事期限', { text: token('restaurant_hold_until'), weight: 'bold' }), storeRow()];
    default: return [{ type: 'separator' }, storeRow()];
  }
}
function buttons(trigger: RestaurantFollowupTrigger, card: RestaurantFollowupCard): Node[] {
  switch (trigger) {
    case 'reservation_created': return [link('予約の内容を見る・変更する', token('restaurant_booking_url'))];
    case 'reservation_24h': return [answer('行きます', 'restaurant_going', 'primary'), answer('変更したい', 'restaurant_change', 'link'), answer('取り消す', 'restaurant_cancel', 'link')];
    case 'reservation_2h': return [bookingButton()];
    case 'post_visit': return [link('次の予約をする', token('restaurant_reserve_url'))];
    case 'review_request': return [link('口コミを書く', card.reviewUrl.trim() || RESTAURANT_REVIEW_URL_TOKEN)];
    case 'waitlist_invited': return [link('この時間で予約する', '{{var.waitlist_book_url}}'), link('今回は見送る', '{{var.waitlist_decline_url}}', 'link')];
    case 'anniversary_before': return [card.couponId ? link('クーポンを見る', couponViewUrl(card.couponId)) : link('予約する', token('restaurant_reserve_url'))];
  }
}

/** 見出しを先頭に置く。LINEの通知に出る文は、先頭の文字から作られる。 */
export function buildRestaurantFollowupCard(trigger: RestaurantFollowupTrigger, card: RestaurantFollowupCard): string {
  const body: Node[] = [{ type: 'text', text: card.heading, weight: 'bold', size: trigger === 'reservation_2h' ? 'xl' : 'lg', wrap: true }];
  const message: Node = { type: 'text', text: card.message, size: 'md', wrap: true };
  // 予約の中身が主役のカードは日時・人数などの行の次に文章を、文章が主役のカードは見出しの次に文章を置く。
  if (['reservation_created', 'reservation_24h', 'waitlist_invited'].includes(trigger)) body.push(...details(trigger), message);
  else body.push(message, ...details(trigger));
  return JSON.stringify({ type: 'bubble',
    body: { type: 'box', layout: 'vertical', spacing: 'md', contents: body },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: buttons(trigger, card) } });
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : 1)) : item);
}
/** この画面で作ったカードだけを読み戻す。手を加えたカードは null にし、中身を作り替えない。 */
export function readRestaurantFollowupCard(trigger: RestaurantFollowupTrigger, messageType: string, content: unknown): RestaurantFollowupCard | null {
  if (messageType !== 'flex') return null;
  try {
    const value = (typeof content === 'string' ? JSON.parse(content) : content) as { body: { contents: Node[] }; footer: { contents: Array<{ action: { uri?: string } }> } };
    const texts = value.body.contents.filter(node => node.type === 'text');
    const uri = value.footer.contents[0]?.action.uri ?? '';
    const card: RestaurantFollowupCard = { heading: String(texts[0]?.text ?? ''), message: String(texts[1]?.text ?? ''),
      reviewUrl: trigger === 'review_request' && uri !== RESTAURANT_REVIEW_URL_TOKEN ? uri : '',
      couponId: trigger === 'anniversary_before' && uri.startsWith('https://liff.line.me/') ? new URL(uri).searchParams.get('couponId') ?? '' : '' };
    return canonical(value) === canonical(JSON.parse(buildRestaurantFollowupCard(trigger, card))) ? card : null;
  } catch { return null; }
}

export interface RestaurantFollowupPart { messageType: string; messageContent: string }
export function initialRestaurantFollowupParts(trigger: RestaurantFollowupTrigger, options: { reviewUrl?: string | null } = {}): RestaurantFollowupPart[] {
  return [{ messageType: 'flex', messageContent: buildRestaurantFollowupCard(trigger, initialRestaurantFollowupCard(trigger, options)) }];
}
/** 来店フォローを使わない店の、予約直後の確認カード。フォローの「予約したとき」と同じ形に、予約の値を入れて返す。 */
export function buildRestaurantConfirmationCard(values: { storeName: string; datetime: string; guests: string; courseName: string | null; bookingUrl: string }): { altText: string; contents: Record<string, unknown> } {
  const card = initialRestaurantFollowupCard('reservation_created');
  const filled: Record<string, string> = {
    [token('restaurant_visit_datetime')]: values.datetime, [token('restaurant_visit_guests')]: values.guests,
    [token('restaurant_course')]: values.courseName?.trim() ?? '', '{{var.store_name}}': values.storeName, [token('restaurant_booking_url')]: values.bookingUrl,
  };
  // 差し込みだけの文字を値に置き換える。値の中に同じ形の文字があっても、もう一度は置き換えない。
  const contents = JSON.parse(buildRestaurantFollowupCard('reservation_created', card), (_key, value: unknown) =>
    typeof value === 'string' && Object.hasOwn(filled, value) ? filled[value] : value) as { body: { contents: Node[] } } & Record<string, unknown>;
  contents.body.contents = contents.body.contents.filter(node => !(node.layout === 'baseline' && (node.contents as Node[]).some(item => item.text === '')));
  return { altText: `${card.heading} ${values.datetime}${values.guests}`, contents };
}
/** カードを出せない場所で使う文字だけの見本。差し込みは見本の値にする。 */
export function restaurantFollowupSampleText(trigger: RestaurantFollowupTrigger): string {
  const { heading, message } = COPY[trigger];
  return `${heading}\n${message}`.replace(/\{\{var\.([a-z0-9_]+)\}\}/g, (all, key: string) => isRestaurantFollowupVariable(key) ? RESTAURANT_FOLLOWUP_VARIABLES[key].sample : all);
}
/** これまでの初期の文。保存済みの内容がこのままの店にだけ、新しい文面を案内する。 */
const FORMER_INITIAL_TEXTS: Record<RestaurantFollowupTrigger, readonly string[]> = {
  reservation_created: ['ご予約ありがとうございます。当日のご来店をお待ちしています。', '予約が入りました。'],
  reservation_24h: ['明日はご予約の日です。お気をつけてお越しください。', '{{name}}さん、{{var.reservation_datetime}}のご予約の確認です。'],
  reservation_2h: ['本日はご予約ありがとうございます。お待ちしています。', 'ご来店をお待ちしています。'],
  post_visit: ['本日はご来店ありがとうございました。またのお越しをお待ちしています。', 'ご来店ありがとうございました。'],
  review_request: ['よろしければ口コミの投稿をお願いします。', 'よろしければ口コミをお寄せください。'],
  waitlist_invited: ['お席のご用意ができました。ご案内します。\nこの時間で予約する：{{var.waitlist_book_url}}\n今回は見送る：{{var.waitlist_decline_url}}', 'お席のご用意ができました。ご案内します。', '空きが出ました。\nこの時間で予約する：{{var.waitlist_book_url}}\n今回は見送る：{{var.waitlist_decline_url}}'],
  anniversary_before: ['もうすぐお誕生日ですね。お祝いのご用意はいかがですか。', 'もうすぐ記念日ですね。お祝いのご用意はいかがですか。', 'もうすぐ記念日ですね。ご来店をお待ちしています。'],
};
/** 店が書き換えていない、これまでの初期の文か。自動で付く返事の入口は数えない。 */
export function isFormerRestaurantFollowupInitial(trigger: RestaurantFollowupTrigger, parts: readonly RestaurantFollowupPart[]): boolean {
  const added = new Set(requiredRestaurantFollowupParts(trigger, '').map(part => canonicalContent(part)));
  const own = parts.filter(part => !added.has(canonicalContent(part)));
  if (own.length !== 1) return false;
  const former = FORMER_INITIAL_TEXTS[trigger];
  if (own[0].messageType === 'text') return former.includes(own[0].messageContent.trim());
  return trigger === 'reservation_24h' && former.some(text => canonicalContent(own[0]) === canonicalContent(formerConfirmation(text)));
}
/** 前日の確認だけは、返事のボタンと1枚にした形でも保存されている。 */
function formerConfirmation(text: string): RestaurantFollowupPart {
  const part = requiredRestaurantFollowupParts('reservation_24h', '')[0];
  const bubble = JSON.parse(part.messageContent) as { body: { contents: Node[] } };
  bubble.body.contents = [{ type: 'text', text, wrap: true }];
  return { messageType: 'flex', messageContent: JSON.stringify(bubble) };
}
function canonicalContent(part: RestaurantFollowupPart): string {
  if (part.messageType === 'text') return part.messageContent.trim();
  try { return canonical(JSON.parse(part.messageContent)); } catch { return part.messageContent; }
}
