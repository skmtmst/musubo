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
  await vi.waitFor(() => expect(mount).toHaveBeenCalledWith(document.getElementById('app'), { liffId: 'store-id', lineUserId: 'friend', idToken: 'id-token', sdk: expect.anything() }));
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

const shoppingMount = vi.hoisted(() => vi.fn());
vi.mock('./shopping/main.js', () => ({ mountShopping: shoppingMount }));
test.each(['', '&paid=attempt-1'])('リッチメニューのショッピングと、お支払いの後の戻り先（%s）は、ショッピングの画面を開く', async paid => {
  shoppingMount.mockClear();
  window.history.replaceState(null, '', `/?liffId=store-id&page=shopping${paid}`);
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(url.startsWith('/api/liff/config') ? configResponse() : Response.json({ success: true, data: {} }))));
  await import('./main.js');
  await vi.waitFor(() => expect(shoppingMount).toHaveBeenCalledOnce());
  expect(shoppingMount.mock.calls[0][1]).toMatchObject({ liffId: 'store-id', lineUserId: 'friend', idToken: 'id-token' });
  expect(window.location.search).toContain(`page=shopping${paid}`);
});

const restaurantMount = vi.hoisted(() => vi.fn());
vi.mock('./restaurant/main.js', () => ({ mountRestaurant: restaurantMount }));

test.each(['pick','mine','link-fails','not-following'])('飲食店の%sは公開設定とSDKを並行し、本人紐付け成功後にだけ先行取得を渡す', async mode => {
  restaurantMount.mockClear();
  window.history.replaceState(null, '', `/?liffId=store-id&page=restaurant&token=fixture${mode==='mine'?'&view=mine':''}`);
  const sdk = globalThis as unknown as {liff:{init:ReturnType<typeof vi.fn>;getFriendship:ReturnType<typeof vi.fn>;getProfile:ReturnType<typeof vi.fn>}};
  let startSdk!: () => void;
  sdk.liff.init.mockImplementation(()=>new Promise<void>(resolve=>{startSdk=resolve;}));
  if(mode==='not-following')sdk.liff.getFriendship.mockResolvedValue({friendFlag:false});
  let completeConfig!: (response:Response)=>void;
  let completeLink!: (response:Response)=>void;
  const config = new Promise<Response>(resolve=>{completeConfig=resolve;});
  const linked = new Promise<Response>(resolve=>{completeLink=resolve;});
  const paths:string[]=[];
  const fetch = vi.fn(async(input:string|URL,init?:RequestInit)=>{
    const url=new URL(String(input),window.location.origin);paths.push(url.pathname);
    if(url.pathname==='/api/liff/config')return config;
    if(url.pathname==='/api/liff/link')return linked;
    expect(url.pathname).toBe('/api/liff/restaurant/link/fixture');
    expect(url.searchParams.get('liffId')).toBe('store-id');
    expect(url.searchParams.get('mineOnly')).toBe(mode==='mine'?'1':null);
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer id-token');
    expect(init?.cache).toBe('no-store');
    return Response.json({success:true,data:{id:'fixture-store',timezone:'Asia/Tokyo'}});
  });
  vi.stubGlobal('fetch',fetch);
  await import('./main.js');
  await vi.waitFor(()=>expect(sdk.liff.init).toHaveBeenCalledOnce());
  expect(paths).toEqual(['/api/liff/config']);
  startSdk();
  await vi.waitFor(()=>expect(paths).toContain('/api/liff/link'));
  if(mode!=='not-following')await vi.waitFor(()=>expect(paths).toContain('/api/liff/restaurant/link/fixture'));
  expect(restaurantMount).not.toHaveBeenCalled();
  completeConfig(Response.json({success:true,data:{accountName:'見本の店',botBasicId:'@fixture'}}));
  if(mode==='not-following') {
    await vi.waitFor(()=>expect(document.getElementById('addFriendBtn')).toBeTruthy());
    expect(paths).not.toContain('/api/liff/restaurant/link/fixture');
    expect(restaurantMount).not.toHaveBeenCalled();
    completeLink(Response.json({success:true}));
    return;
  }
  completeLink(Response.json({success:mode!=='link-fails'}, {status:mode==='link-fails'?503:200}));
  if(mode==='link-fails'){
    await vi.waitFor(()=>expect(document.body.textContent).toContain('画面を開けませんでした'));
    expect(restaurantMount).not.toHaveBeenCalled();
  }else{
    await vi.waitFor(()=>expect(restaurantMount).toHaveBeenCalledOnce());
    const context=restaurantMount.mock.calls[0][1];
    expect(context).toMatchObject({liffId:'store-id',lineUserId:'friend',idToken:'id-token',accountName:'見本の店'});
    expect(await context.initial.result).toMatchObject({data:{id:'fixture-store'}});
    expect(await context.sdk.getProfile()).toMatchObject({userId:'friend'});
    expect(sdk.liff.getProfile).toHaveBeenCalledOnce();
  }
  expect(paths).toEqual(['/api/liff/config','/api/liff/link','/api/liff/restaurant/link/fixture']);
});

