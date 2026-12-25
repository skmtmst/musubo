import { describe, expect, it } from 'vitest';
import { convertBroadcastAsset, validateAssetPayload } from './broadcast-asset-conversion.js';
import { couponPresentation, defaultCouponInstructions } from './coupon-presentation.js';

const legacy = { assetId: 'coupon-1', title: '以前の券', description: 'お店で見せてください', startsAt: '2026-10-01T00:00', endsAt: '2026-11-30T23:59', oncePerFriend: true };
const extended = { ...legacy, couponType: 'discount', discount: { mode: 'amount', amountYen: 500 }, conditions: '3,000円以上のお支払いで利用可能', code: { text: 'AUTUMN500' }, instructions: defaultCouponInstructions() };

function flex(payload: typeof legacy & Record<string, unknown>) {
  const result = convertBroadcastAsset('coupon', '管理用の名前', payload);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error);
  return JSON.parse(result.message.messageContent);
}

type Node = { type?: string; text?: string; contents?: Node[] };
/** カードの札の文字。札は色の箱に入っている。 */
const badgesOf = (card: { body: { contents: Node[] } }) => card.body.contents[0].contents?.map(item => item.contents?.[0]?.text) ?? [];
const textsOf = (nodes: Node[]) => nodes.filter(item => item.type === 'text').map(item => item.text);

