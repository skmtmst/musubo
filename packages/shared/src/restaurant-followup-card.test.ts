import { describe, expect, it } from 'vitest';
import { RESTAURANT_FOLLOWUP_LABELS, type RestaurantFollowupTrigger } from './restaurant-followup.js';
import { requiredRestaurantFollowupParts } from './line-message-parts.js';
import {
  buildRestaurantConfirmationCard, buildRestaurantFollowupCard, initialRestaurantFollowupCard, initialRestaurantFollowupParts, isFormerRestaurantFollowupInitial,
  isRestaurantFollowupVariable, RESTAURANT_REVIEW_URL_TOKEN, readRestaurantFollowupCard, restaurantFollowupSampleText, restaurantReviewUrlError,
} from './restaurant-followup-card.js';

const TRIGGERS = Object.keys(RESTAURANT_FOLLOWUP_LABELS) as RestaurantFollowupTrigger[];
const REVIEW = 'https://search.google.com/local/writereview?placeid=abc';

describe('来店フォローのカード', () => {
  it.each(TRIGGERS)('作ったカードを同じ内容で読み戻す: %s', trigger => {
    const card = { ...initialRestaurantFollowupCard(trigger, { reviewUrl: REVIEW }), heading: '見出し\n2行目 "引用"', message: '文章\\と{{name}}', couponId: trigger === 'anniversary_before' ? 'coupon 1/あ' : '' };
    expect(readRestaurantFollowupCard(trigger, 'flex', buildRestaurantFollowupCard(trigger, card))).toEqual(card);
  });
  it.each(TRIGGERS)('手を加えたカードは読み戻さず、この画面で作り替えない: %s', trigger => {
    const value = JSON.parse(buildRestaurantFollowupCard(trigger, initialRestaurantFollowupCard(trigger)));
    value.body.contents.push({ type: 'text', text: '店が足した行' });
    expect(readRestaurantFollowupCard(trigger, 'flex', JSON.stringify(value))).toBeNull();
    const recolored = JSON.parse(buildRestaurantFollowupCard(trigger, initialRestaurantFollowupCard(trigger)));
    recolored.footer.contents[0].color = '#FF0000';
    expect(readRestaurantFollowupCard(trigger, 'flex', recolored)).toBeNull();
    expect(readRestaurantFollowupCard(trigger, 'text', 'お礼の文')).toBeNull();
    expect(readRestaurantFollowupCard(trigger, 'flex', '{')).toBeNull();
  });
  it('前日は3つの返事、キャンセル待ちは2つの入口を必ず持ち、後から付く入口と重ならない', () => {
    for (const trigger of ['reservation_24h', 'waitlist_invited'] as const) {
      expect(requiredRestaurantFollowupParts(trigger, JSON.stringify(initialRestaurantFollowupParts(trigger)))).toEqual([]);
    }
  });
  it('使う差し込みは、送る時に値を用意できる名前だけ', () => {
    const known = ['store_name', 'waitlist_book_url', 'waitlist_decline_url', 'restaurant_going', 'restaurant_change', 'restaurant_cancel'];
    for (const trigger of TRIGGERS) {
      const keys = [...initialRestaurantFollowupParts(trigger)[0].messageContent.matchAll(/\{\{([^{}]+)\}\}/g)].map(match => match[1]);
      for (const key of keys) expect(key.startsWith('var.') && (isRestaurantFollowupVariable(key.slice(4)) || known.includes(key.slice(4))), key).toBe(true);
      expect(restaurantFollowupSampleText(trigger)).not.toContain('{{');
    }
  });
  it('口コミのページが無い内容だけに、未設定の印が残る', () => {
    const needsUrl = (parts: ReturnType<typeof initialRestaurantFollowupParts>) => parts[0].messageContent.includes(RESTAURANT_REVIEW_URL_TOKEN);
    expect(needsUrl(initialRestaurantFollowupParts('review_request'))).toBe(true);
    expect(needsUrl(initialRestaurantFollowupParts('review_request', { reviewUrl: REVIEW }))).toBe(false);
    for (const trigger of TRIGGERS.filter(item => item !== 'review_request')) expect(needsUrl(initialRestaurantFollowupParts(trigger))).toBe(false);
  });
  it.each(['', '  ', 'http://example.com', 'javascript:alert(1)', 'https://localhost', 'https://user:pw@example.com', 'https://example.com/a b', 'https://example.com/{{name}}', `https://example.com/${'a'.repeat(1000)}`])('使えない口コミのURLは理由を返す: %s', value => {
    expect(restaurantReviewUrlError(value)).toMatch(/口コミのページのURL/);
  });
  it.each([REVIEW, 'https://g.page/r/abc/review', 'https://tabelog.com/tokyo/A1301/'])('使える口コミのURLを通す: %s', value => expect(restaurantReviewUrlError(value)).toBeNull());
});

