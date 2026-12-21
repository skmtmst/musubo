import { describe, expect, it } from 'vitest';
import { FEATURE_CATALOG, REQUIRED_FEATURE_IDS, featureIsRequired } from './feature-catalog.js';
import { MENU_SECTION_CATALOG, expectedMenuItemOrder } from './menu-catalog.js';
import {
  RESTAURANT_DEFAULT_OFF_FEATURES,
  RESTAURANT_MENU_LAYOUT,
  expectedRestaurantMenuItemOrder,
  restaurantDefaultFeatures,
} from './restaurant-menu-layout.js';

/*
 * 1204-1205 A35・A38：旧「流入と計測」は「友だち追加URL」。
 * 標準・飲食店のどちらでも「配信」の「友だち追加時」のすぐ下に置く消せない項目で、
 * 「成果と分析」には置かない（2か所に出さない）。
 */
describe('友だち追加URL（inflow）の置き場所と消せない扱い', () => {
  it('標準の並び：配信の「友だち追加時」のすぐ下にあり、消せない', () => {
    const delivery = MENU_SECTION_CATALOG.find((section) => section.id === 'delivery')!;
    const ids = delivery.items.map((item) => item.id);
    expect(ids.indexOf('inflow')).toBe(ids.indexOf('friend-add-settings') + 1);
    const inflow = delivery.items.find((item) => item.id === 'inflow')!;
    expect(inflow.required).toBe(true);
    expect('featureKey' in inflow ? inflow.featureKey : undefined).toBeUndefined();
    const results = MENU_SECTION_CATALOG.find((section) => section.id === 'results')!;
    expect(results.items.map((item) => item.id)).not.toContain('inflow');
    expect(MENU_SECTION_CATALOG.flatMap((section) => section.items).filter((item) => item.id === 'inflow')).toHaveLength(1);
  });

  it('飲食店の並び：同じく配信の「友だち追加時」のすぐ下にある', () => {
    const delivery = RESTAURANT_MENU_LAYOUT.find((section) => section.id === 'delivery')!;
    const ids = [...delivery.itemIds] as string[];
    expect(ids.indexOf('inflow')).toBe(ids.indexOf('friend-add-settings') + 1);
    const results = RESTAURANT_MENU_LAYOUT.find((section) => section.id === 'results')!;
    expect([...results.itemIds] as string[]).not.toContain('inflow');
  });

  it('保存する並びの検査（サーバー）も新しい置き場所を正解にする', () => {
    const none = new Set<string>();
    expect(expectedMenuItemOrder(none).delivery).toContain('inflow');
    expect(expectedMenuItemOrder(none).results).not.toContain('inflow');
    expect(expectedRestaurantMenuItemOrder(none).delivery).toContain('inflow');
    expect(expectedRestaurantMenuItemOrder(none).results).not.toContain('inflow');
  });

  it('inflow_tracking は消せない機能で、飲食店の初期値でもオフにしない', () => {
    expect(featureIsRequired('inflow_tracking')).toBe(true);
    expect(REQUIRED_FEATURE_IDS).toEqual(['inflow_tracking']);
    expect(FEATURE_CATALOG.find((entry) => entry.featureId === 'inflow_tracking')?.defaultEnabled).toBe(true);
    expect(RESTAURANT_DEFAULT_OFF_FEATURES as readonly string[]).not.toContain('inflow_tracking');
    expect(restaurantDefaultFeatures().inflow_tracking).toBe(true);
    expect(featureIsRequired('mileage')).toBe(false);
  });
});
