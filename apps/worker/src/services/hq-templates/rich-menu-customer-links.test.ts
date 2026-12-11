import { expect, it } from 'vitest';
import { ACCOUNT_STYLES, RESTAURANT_GUIDE_MENU_IDS, RESTAURANT_GUIDE_MENUS, INITIAL_MENUS, richMenuUriError } from '@line-crm/shared';
import { parseRichMenuTemplateDefinition } from './rich-menu.js';
import { standardStarter } from '../style-starter-definition.js';
import { initialMenuItems } from '../style-starter-initial-menu.js';
import { validateRichMenuGroupForPublish } from '../../lib/rich-menu-publisher.js';

const adminUris = [
  'https://stg-admin.musubo.jp/', 'https://admin.musubo.jp/booking',
  'http://admin.musubo.jp/coupons', 'https://STG-ADMIN.musubo.jp.:443/visit-stamps',
  'https://nen-line-stg-admin.pages.dev/', 'https://preview.nen-line-stg-admin.pages.dev/',
  'https://nen-line-admin-98712679.pages.dev/',
  'https://nen-line-stg-admin-git.pages.dev/', 'https://codex-development.nen-line-stg-admin-git.pages.dev/',
  '/booking', '/coupons', '/visit-stamps', '//admin.musubo.jp/',
];
function catalog(uri: string) {
  return { schemaVersion: 1, richMenu: {
    id: 'menu', name: '見本', chatBarText: 'メニュー', size: 'large', defaultPageId: 'page',
    pages: [{ id: 'page', name: 'メイン', imageR2Key: 'hq-templates/tenant/image', areas: [{
      id: 'area', label: '予約', bounds: { x: 0, y: 0, width: 2500, height: 1686 },
      actionType: 'uri', intent: 'url', actionData: { uri },
    }] }],
  } };
}
it.each(adminUris)('カタログ定義に管理画面へのリンクを保存できない: %s', uri => {
  expect(() => parseRichMenuTemplateDefinition({ templateVersionId: 'v', definitionJson: JSON.stringify(catalog(uri)) }, 'tenant')).toThrow('INVALID_ACTION');
});
function publishGroup(uri: string): Parameters<typeof validateRichMenuGroupForPublish>[0] {
  return { id: 'menu', size: 'large', chatBarText: 'メニュー', isDefaultForAll: false,
    pages: [{ id: 'page', name: 'メイン', orderIndex: 0, imageR2Key: 'image', imageContentType: null, lineRichMenuId: null,
      areas: [{ label: '予約', bounds: { x: 0, y: 0, width: 2500, height: 1686 }, actionType: 'uri', intent: 'url', actionData: { uri } }] }],
  };
}
it.each(adminUris)('公開時も管理画面へのリンクを拒否: %s', uri => {
  expect(richMenuUriError(uri)).not.toBeNull();
  expect(() => validateRichMenuGroupForPublish(publishGroup(uri)))
    .toThrow(uri.startsWith('/') ? 'URLの形が正しくありません' : '管理画面のURLは使えません');
});
it.each(['https://shop.example.test/booking', 'https://admin.musubo.jp.example.test/', 'https://example.test/admin.musubo.jp'])('お店の公開URLは保つ: %s', uri => {
  expect(richMenuUriError(uri)).toBeNull();
  expect(() => validateRichMenuGroupForPublish(publishGroup(uri))).not.toThrow();
  expect(() => parseRichMenuTemplateDefinition({ templateVersionId: 'v', definitionJson: JSON.stringify(catalog(uri)) }, 'tenant')).not.toThrow();
});
it.each(ACCOUNT_STYLES)('%s の標準・初期見本の全領域に管理URLを定義しない', style => {
  const definitions = [standardStarter(style).items, initialMenuItems(style)];
  let menus = 0;
  for (const items of definitions) for (const item of items.filter(item => item.kind === 'rich_menu')) {
    menus++;
    expect(item.buttons?.length).toBeGreaterThan(0);
    for (const button of item.buttons ?? []) if (button.actionType === 'uri') {
      expect(richMenuUriError(button.actionData ?? ''), `${style}:${button.label}`).toBeNull();
    }
  }
  expect(menus).toBeGreaterThanOrEqual(2);
});
it.each(RESTAURANT_GUIDE_MENU_IDS)('飲食店 %s の全領域は顧客用の対象だけを指定する', preset => {
  const targets = new Set([...INITIAL_MENUS.restaurant.buttons.map(button => button.target), 'coupon', 'stamp', 'phone']);
  for (const area of RESTAURANT_GUIDE_MENUS[preset].areas) expect(targets.has(area.target)).toBe(true);
});