describe('フォローを使わない店の予約直後のカード', () => {
  const values = { storeName: '見本 渋谷店', datetime: '1月3日（日）18時30分から', guests: '2名さま', courseName: 'おまかせコース' as string | null, bookingUrl: 'https://liff.line.me/1/?view=mine' };
  const labels = (courseName: string | null) => (buildRestaurantConfirmationCard({ ...values, courseName }).contents as { body: { contents: Array<{ layout?: string; contents: Array<{ text: string }> }> } })
    .body.contents.filter(node => node.layout === 'baseline').map(node => node.contents.map(item => item.text));
  it('フォローの「予約したとき」と同じ並びで、予約の値を入れる', () => {
    expect(labels('おまかせコース')).toEqual([['日時', values.datetime], ['人数', '2名さま'], ['コース', 'おまかせコース'], ['お店', '見本 渋谷店']]);
    const card = buildRestaurantConfirmationCard(values);
    expect(card.altText).toBe('ご予約が確定しました 1月3日（日）18時30分から2名さま');
    expect(JSON.stringify(card.contents)).not.toContain('{{'); expect(JSON.stringify(card.contents)).toContain(values.bookingUrl);
  });
  it.each([null, '', ' '])('コースが無い予約では、コースの行を出さない: %j', courseName => expect(labels(courseName).map(row => row[0])).toEqual(['日時', '人数', 'お店']));
  it('店名に引用符や差し込みの形の文字があっても、そのまま出す', () => {
    const storeName = '店"{{var.restaurant_course}}\\';
    expect((JSON.stringify(buildRestaurantConfirmationCard({ ...values, storeName }).contents))).toContain(JSON.stringify(storeName).slice(1, -1));
  });
});

describe('これまでの初期の文の見分け', () => {
  const old = '本日はご来店ありがとうございました。またのお越しをお待ちしています。';
  it('書き換えていない文だけを案内の対象にする', () => {
    expect(isFormerRestaurantFollowupInitial('post_visit', [{ messageType: 'text', messageContent: old }])).toBe(true);
    expect(isFormerRestaurantFollowupInitial('post_visit', [{ messageType: 'text', messageContent: `${old}店長より` }])).toBe(false);
    expect(isFormerRestaurantFollowupInitial('review_request', [{ messageType: 'text', messageContent: old }])).toBe(false);
    expect(isFormerRestaurantFollowupInitial('post_visit', [{ messageType: 'text', messageContent: old }, { messageType: 'text', messageContent: '店が足した文' }])).toBe(false);
    expect(isFormerRestaurantFollowupInitial('post_visit', initialRestaurantFollowupParts('post_visit'))).toBe(false);
  });
  it('自動で付いた返事の入口は、店の書き換えに数えない', () => {
    const text = '明日はご予約の日です。お気をつけてお越しください。';
    expect(isFormerRestaurantFollowupInitial('reservation_24h', [{ messageType: 'text', messageContent: text }, ...requiredRestaurantFollowupParts('reservation_24h', '')])).toBe(true);
  });
});
