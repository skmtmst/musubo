import { describe, it, expect } from 'vitest';
import { HASHED_ASSET_PATH, IMMUTABLE_CACHE_CONTROL, withImmutableCache } from './asset-cache.js';

const SHORT = 'public, max-age=0, must-revalidate';
const response = (status: number) => new Response('x', { status, headers: { 'Cache-Control': SHORT } });

describe('指紋付きのファイルは長く使い回させる', () => {
  it('/assets/ 直下の指紋付き js・css だけを対象にする', () => {
    expect(['/assets/main-DtLZm_7L.js', '/assets/index-BTDI6Tzp.css'].every(p => HASHED_ASSET_PATH.test(p))).toBe(true);
    expect(['/assets/nen/rich-menu-v2.jpg', '/', '/assets/main.js', '/liff/main-DtLZm_7L.js'].some(p => HASHED_ASSET_PATH.test(p))).toBe(false);
  });

  it('見つかった応答だけ長く使い回す指定にし、見つからない応答はそのまま返す', () => {
    expect(withImmutableCache(response(200)).headers.get('Cache-Control')).toBe(IMMUTABLE_CACHE_CONTROL);
    expect(withImmutableCache(response(404)).headers.get('Cache-Control')).toBe(SHORT);
  });
});