test('飲食店はSDKの未ログイン時に認証画面へ進み、予約の先読みを行わない',async()=>{
  restaurantMount.mockClear();
  window.history.replaceState(null,'','/?liffId=store-id&page=restaurant&token=fixture');
  const sdk=(globalThis as unknown as {liff:Record<string,unknown>}).liff;
  vi.stubGlobal('liff',{...sdk,isLoggedIn:()=>false});
  const fetch=vi.fn(async(_input:string)=>configResponse());vi.stubGlobal('fetch',fetch);
  await import('./main.js');
  await vi.waitFor(()=>expect(sdk.login).toHaveBeenCalledOnce());
  expect(fetch.mock.calls).toHaveLength(1);
  expect(String(fetch.mock.calls[0]?.[0])).toContain('/api/liff/config');
  expect(restaurantMount).not.toHaveBeenCalled();
});

test('公式SDKの取得に失敗したときは再実行を案内し予約データへ進まない',async()=>{
  restaurantMount.mockClear();
  window.history.replaceState(null,'','/?liffId=store-id&page=restaurant&token=fixture');
  vi.stubGlobal('liff',undefined);
  const fetch=vi.fn(async(_input:string)=>configResponse());vi.stubGlobal('fetch',fetch);
  const preload=document.createElement('link');preload.id='liff-sdk-preload';preload.href='/fixture-sdk.js';document.head.append(preload);
  try{
    await import('./main.js');
    await vi.waitFor(()=>expect(document.head.querySelector('script[src$="/fixture-sdk.js"]')).toBeTruthy());
    document.head.querySelector('script[src$="/fixture-sdk.js"]')!.dispatchEvent(new Event('error'));
    await vi.waitFor(()=>expect(document.body.textContent).toContain('画面を開けませんでした'));
    expect(fetch.mock.calls).toHaveLength(1);
    expect(String(fetch.mock.calls[0]?.[0])).toContain('/api/liff/config');
    expect(restaurantMount).not.toHaveBeenCalled();
  }finally{preload.remove();document.head.querySelector('script[src$="/fixture-sdk.js"]')?.remove();}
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
test('押印のあとのカードの道（/visit-stamps）を読み直しても、来店スタンプのカードを開く', async () => {
  window.history.replaceState(null, '', '/visit-stamps?accountId=account&liffId=store-id');
  vi.stubGlobal('fetch', vi.fn((path: string) => Promise.resolve(path.startsWith('/api/liff/config') ? configResponse() : new Response(JSON.stringify({ success: true, data: {} })))));
  await import('./main.js');
  await vi.waitFor(() => expect(mount).toHaveBeenCalled());
  expect(qrMount).not.toHaveBeenCalled();
});
test('来店スタンプのQRは、友だちになる前の人にも専用の案内の画面を開く', async () => {
  window.history.replaceState(null, '', `/visit-stamps/qr?${QR_QUERY}`);
  vi.mocked((globalThis as unknown as { liff: { getFriendship: ReturnType<typeof vi.fn> } }).liff.getFriendship).mockResolvedValue({ friendFlag: false });
  vi.stubGlobal('fetch', vi.fn((path: string) => Promise.resolve(path.startsWith('/api/liff/config') ? configResponse() : new Response('{}', { status: 503 }))));
  await import('./main.js');
  await vi.waitFor(() => expect(qrMount).toHaveBeenCalled());
  expect(document.getElementById('addFriendBtn')).toBeNull();
});
