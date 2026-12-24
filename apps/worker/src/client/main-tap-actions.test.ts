// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
const couponMount = vi.hoisted(() => vi.fn());
vi.mock('./entry-route-coupon/main.js', () => ({ mountEntryRouteCoupon: couponMount }));
const mount = vi.hoisted(() => vi.fn());
const qrMount = vi.hoisted(() => vi.fn());
vi.mock('./visit-stamps/main.js', () => ({ mountVisitStamps: mount, mountVisitStampQr: qrMount }));

beforeEach(() => {
  vi.resetModules(); mount.mockClear(); couponMount.mockClear(); qrMount.mockClear();
  window.history.replaceState(null, '', '/?liffId=store-id&page=visit-stamps&card=chosen');
  document.body.innerHTML = '<div id="app"></div>';
  vi.stubGlobal('liff', {
    init: vi.fn().mockResolvedValue(undefined), isLoggedIn: () => true, isInClient: () => true,
    getProfile: vi.fn().mockResolvedValue({ userId: 'friend', displayName: 'お客さま' }),
    getIDToken: () => 'id-token', getFriendship: vi.fn().mockResolvedValue({ friendFlag: true }),
    login: vi.fn(),
  });
});
afterEach(() => { vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

function configResponse() { return new Response(JSON.stringify({ success: true, data: { botBasicId: '@shop' } })); }
test('本人の紐付け完了後、認証とカード指定を保って既存スタンプ画面を開く', async () => {
  let complete!: (r: Response) => void;
  const linking = new Promise<Response>(resolve => { complete = resolve; });
  const fetch = vi.fn((url: string) => url.startsWith('/api/liff/config') ? Promise.resolve(configResponse()) : linking);
  vi.stubGlobal('fetch', fetch);
  await import('./main.js');
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/liff/link', expect.anything()));
  expect(mount).not.toHaveBeenCalled();
  complete(new Response(JSON.stringify({ success: true, data: { userId: 'uuid' } })));
  await vi.waitFor(() => expect(mount).toHaveBeenCalledWith(document.getElementById('app'), { liffId: 'store-id', lineUserId: 'friend', idToken: 'id-token' }));
  expect(new URLSearchParams(window.location.search).get('card')).toBe('chosen');
});
test('未フォローの人は友だち追加へ案内し、スタンプ画面を開かない', async () => {
  vi.mocked((globalThis as unknown as { liff: { getFriendship: ReturnType<typeof vi.fn> } }).liff.getFriendship).mockResolvedValue({ friendFlag: false });
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(url.startsWith('/api/liff/config') ? configResponse() : new Response('{}'))));
  await import('./main.js');
  await vi.waitFor(() => expect(document.getElementById('addFriendBtn')).toBeTruthy());
  expect(mount).not.toHaveBeenCalled();
});
test('本人の紐付けに失敗した場合は画面を開かず、再実行を案内する', async () => {
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(url.startsWith('/api/liff/config') ? configResponse() : new Response('{}', { status: 503 }))));
  await import('./main.js');
  await vi.waitFor(() => expect(document.body.textContent).toContain('来店スタンプを開けませんでした'));
  expect(mount).not.toHaveBeenCalled();
});

test('クーポンQRは紐付けを待ち、同じ店の認証とrefを保ってクーポン画面へ進む', async () => {
  window.history.replaceState(null, '', '/?liffId=store-id&ref=qr&couponRef=qr');
  let complete!: (r: Response) => void;
  const linking = new Promise<Response>(resolve => { complete = resolve; });
  const fetch = vi.fn((url: string) => url.startsWith('/api/liff/config') ? Promise.resolve(configResponse()) : url === '/api/liff/link' ? linking : Promise.resolve(new Response('{}')));
  vi.stubGlobal('fetch', fetch);
  await import('./main.js');
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/liff/link', expect.anything()));
  expect(couponMount).not.toHaveBeenCalled();
  complete(new Response(JSON.stringify({ success: true, data: { userId: 'uuid' } })));
  await vi.waitFor(() => expect(couponMount).toHaveBeenCalledWith(document.getElementById('app'), { liffId: 'store-id', lineUserId: 'friend', idToken: 'id-token' }));
  expect(new URLSearchParams(window.location.search).get('couponRef')).toBe('qr');
  expect(mount).not.toHaveBeenCalled();
});
test('クーポンQRも未フォローなら友だち追加へ進み、追加前は表示しない', async () => {
  window.history.replaceState(null, '', '/?liffId=store-id&ref=qr&couponRef=qr');
  vi.mocked((globalThis as unknown as { liff: { getFriendship: ReturnType<typeof vi.fn> } }).liff.getFriendship).mockResolvedValue({ friendFlag: false });
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(url.startsWith('/api/liff/config') ? configResponse() : new Response('{}'))));
  await import('./main.js');
  await vi.waitFor(() => expect(document.getElementById('addFriendBtn')).toBeTruthy());
  expect(couponMount).not.toHaveBeenCalled();
});

// QRのURLは services/visit-stamp-qr.ts が作る形（liff.line.me/<LIFF ID>/visit-stamps/qr?…）。LINE は続きの道を liff.state で渡す。
const QR_QUERY = 'accountId=account&liffId=store-id&token=qr-token';
test.each([
  ['道のまま開いたとき', `/visit-stamps/qr?${QR_QUERY}`],
  ['LINE が liff.state で渡したとき', `/?liffId=store-id&liff.state=${encodeURIComponent(`/visit-stamps/qr?${QR_QUERY}`)}`],
])('来店スタンプのQRは押印の画面を開く：%s', async (_name, url) => {
  window.history.replaceState(null, '', url);
  vi.stubGlobal('fetch', vi.fn((path: string) => Promise.resolve(path.startsWith('/api/liff/config') ? configResponse() : new Response(JSON.stringify({ success: true, data: {} })))));
  await import('./main.js');
  await vi.waitFor(() => expect(qrMount).toHaveBeenCalledWith(document.getElementById('app'), expect.objectContaining({ liffId: 'store-id', lineUserId: 'friend', idToken: 'id-token' })));
  expect(window.location.pathname).toBe('/visit-stamps/qr');
  expect(new URLSearchParams(window.location.search).get('token')).toBe('qr-token');
  expect(new URLSearchParams(window.location.search).get('accountId')).toBe('account');
  expect(mount).not.toHaveBeenCalled();
});
test('来店スタンプのQRは、友だちになる前の人にも専用の案内の画面を開く', async () => {
  window.history.replaceState(null, '', `/visit-stamps/qr?${QR_QUERY}`);
  vi.mocked((globalThis as unknown as { liff: { getFriendship: ReturnType<typeof vi.fn> } }).liff.getFriendship).mockResolvedValue({ friendFlag: false });
  vi.stubGlobal('fetch', vi.fn((path: string) => Promise.resolve(path.startsWith('/api/liff/config') ? configResponse() : new Response('{}', { status: 503 }))));
  await import('./main.js');
  await vi.waitFor(() => expect(qrMount).toHaveBeenCalled());
  expect(document.getElementById('addFriendBtn')).toBeNull();
});