describe('クーポンの追加情報', () => {
  const open = { type: 'uri', label: 'クーポンを見る', uri: 'https://liff.line.me/{{liff_id}}/?page=coupons&couponId=coupon-1' };

  it('旧クーポンは新しい値を補完せず、名前・説明・期限だけを出す。押しても使用済みにしない', () => {
    const snapshot = JSON.stringify(legacy), card = flex(legacy);
    expect(card).toEqual({ type: 'bubble', body: { type: 'box', layout: 'vertical', spacing: 'md', contents: [
      { type: 'text', text: '以前の券', weight: 'bold', wrap: true },
      { type: 'text', text: 'お店で見せてください', wrap: true },
      { type: 'separator' },
      { type: 'text', text: '期限　11/30（月）23:59 まで', size: 'sm', weight: 'bold', wrap: true },
    ], action: open }, footer: { type: 'box', layout: 'vertical', contents: [{ type: 'button', style: 'primary', color: '#2E7A45', action: open }] } });
    expect(JSON.stringify(card)).not.toContain('postback');
    expect(JSON.stringify(legacy)).toBe(snapshot);
    expect(validateAssetPayload('coupon', { ...legacy, title: 'あ'.repeat(61), instructions: 'あ'.repeat(501) })).toBeNull();
  });

  it('カードは札・名前・金額・期限・条件。コード・ガイドは詳細で見せる', () => {
    expect(validateAssetPayload('coupon', extended)).toBeNull();
    const card = flex(extended), texts = JSON.stringify(card.body.contents);
    expect(badgesOf(card)).toEqual(['割引', '1回のみ使用可能']);
    expect(textsOf(card.body.contents)).toEqual(['以前の券', '500 円引き', '期限　11/30（月）23:59 まで', '条件　3,000円以上のお支払いで利用可能']);
    for (const hidden of ['AUTUMN500', 'お会計の際', 'お店で見せてください']) expect(texts).not.toContain(hidden);
    expect(card.footer.contents[0].action).toEqual(open);
    expect(couponPresentation(extended, '名前')).toMatchObject({ conditions: extended.conditions, code: 'AUTUMN500', instructions: extended.instructions, periodLong: '2026年10月1日 0:00 〜 2026年11月30日 23:59' });
  });

  it('画像は正方形で出し、押すとクーポンが開く。使ったときのタグはボタンへ付けない', () => {
    const card = flex({ ...extended, imageUrl: 'https://example.com/a.png', tapExtras: { tagIds: ['t1'] } });
    expect(card.hero).toEqual({ type: 'image', url: 'https://example.com/a.png', size: 'full', aspectRatio: '1:1', aspectMode: 'cover', action: open });
    expect(JSON.stringify(card)).not.toContain('tapExtras');
  });

  it.each([
    ['free', undefined, '無料', ''],
    ['present', undefined, 'プレゼント', ''],
    ['other', undefined, 'その他', ''],
    ['cashback', { mode: 'amount', amountYen: 1000 }, 'キャッシュバック', '1,000 円キャッシュバック'],
    ['cashback', { mode: 'percent', percent: 100 }, 'キャッシュバック', '100%キャッシュバック'],
    ['cashback', { mode: 'none' }, 'キャッシュバック', ''],
  ])('クーポンタイプ %s %j の札と金額', (couponType, cashback, kindLabel, benefit) => {
    const payload = { ...extended, couponType, discount: { mode: 'none' }, ...(cashback ? { cashback } : {}) };
    expect(validateAssetPayload('coupon', payload)).toBeNull();
    expect(couponPresentation(payload, '名前')).toMatchObject({ kindLabel, benefit, beforePrice: '' });
    expect(badgesOf(flex(payload))[0]).toBe(kindLabel);
  });

  it.each([
    { cashback: { mode: 'amount', amountYen: 0 } }, { cashback: { mode: 'amount', amountYen: 10_000_000 } },
    { cashback: { mode: 'percent', percent: 0 } }, { cashback: { mode: 'percent', percent: 101 } },
    { cashback: { mode: 'percent', percent: 1.5 } }, { cashback: { mode: 'other' } }, { cashback: 'amount' },
    { couponType: 'free', cashback: { mode: 'amount', amountYen: 100 } }, { couponType: 'gift' },
  ])('キャッシュバックとタイプの誤りを保存と配信の両方で止める: %j', (patch) => {
    const payload = { ...extended, couponType: 'cashback', discount: { mode: 'none' }, ...patch };
    expect(validateAssetPayload('coupon', payload)).not.toBeNull();
    expect(convertBroadcastAsset('coupon', '名前', payload).ok).toBe(false);
  });

  it.each([
    [{ discount: { mode: 'amount', amountYen: NaN } }, '—', ''],
    [{ discount: { mode: 'percent', percent: NaN } }, '—', ''],
    [{ discount: { mode: 'price', beforeYen: NaN, afterYen: NaN } }, '—', ''],
    [{ discount: { mode: 'price', beforeYen: 1000, afterYen: NaN } }, '—', '1,000 円'],
    [{ couponType: 'cashback', discount: { mode: 'none' }, cashback: { mode: 'amount', amountYen: NaN } }, '—', ''],
    [{ couponType: 'cashback', discount: { mode: 'none' }, cashback: { mode: 'percent', percent: undefined } }, '—', ''],
  ])('作成中の見本は、数が未入力の時に NaN ではなく「—」を出す: %j', (patch, benefit, beforePrice) => {
    const view = couponPresentation({ ...extended, ...patch }, '名前');
    expect(view).toMatchObject({ benefit, beforePrice });
    expect(JSON.stringify(view)).not.toContain('NaN');
  });

  it.each([
    [{ mode: 'percent', percent: 20 }, '20%引き', ''],
    [{ mode: 'price', beforeYen: 1000, afterYen: 0 }, '0 円', '1,000 円'],
    [{ mode: 'none' }, '', ''],
  ])('割引形式と金額なしを共通の表示にする: %j', (discount, benefit, beforePrice) => {
    const payload = { ...extended, discount };
    expect(validateAssetPayload('coupon', payload)).toBeNull();
    expect(couponPresentation(payload, '名前')).toMatchObject({ benefit, beforePrice });
    const card = flex(payload);
    if (beforePrice) expect(card.body.contents.find((item: { text: string }) => item.text === beforePrice)).toMatchObject({ decoration: 'line-through' });
  });

  it('種類・コード非表示と無制限を保持する', () => {
    const payload = { ...extended, couponType: 'none', discount: { mode: 'none' }, code: null, oncePerFriend: false };
    expect(validateAssetPayload('coupon', payload)).toBeNull();
    const card = flex(payload), text = JSON.stringify(card);
    expect(badgesOf(card)).toEqual(['期間中は何回でも']);
    expect(text).not.toContain('AUTUMN500');
    expect(text).not.toContain('円引き');
    expect(defaultCouponInstructions(false)).toContain('何回でも');
  });

  it.each([
    { couponType: 'cashback' }, { title: 'あ'.repeat(61) }, { conditions: 'あ'.repeat(31) },
    { conditions: 30 }, { instructions: 'あ'.repeat(501) }, { instructions: 500 },
    { code: {} }, { code: { text: '' } }, { code: { text: 'a\nb' } }, { code: { text: 'a'.repeat(101) } },
    { discount: { mode: 'amount', amountYen: 0 } }, { discount: { mode: 'amount', amountYen: 10_000_000 } },
    { discount: { mode: 'amount', amountYen: 1.5 } }, { discount: { mode: 'amount', amountYen: '500' } },
    { discount: { mode: 'percent', percent: 0 } }, { discount: { mode: 'percent', percent: 100 } },
    { discount: { mode: 'price', beforeYen: 100, afterYen: 100 } }, { discount: { mode: 'price', beforeYen: 100, afterYen: -1 } },
    { discount: { mode: 'other' } }, { couponType: 'none' },
  ])('不正な新しい設定を保存と配信の両方で止める: %j', (patch) => {
    const payload = { ...extended, ...patch };
    expect(validateAssetPayload('coupon', payload)).not.toBeNull();
    expect(convertBroadcastAsset('coupon', '名前', payload).ok).toBe(false);
  });

  it('LIFFがガイドを読むまでは説明なしの形を保存・配信しない', () => {
    for (const instructions of ['案内', 'あ'.repeat(600)]) {
      const payload = { ...legacy, description: '', instructions };
      expect(validateAssetPayload('coupon', payload)).not.toBeNull();
      expect(convertBroadcastAsset('coupon', '名前', payload).ok).toBe(false);
    }
  });

  it('新しい表示でも抽選拒否・期間・利用回数の検査を外さない', () => {
    for (const patch of [{ lottery: true }, { endsAt: legacy.startsAt }, { maxUsesPerFriend: 0 }]) {
      expect(validateAssetPayload('coupon', { ...extended, ...patch })).not.toBeNull();
    }
  });
});
