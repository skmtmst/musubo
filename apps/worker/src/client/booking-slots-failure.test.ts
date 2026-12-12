// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

// オーナー決定で旧カレンダーを廃止。旧APIの回復操作は移動案内に置き換える。
test.each(['http', 'offline', 'unsuccessful'] as const)('旧APIが%sでも呼び出さず移動案内を表示する', async failure => {
  document.body.innerHTML = '<div id="app"></div>';
  vi.stubGlobal('fetch', vi.fn(async () => {
    if (failure === 'offline') throw new Error('offline');
    return Response.json({ success: false }, { status: failure === 'http' ? 401 : 200 });
  }));
  const { initBooking } = await import('./booking.js'); initBooking();
  expect(document.body.textContent).toContain('このページは移動しました');
  expect(document.querySelector('button, input')).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
