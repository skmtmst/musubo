import { describe, expect, it } from 'vitest';
import { BUNDLE_PRESETS, hasStaffAccess, keysToScopeLevels, SCOPE_ITEMS, scopeLevelsToKeys } from './staff-permissions.js';

const ids = ['restaurant_inventory', 'restaurant_google', 'restaurant_menu', 'restaurant_tables', 'restaurant_line_followup'];
const keys = ['inventory', 'google', 'menu', 'tables', 'line-followup'].map(name => `/restaurant-test/${name}`);

describe('飲食5画面の役割別の鍵', () => {
  it.each([
    ['administrator', ['edit', 'edit', 'edit', 'edit', 'edit']],
    ['operations', ['edit', 'edit', 'edit', 'edit', 'edit']],
    ['reception', ['view', 'none', 'view', 'view', 'none']],
    ['view_only', ['view', 'view', 'view', 'view', 'view']],
  ] as const)('%sは確定した既定で見る・変えるを選べる', (bundle, expected) => {
    const levels = BUNDLE_PRESETS[bundle].levels;
    expect(ids.map(id => levels[id])).toEqual(expected);
    const granted = scopeLevelsToKeys(levels);
    keys.forEach((key, i) => {
      const subject = { role: 'staff', permissionKeys: granted.edit, viewPermissionKeys: granted.view };
      expect(hasStaffAccess(subject, key, true)).toBe(expected[i] !== 'none');
      expect(hasStaffAccess(subject, key)).toBe(expected[i] === 'edit');
    });
  });
  it.each(['operations', 'reception'] as const)('%sは飲食店の予約を変更できる', bundle => {
    const granted = scopeLevelsToKeys(BUNDLE_PRESETS[bundle].levels);
    expect(granted.edit).toContain('/restaurant-test/reservations');
  });
  it('個別の5行を独立に保存・復元し、出さないを役割既定で復活させない', () => {
    expect(ids.map(id => SCOPE_ITEMS.find(item => item.id === id)?.keys)).toEqual(keys.map(key => [key]));
    for (const id of ids) for (const level of ['edit', 'view', 'none'] as const) {
      const granted = scopeLevelsToKeys({ [id]: level });
      expect(keysToScopeLevels(granted.edit, granted.view)[id]).toBe(level);
      expect(granted.edit.length + granted.view.length).toBe(level === 'none' ? 0 : 1);
    }
  });
});
