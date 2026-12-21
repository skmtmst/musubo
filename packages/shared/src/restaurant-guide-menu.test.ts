import { describe, expect, it } from 'vitest';
import { RESTAURANT_GUIDE_MENUS, RESTAURANT_GUIDE_MENU_IDS, RESTAURANT_GUIDE_MENU_LOOKS, restaurantGuideMenuFor } from './restaurant-guide-menu.js';

const targets = (id: keyof typeof RESTAURANT_GUIDE_MENUS) => RESTAURANT_GUIDE_MENUS[id].areas.map(area => area.target);

describe('事前確認の答えに合うリッチメニューの形', () => {
  it('まだ答えていない店と、両方使う店には、元の5つの形を出す', () => {
    for (const look of RESTAURANT_GUIDE_MENU_LOOKS) {
      expect(restaurantGuideMenuFor(look, null)).toBe(look);
      expect(restaurantGuideMenuFor(look, { coupons: true, visitStamps: true })).toBe(look);
    }
  });

  it.each([
    [{ coupons: false, visitStamps: true }],
    [{ coupons: false, visitStamps: false }],
    [{ coupons: true, visitStamps: false }],
  ])('使わないと答えたボタンは、どの見た目でも出さない %j', uses => {
    for (const look of RESTAURANT_GUIDE_MENU_LOOKS) {
      const shown = targets(restaurantGuideMenuFor(look, uses));
      if (!uses.coupons) expect(shown).not.toContain('coupon');
      if (!uses.visitStamps) expect(shown).not.toContain('stamp');
      expect(shown).toContain('booking');
    }
  });

  it('クーポンを使う店は、来店ポイントを使わなくてもクーポンのボタンを残す', () => {
    for (const look of RESTAURANT_GUIDE_MENU_LOOKS) expect(targets(restaurantGuideMenuFor(look, { coupons: true, visitStamps: false }))).toContain('coupon');
  });

  it('どの形も、絵の全面（2500×1686）を重なりなく使い切る', () => {
    for (const id of RESTAURANT_GUIDE_MENU_IDS) {
      const areas: readonly { target: string; x: number; y: number; width: number; height: number }[] = RESTAURANT_GUIDE_MENUS[id].areas;
      expect(areas.reduce((sum, area) => sum + area.width * area.height, 0), id).toBe(2500 * 1686);
      for (const area of areas) {
        expect(area.x + area.width, id).toBeLessThanOrEqual(2500);
        expect(area.y + area.height, id).toBeLessThanOrEqual(1686);
      }
      for (const [index, a] of areas.entries()) for (const b of areas.slice(index + 1)) {
        const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
        expect(apart, `${id}: ${a.target} と ${b.target}`).toBe(true);
      }
    }
  });

  it('電話のボタンは足さない（元から電話のある夜の型だけ）', () => {
    for (const id of RESTAURANT_GUIDE_MENU_IDS) expect(targets(id).includes('phone'), id).toBe(id.startsWith('night'));
  });
});
