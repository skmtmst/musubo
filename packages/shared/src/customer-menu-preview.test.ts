import { expect, it } from 'vitest';
import { DEFAULT_CUSTOMER_LOOK } from './customer-look.js';
import { MENU_PREVIEW_CONFIG, readMenuPreviewConfig, type MenuPreviewConfig } from './customer-menu-preview.js';

const data = 'data:image/png;base64,AAAA';
const config: MenuPreviewConfig = {
  type: MENU_PREVIEW_CONFIG, look: DEFAULT_CUSTOMER_LOOK, storeName: '見本店', view: 'list',
  item: { kind: 'course', name: 'コース', price: null, description: null, durationMinutes: null, servicePeriods: ['dinner'], allergens: [],
    photos: [{ id: 'media-1', url: data, x: 10, y: 90 }] },
};

it('編集中の内容を通し、写真の元の番号は渡さない', () => {
  expect(readMenuPreviewConfig(config)).toEqual({ ...config, item: { ...config.item, photos: [{ id: 'sample-photo-1', url: data, x: 10, y: 90 }] } });
});

it('外の URL の写真は捨てる', () => {
  const photos = ['https://example.test/a.jpg', 'data:image/svg+xml;base64,AAAA', 'javascript:alert(1)'].map((url) => ({ id: 'a', url, x: 50, y: 50 }));
  expect(readMenuPreviewConfig({ ...config, item: { ...config.item, photos } })?.item.photos).toEqual([]);
});

it.each([
  null, {}, { ...config, type: 'other' }, { ...config, view: 'edit' }, { ...config, look: { preset: 'x' } }, { ...config, item: null },
  { ...config, item: { ...config.item, kind: 'x' } }, { ...config, item: { ...config.item, price: '100' } },
  { ...config, item: { ...config.item, allergens: [1] } }, { ...config, item: { ...config.item, description: 'あ'.repeat(2001) } },
])('形の違う内容は受けない %#', (value) => { expect(readMenuPreviewConfig(value)).toBeNull(); });
