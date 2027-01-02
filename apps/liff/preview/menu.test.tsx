// @vitest-environment happy-dom
import { DEFAULT_CUSTOMER_LOOK, MENU_PREVIEW_CONFIG, PREVIEW_CONFIG, type MenuPreviewConfig } from '@line-crm/shared';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setLiffContext } from '../src/lib/liff-auth.js';
import { MenuPreview } from './menu.js';
import { createPreviewTransport } from './transport.js';

const config: MenuPreviewConfig = {
  type: MENU_PREVIEW_CONFIG, look: DEFAULT_CUSTOMER_LOOK, storeName: '見本店', view: 'list',
  item: { kind: 'course', name: '入力中のコース', price: 5000, description: null, durationMinutes: 90, servicePeriods: ['dinner'], allergens: [], photos: [] },
};
const edit = (item: Partial<MenuPreviewConfig['item']>, view: MenuPreviewConfig['view'] = 'list') => ({ ...config, view, item: { ...config.item, ...item } });
beforeEach(() => {
  setLiffContext({ liffId: 'sample-liff', lineUserId: 'sample-user', idToken: 'sample-not-a-token' });
  vi.stubGlobal('fetch', vi.fn(createPreviewTransport({ type: PREVIEW_CONFIG, kind: 'restaurant', look: DEFAULT_CUSTOMER_LOOK, accountName: '見本店' })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('入力を変えるとその場で変わり、詳細を開いても管理画面の履歴を増やさない', () => {
  const onView = vi.fn();
  const push = vi.spyOn(window.history, 'pushState');
  const view = render(<MenuPreview config={config} onView={onView} />);
  expect(screen.getByRole('heading', { name: '入力中のコース' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /詳細を見る/ })).toBeNull();
  view.rerender(<MenuPreview config={edit({ name: '直したコース', description: '全8品' })} onView={onView} />);
  fireEvent.click(screen.getByRole('button', { name: '直したコースの詳細を見る' }));
  expect(onView).toHaveBeenLastCalledWith('detail');
  view.rerender(<MenuPreview config={edit({ name: '直したコース', description: '全8品' }, 'detail')} onView={onView} />);
  expect(screen.getByRole('dialog', { name: '直したコース' })).toBeTruthy();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '閉じる' }));
  expect(onView).toHaveBeenLastCalledWith('list');
  expect(push).not.toHaveBeenCalled();
  push.mockRestore();
});

it('値段が空なら0円と出さず、種類を単品に変えると単品のタブへ移る', () => {
  const view = render(<MenuPreview config={edit({ price: null })} onView={() => {}} />);
  expect(screen.queryByText(/円/)).toBeNull();
  view.rerender(<MenuPreview config={edit({ kind: 'a_la_carte', name: '単品の料理' })} onView={() => {}} />);
  expect(screen.getByRole('tab', { name: '単品' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('heading', { name: '単品の料理' })).toBeTruthy();
});
