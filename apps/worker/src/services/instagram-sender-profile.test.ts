import { describe, expect, it, vi } from 'vitest';

vi.mock('@line-crm/db', () => ({}));

describe('instagram-sender-profile module initialization', () => {
  it('@line-crm/db を部分モックした試験から読み込まれてもモジュール評価時に落ちない', async () => {
    const mod = await import('./instagram-sender-profile.js');
    expect(mod.formatInstagramSenderName('shop_guest', 'Shop Guest')).toBe('@shop_guest');
    expect(mod.formatInstagramSenderName(null, null)).toBe('Instagramユーザー');
  });
});
