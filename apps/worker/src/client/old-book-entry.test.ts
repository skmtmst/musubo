// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); window.history.replaceState(null, '', '/'); });

it.each(['/book', '/?page=book', '/?liff.state=%3Fpage%3Dbook'])('%sはLIFF IDもログインも不要で管理APIを呼ばない', async path => {
  document.body.innerHTML = '<div id="app"></div>';
  window.history.replaceState(null, '', path);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })));
  const sdk = { init: vi.fn(), login: vi.fn(), getProfile: vi.fn() };
  vi.stubGlobal('liff', sdk);
  await import('./main.js');
  // 案内の画面は必要になってから読み込むので、出るまで待つ。
  await vi.waitFor(() => expect(document.body.textContent).toContain('このページは移動しました'), { timeout: 5000 });
  expect(document.body.textContent).toContain('予約は LINE のトークのメニューから行えます');
  expect(fetch).not.toHaveBeenCalled();
  expect(sdk.init).not.toHaveBeenCalled();
  expect(sdk.login).not.toHaveBeenCalled();
});
