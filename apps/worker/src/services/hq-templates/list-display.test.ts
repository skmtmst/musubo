import { describe, expect, it } from 'vitest';
import { templateCouponFacts } from './list-display.js';

const message = { schemaVersion: 1, template: { id: 'hq-coupon', name: '特典', category: 'general', messageType: 'text', messageContent: '', carouselActionsJson: null, carouselTapLimitMode: 'none', carouselTapLimitText: null, questionJson: null, questionStatus: 'draft' }, media: [] };

describe('統括のクーポン一覧の列（タイプ・使える期間）', () => {
  it('クーポンのひな形は、タイプと期間だけを返す', () => {
    const definition = { ...message, asset: { kind: 'coupon', payload: { description: '割引', couponType: 'discount', startsAt: '2030-01-01T00:00', endsAt: '2030-12-31T23:59' } } };
    expect(templateCouponFacts('template', JSON.stringify(definition))).toEqual({ coupon_type: 'discount', starts_at: '2030-01-01T00:00', ends_at: '2030-12-31T23:59' });
  });
  it('クーポンでないひな形・読めない内容は null', () => {
    expect(templateCouponFacts('template', JSON.stringify(message))).toBeNull();
    expect(templateCouponFacts('tag', JSON.stringify(message))).toBeNull();
    expect(templateCouponFacts('template', '{')).toBeNull();
    expect(templateCouponFacts('template', null)).toBeNull();
  });
});
