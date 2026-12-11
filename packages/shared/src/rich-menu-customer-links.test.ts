import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { richMenuUriError } from './rich-menu.js';

it.each([
  'https://stg-admin.musubo.jp/', 'https://admin.musubo.jp/booking',
  'http://admin.musubo.jp/coupons', 'https://ADMIN.musubo.jp.:443/visit-stamps',
  'https://nen-line-stg-admin.pages.dev/', 'https://preview.nen-line-stg-admin.pages.dev/',
  'https://nen-line-admin-98712679.pages.dev/', 'https://preview.nen-line-admin-98712679.pages.dev/',
  '/booking', '/coupons', '/visit-stamps', '//admin.musubo.jp/',
])('お客さまのリッチメニューに管理画面URLを許可しない: %s', uri => {
  expect(richMenuUriError(uri)).not.toBeNull();
});
it.each([
  'https://liff.line.me/shop/?page=coupons', 'https://liff.line.me/shop/?page=visit-stamps',
  'https://liff.line.me/shop/?page=restaurant&token=test-only',
  'https://shop.example.test/booking', 'https://www.google.com/maps/search/?api=1&query=shop',
  'https://admin.musubo.jp.example.test/', 'https://example.test/admin.musubo.jp',
  'tel:0300005678', 'mailto:info@example.test',
])('お客さまが使えるURLや電話・メールは許可する: %s', uri => {
  expect(richMenuUriError(uri)).toBeNull();
});

it.each(['wrangler.toml', 'wrangler.staging.toml'])('配備設定 %s の管理画面ホストも必ず拒否する', file => {
  const config = readFileSync(new URL(`../../../apps/worker/${file}`, import.meta.url), 'utf8');
  const urls = [...config.matchAll(/^ADMIN_(?:PUBLIC_URL|ORIGIN)\s*=\s*"([^"]+)"/gm)]
    .flatMap(match => match[1].split(','));
  const projects = [...config.matchAll(/^ADMIN_PAGES_PROJECT\s*=\s*"([^"]+)"/gm)]
    .map(match => `https://${match[1]}.pages.dev/`);
  expect(urls.length).toBeGreaterThan(0);
  for (const url of [...urls, ...projects]) expect(richMenuUriError(url), url).not.toBeNull();
});
