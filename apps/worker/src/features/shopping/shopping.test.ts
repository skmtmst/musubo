import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedStaff } from '../../middleware/auth/principal/auth.js';
import { shopping } from '../../routes/shopping.js';
import { shoppingLiff } from '../../routes/shopping-liff.js';
import { gapApp, gapCall, gapFixture, gapOwner } from '../../test-utils/gap1.js';
import { runShoppingEvents } from './index.js';

const SECRET = 'shopify-test-secret';
const SHOP = 'mihon.myshopify.com';
const ENV = {
  WORKER_URL: 'https://api.example.com', ADMIN_PUBLIC_URL: 'https://admin.example.com', LINE_CREDENTIAL_ENCRYPTION_KEY: btoa('0123456789abcdef'.repeat(2)),
  SHOPIFY_CLIENT_ID: 'client', SHOPIFY_CLIENT_SECRET: SECRET, SHOPIFY_INSTALL_URL: 'https://admin.shopify.com/oauth/install?client_id=client', SHOPIFY_FEE_PERCENT: '2', SHOPIFY_FEE_CAP_JPY: '30000',
};
const VARIANT = 'gid://shopify/ProductVariant/11';
const ORDER = 'gid://shopify/Order/900';
const COLLECTION = 'gid://shopify/Collection/7';
const delivery = { lastName: '見本', firstName: '花子', phone: '03-1234-5678', email: 'mihon@example.com', postalCode: '150-0001', prefecture: '東京都', city: '渋谷区', addressLine1: '神宮前1-1-1', addressLine2: '' };

const deferred = (parts: unknown[]) => new Response(`\r\n${parts.map((part) => `--graphql\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(part)}\r\n\r\n`).join('')}--graphql--`, { headers: { 'Content-Type': 'multipart/mixed; boundary=graphql' } });
let d: ReturnType<typeof gapFixture>;
/** 見本の Shopify と LINE。何を頼まれたかを残す。 */
let world: { fee: boolean; testFee: boolean; percent: number; legal: boolean; financial: string; available: boolean; shipping: boolean; total: number; discount?: number; lineStatus: number; refreshes: number; carts: Array<Record<string, any>>; pushes: Array<{ to: string; text: string; key: string | null }>; charges: Array<Record<string, any>>; uninstalled: number; locked: boolean; keys: string[]; noKey: boolean; testShop: boolean; asked: number; carrier?: number; carrierBusy?: boolean; noCart?: boolean; unseen?: number };

const product = () => ({ id: 'gid://shopify/Product/1', title: '見本の商品', description: '', images: { nodes: [{ url: 'https://cdn.shopify.com/a.jpg' }] },
  variants: { nodes: [{ id: VARIANT, title: 'Default Title', availableForSale: world.available, price: { amount: '800.0' }, compareAtPrice: null }] } });
const cart = () => ({ id: 'gid://shopify/Cart/x', checkoutUrl: `https://${SHOP}/checkouts/x`, cost: { subtotalAmount: { amount: '1600.0' }, totalAmount: { amount: String(world.total) } }, discountAllocations: world.discount ? [{ discountedAmount: { amount: String(world.discount) } }] : [],
  lines: { nodes: [{ quantity: 2, merchandise: { id: VARIANT } }] }, deliveryGroups: { nodes: world.shipping ? [{ selectedDeliveryOption: null, deliveryOptions: [{ title: '通常配送', estimatedCost: { amount: '870.0' } }] }] : [] } });
const order = () => ({ id: ORDER, name: '#1001', createdAt: '2026-12-26T10:00:00Z', cancelledAt: null, displayFinancialStatus: world.financial, displayFulfillmentStatus: 'UNFULFILLED', statusPageUrl: `https://${SHOP}/orders/1`,
  currentTotalPriceSet: { shopMoney: { amount: '2470.0' } }, currentSubtotalPriceSet: { shopMoney: { amount: '1600.0' } }, totalShippingPriceSet: { shopMoney: { amount: '870.0' } }, shippingLine: { title: '通常配送' }, lineItems: { nodes: [{ name: '見本の商品', quantity: 2, image: null, discountedTotalSet: { shopMoney: { amount: '1600.0' } } }] },
  fulfillments: [{ id: 'gid://shopify/Fulfillment/5', trackingInfo: [{ company: 'Yamato (JA)', number: '0000-0000', url: 'https://track.example/0' }] }] });
const installation = () => ({ activeSubscriptions: world.fee ? [{ status: 'ACTIVE', test: world.testFee, lineItems: [{ id: 'gid://shopify/AppSubscriptionLineItem/1', plan: { pricingDetails: { __typename: 'AppUsagePricing', terms: `LINE のショッピングで売れた商品の代金の ${world.percent}%` } } }] }] : [] });

function answer(query: string, variables: Record<string, any>): Record<string, unknown> {
  if (query.includes('webhookSubscriptionCreate')) return { webhookSubscriptionCreate: { userErrors: [] } };
  if (query.includes('appSubscriptionCreate')) return { appSubscriptionCreate: { confirmationUrl: 'https://admin.shopify.com/approve', userErrors: [] } };
  if (query.includes('appUsageRecordCreate')) { world.charges.push(variables); return { appUsageRecordCreate: { appUsageRecord: { id: 'u' }, userErrors: [] } }; }
  if (query.includes('storefrontAccessTokens(')) { world.asked++; return { shop: { plan: { partnerDevelopment: world.testShop }, storefrontAccessTokens: { nodes: world.keys.map((accessToken) => ({ title: 'musubo', accessToken })) } } }; }
  if (query.includes('storefrontAccessTokenCreate')) { if (!world.noKey) world.keys.push(`store-key-${world.keys.length}`); return { storefrontAccessTokenCreate: world.noKey ? null : { storefrontAccessToken: { accessToken: world.keys.at(-1) }, userErrors: [] } }; }
  if (query.includes('appUninstall')) { world.uninstalled++; return { appUninstall: { userErrors: [] } }; }
  if (query.includes('shopPolicies')) return { currentAppInstallation: installation(), shop: { shopPolicies: world.legal ? [{ type: 'LEGAL_NOTICE', url: `https://${SHOP}/policies/legal-notice`, body: '販売者' }] : [] }, collections: { nodes: [{ id: COLLECTION, title: 'LINE用', productsCount: { count: 1 } }] } };
  if (query.includes('currentAppInstallation')) return { currentAppInstallation: installation() };
  if (query.includes('taxesIncluded')) return { shop: { name: '見本の店', currencyCode: 'JPY', taxesIncluded: true } };
  if (query.includes('cartCreate')) { world.carts.push(variables.input); return { cartCreate: { cart: cart(), userErrors: [] } }; }
  if (query.includes('cart(id:$id)')) return { cart: cart() };
  if (query.includes('...on Order') && world.unseen) { world.unseen--; return { nodes: [null] }; }
  if (query.includes('...on Order')) return { nodes: (variables.ids as string[]).map((id) => (id === ORDER ? order() : null)) };
  if (query.includes('inventoryQuantity')) return { nodes: [{ id: VARIANT, inventoryQuantity: 2, inventoryPolicy: 'DENY', inventoryItem: { tracked: true } }] };
  if (query.includes('...on ProductVariant{id product')) return { nodes: (variables.ids as string[]).map((id) => (id === VARIANT ? { id, product: product() } : null)) };
  if (query.includes('...on Product{')) return { nodes: (variables.ids as string[]).map(() => product()) };
  if (query.includes('collection(id:$id)')) return { collection: { products: { nodes: [product()], pageInfo: { hasNextPage: false, endCursor: null } } } };
  if (query.includes('products(first')) return { products: { nodes: [product()], pageInfo: { hasNextPage: false, endCursor: null } }, collections: { nodes: [{ id: COLLECTION, title: 'LINE用', products: { nodes: [{ id: 'p' }] } }] } };
  throw new Error(`見本に無い問い合わせ: ${query.slice(0, 80)}`);
}

beforeEach(() => {
  d = gapFixture();
  d.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id,liff_id) VALUES('a2','ch3','2号店','t','s','t','liff-a2')");
  d.raw.exec("UPDATE line_accounts SET login_channel_id='login-a' WHERE id='a'; UPDATE line_accounts SET login_channel_id='login-b' WHERE id='b'");
  world = { fee: true, testFee: true, percent: 2, legal: true, financial: 'PAID', available: true, shipping: true, total: 2470, lineStatus: 200, refreshes: 0, carts: [], pushes: [], charges: [], uninstalled: 0, locked: false, keys: [], noKey: false, testShop: true, asked: 0 };
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = String(init?.body ?? '');
    if (url.includes('oauth2/v2.1/verify')) {
      const user = new URLSearchParams(body).get('id_token')!;
      return user.startsWith('U') ? Response.json({ sub: user, aud: 'login-a', exp: Math.floor(Date.now() / 1000) + 600 }) : new Response('{}', { status: 400 });
    }
    if (url.endsWith('/admin/oauth/access_token')) {
      if (body.includes('grant_type=refresh_token')) world.refreshes++;
      return Response.json({ access_token: `access-${world.refreshes}`, refresh_token: `refresh-${world.refreshes}`, expires_in: 3600, scope: 'read_products' });
    }
    if (url.includes('/v2/bot/message/push')) {
      const sent = JSON.parse(body) as { to: string; messages: unknown[] };
      if (world.lineStatus === 200) world.pushes.push({ to: sent.to, text: JSON.stringify(sent.messages), key: new Headers(init?.headers).get('X-Line-Retry-Key') });
      return new Response('{}', { status: world.lineStatus });
    }
    if (world.locked && url.includes(`${SHOP}/api/`) && !world.keys.includes(new Headers(init?.headers).get('X-Shopify-Storefront-Access-Token') ?? '')) return new Headers(init?.headers).has('X-Shopify-Storefront-Access-Token')
      ? new Response('{}', { status: 403 }) : Response.json({ errors: [{ message: 'Online Store channel is locked.' }] }, { status: 401 });
    if (url.includes('/graphql.json')) { const { query, variables } = JSON.parse(body) as { query: string; variables: Record<string, any> };
      // 本物の Shopify と同じく、運送会社の送料は @defer で頼んだ時だけ、後から届く形で返す。
      if (query.includes('withCarrierRates') && !query.includes('@defer')) return Response.json({ data: { cartCreate: { cart: null, userErrors: [] }, cart: null }, errors: [{ message: 'DeliveryGroups(withCarrierRates: true) must be called with @defer' }] });
      if (query.includes('@defer')) return deferred([{ data: { cart: { id: variables.id } }, hasNext: true }, { incremental: [{ path: ['cart'], ...(world.carrierBusy ? { errors: [{ message: 'x', extensions: { code: 'THROTTLED' } }] } : {}), data: world.carrierBusy ? null : { deliveryGroups: { nodes: world.carrier ? [{ selectedDeliveryOption: null, deliveryOptions: [{ title: '宅配便', estimatedCost: { amount: String(world.carrier) } }] }] : [] } } }], hasNext: false }]);
      if (world.noCart && query.includes('cartCreate')) return Response.json({ data: { cartCreate: { cart: null, userErrors: [] } }, errors: [{ message: 'x' }] });
      return Response.json({ data: answer(query, variables ?? {}) }); }
    throw new Error(`見本に無い通信: ${url}`);
  }));
});
afterEach(() => { d.raw.close(); vi.unstubAllGlobals(); });

const env = () => ({ ...ENV, DB: d.db }) as never;
const background: Promise<unknown>[] = [];
const app = (staff: AuthenticatedStaff = gapOwner, bindings: Record<string, string | undefined> = {}) => gapApp(d, [shopping, shoppingLiff], staff, false, { ...ENV, ...bindings } as never);
const call = (path: string, method = 'GET', body?: unknown, staff?: AuthenticatedStaff) => gapCall(app(staff), path, method, body);
const data = async (response: Response) => { expect(response.status, await response.clone().text()).toBeLessThan(300); return (await response.json() as { data: any }).data; };
const hex = async (message: string) => { const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))); };
async function signed(params: Record<string, string>): Promise<string> {
  const message = Object.entries(params).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
  return new URLSearchParams({ ...params, hmac: Buffer.from(await hex(message)).toString('hex') }).toString();
}
const visit = (path: string, cookie = '') => app().request(path, { headers: cookie ? { Cookie: cookie } : {} });
const b64 = (value: string | Uint8Array) => Buffer.from(value).toString('base64url');
async function idToken(over: Record<string, unknown> = {}, head: Record<string, unknown> = { alg: 'HS256', typ: 'JWT' }): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64(JSON.stringify(head))}.${b64(JSON.stringify({ iss: `https://${SHOP}/admin`, dest: `https://${SHOP}`, aud: 'client', exp: now + 60, nbf: now, ...over }))}`;
  return `${body}.${b64(await hex(body))}`;
}
const inside = async (token: string) => app().request('/api/shopping/embedded', { headers: { Authorization: `Bearer ${token}` } });
/** Shopify の中の画面が出す、お店の証明。 */
async function linkOf(shop = SHOP): Promise<string> {
  const { connectUrl } = await data(await inside(await idToken({ iss: `https://${shop}/admin`, dest: `https://${shop}` })));
  return new URL(connectUrl).searchParams.get('shopify_link') ?? issued;
}
let issued = '';
async function begin(account: string, link: string): Promise<{ authorize: URL; cookie: string }> {
  const { installUrl } = await data(await call(`/api/shopping/connection/install?account_id=${account}`, 'POST', { link }));
  const start = await visit(new URL(installUrl).pathname + new URL(installUrl).search);
  return { authorize: new URL(start.headers.get('Location')!), cookie: start.headers.get('Set-Cookie')!.split(';')[0]! };
}
async function connect(account = 'a', shop = SHOP): Promise<string> {
  issued = await linkOf(shop);
  const { authorize, cookie } = await begin(account, issued);
  expect(authorize.host).toBe(shop);
  const done = await visit(`/api/shopping/callback?${await signed({ shop, code: 'c', state: authorize.searchParams.get('state')!, timestamp: '2' })}`, cookie);
  return done.headers.get('Location')!;
}
const publish = (collectionId: string | null = null) => call('/api/shopping/connection?account_id=a', 'PUT', { published: true, collectionId });
const liff = (path: string, options: { user?: string; method?: string; body?: unknown; liffId?: string } = {}) => app().request(`/api/liff/shopping/${path}${path.includes('?') ? '&' : '?'}liffId=${options.liffId ?? 'liff-a'}`, {
  method: options.method ?? (options.body ? 'POST' : 'GET'), headers: { Authorization: `Bearer ${options.user ?? 'Uf'}`, 'Content-Type': 'application/json' }, ...(options.body ? { body: JSON.stringify(options.body) } : {}),
});
async function webhook(topic: string, payload: unknown, change: { signature?: string; shop?: string } = {}): Promise<number> {
  const body = JSON.stringify(payload);
  const response = await app().request('/api/shopping/webhooks', { method: 'POST', body, headers: {
    'X-Shopify-Topic': topic, 'X-Shopify-Shop-Domain': change.shop ?? SHOP, 'X-Shopify-Hmac-Sha256': change.signature ?? Buffer.from(await hex(body)).toString('base64') } },
  undefined, { waitUntil: (work: Promise<unknown>) => { background.push(work); }, passThroughOnException() {}, props: {} } as never);
  await Promise.all(background.splice(0));
  return response.status;
}
/** お客さまが2点入れて、支払いの画面まで進む。注文に付く目印を返す。 */
async function toCheckout(): Promise<{ mark: Array<{ name: string; value: string }>; attempt: string }> {
  await data(await liff('cart', { body: { variantId: VARIANT, quantity: 2, add: true } }));
  const { attempt, checkoutUrl } = await data(await liff('checkout', { body: { delivery, total: 2470 } }));
  expect(checkoutUrl).toBe(`https://${SHOP}/checkouts/x`);
  expect(world.carts.at(-1)!.attributes).toContainEqual({ key: '_musubo_return', value: `https://liff.line.me/liff-a/?page=shopping&paid=${attempt}` });
  return { attempt, mark: (world.carts.at(-1)!.attributes as Array<{ key: string; value: string }>).map(({ key, value }) => ({ name: key, value })) };
}
const count = (sql: string) => (d.raw.prepare(`SELECT count(*) n FROM ${sql}`).get() as { n: number }).n;

describe('お店の Shopify をつなぐ', () => {
  it('インストールから許可まで進むとつながり、鍵は暗号だけが残る', async () => {
    expect(await connect()).toBe('https://admin.example.com/settings/connections?shopify=done');
    const row = d.raw.prepare('SELECT * FROM shopping_connections').get() as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain('access-0');
    expect(await data(await call('/api/shopping/connection?account_id=a'))).toMatchObject({ connected: true, shopName: '見本の店', billingApproved: true, legalNotice: true, published: false, collections: [{ id: COLLECTION, name: 'LINE用', productCount: 1 }] });
  });

  it('利用料をまだ承認していなければ、承認の画面へ進む', async () => {
    world.fee = false;
    expect(await connect()).toBe('https://admin.shopify.com/approve');
    expect((await publish()).status).toBe(409);
    const read = async (staff?: AuthenticatedStaff) => (await data(await call('/api/shopping/connection?account_id=a', 'GET', undefined, staff))).billingUrl;
    expect(await read()).toBe('https://admin.shopify.com/approve');
    expect(await read({ ...gapOwner, id: 's', role: 'staff' })).toBeNull();
  });

  it('試験の承認は、本番の請求には使わない', async () => {
    await connect();
    world.testFee = false;
    expect(await data(await call('/api/shopping/connection?account_id=a'))).toMatchObject({ billingApproved: false, billingUrl: 'https://admin.shopify.com/approve' });
  });

  it('使用中のお店は、新しい鍵を受け取る前に断る', async () => {
    await connect();
    const asked = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/admin/oauth/access_token')).length;
    const before = asked();
    expect(await connect('a2')).toContain('shopify=in_use');
    expect(asked()).toBe(before);
  });

  it('Shopify が読めなくても、つなぎ直しと解除はできる', async () => {
    await connect();
    d.raw.exec("UPDATE shopping_connections SET access_token_encrypted=NULL,refresh_token_encrypted=NULL");
    expect(await data(await call('/api/shopping/connection?account_id=a'))).toMatchObject({ connected: true, unreadable: true, shopName: '見本の店' });
    expect(await connect()).toContain('shopify=done');
    d.raw.exec("UPDATE shopping_connections SET access_token_encrypted=NULL,refresh_token_encrypted=NULL");
    expect((await call('/api/shopping/connection?account_id=a', 'DELETE')).status).toBe(200);
  });

  it('特定商取引法の表示が無い店・無くなったコレクションでは公開できない', async () => {
    await connect();
    expect((await publish('gid://shopify/Collection/999')).status).toBe(409);
    world.legal = false;
    expect((await publish()).status).toBe(409);
    expect(count('shopping_connections WHERE published=1')).toBe(0);
  });

  it('札を持たない人・署名の違う URL・使い終わった札では、つながらない', async () => {
    const query = await signed({ shop: SHOP, code: 'c', state: 'x', timestamp: '2' });
    expect((await visit(`/api/shopping/callback?${query}`)).headers.get('Location')).toContain('shopify=failed');
    expect((await visit(`/api/shopping/open?shop=${SHOP}&hmac=00`)).status).toBe(401);
    expect((await visit(`/api/shopping/start?ticket=msh_${'0'.repeat(64)}`)).headers.get('Location')).toContain('shopify=failed');
    expect((await visit(`/api/shopping/open?${await signed({ shop: 'evil.example.com', timestamp: '1' })}`)).status).toBe(401);
    expect(count('shopping_connections')).toBe(0);
  });

  describe('Shopify の管理画面の中の画面', () => {
    it('お店の管理画面の中だけに出せて、App Bridge を最初に読む', async () => {
      const page = await visit(`/api/shopping/open?${await signed({ shop: SHOP, embedded: '1', locale: 'ja', timestamp: '1' })}`);
      expect(page.status).toBe(200);
      expect(page.headers.get('Content-Security-Policy')).toContain(`frame-ancestors https://${SHOP} https://admin.shopify.com;`);
      const html = await page.text();
      expect(html.match(/<script[^>]*>/)![0]).toBe('<script src="https://cdn.shopify.com/shopifycloud/app-bridge.js">');
      expect(html).toContain('代金の 2%（30日ごとに最大 30,000円）');
      expect(html).not.toContain(SECRET);
      const english = await (await visit(`/api/shopping/open?${await signed({ shop: SHOP, embedded: '1', locale: 'en', timestamp: '1' })}`)).text();
      expect(english).toContain('Connect to musubo');
      const broken = await visit(`/api/shopping/open?shop=${SHOP}&embedded=1&hmac=00`);
      expect(broken.status).toBe(401);
      expect(broken.headers.get('Content-Security-Policy')).toContain('frame-ancestors https://admin.shopify.com;');
      expect(await broken.text()).toContain('もう一度開いてください');
      expect((await app(gapOwner, { SHOPIFY_FEE_PERCENT: undefined }).request(`/api/shopping/open?shop=${SHOP}&embedded=1`)).status).toBe(503);
    });

    it('開いている人の印が正しい時だけ、このお店のつながりを返す', async () => {
      expect((await data(await inside(await idToken()))).connected).toBe(false);
      await connect();
      expect(await data(await inside(await idToken()))).toMatchObject({ connected: true, unreadable: false, feeApproved: true, published: false, connectUrl: expect.stringMatching(/^https:\/\/admin\.example\.com\/settings\/connections\?shopify_open=[0-9a-f]{16}$/) });
      world.fee = false;
      expect((await data(await inside(await idToken()))).feeApproved).toBe(false);
      expect((await data(await inside(await idToken({ iss: 'https://other.myshopify.com/admin', dest: 'https://other.myshopify.com' })))).connected).toBe(false);
      for (const bad of [await idToken({ exp: 1 }), await idToken({ aud: 'other' }), await idToken({ nbf: Date.now() }), await idToken({ iss: 'https://other.myshopify.com/admin' }), await idToken({ dest: 'https://evil.example.com' }), await idToken({}, { alg: 'none' }), `${(await idToken()).slice(0, -3)}AAA`, 'x.y.z', ''])
        expect((await inside(bad)).status).toBe(401);
    });

    const act = async (method: string, path: string, body?: unknown, over: Record<string, unknown> = {}) => app().request(`/api/shopping/embedded${path}`, { method, headers: { Authorization: `Bearer ${await idToken(over)}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });

    it('中の画面で商品を選び、公開と停止ができる。条件は musubo の画面と同じ', async () => {
      expect((await act('PUT', '', { published: true, collectionId: null })).status).toBe(404);
      await connect();
      const saved = await data(await act('PUT', '', { published: true, collectionId: COLLECTION }));
      expect(saved).toMatchObject({ published: true, collectionId: COLLECTION, legalNotice: true, collections: [{ id: COLLECTION, name: 'LINE用', productCount: 1 }] });
      expect((await data(await act('PUT', '', { published: false, collectionId: null }))).published).toBe(false);
      world.legal = false;
      expect((await act('PUT', '', { published: true, collectionId: null })).status).toBe(409);
      world.legal = true; world.fee = false;
      expect((await act('PUT', '', { published: true, collectionId: null })).status).toBe(409);
      expect((await act('PUT', '', { published: 'yes', collectionId: null })).status).toBe(400);
      expect((await act('PUT', '', { published: true, collectionId: 'x' })).status).toBe(400);
      expect((await act('PUT', '', { published: false, collectionId: null }, { exp: 1 })).status).toBe(401);
      const other = { iss: 'https://other.myshopify.com/admin', dest: 'https://other.myshopify.com' };
      expect((await act('PUT', '', { published: false, collectionId: null }, other)).status).toBe(404);
      expect(count('shopping_connections WHERE published=1')).toBe(0);
    });

    it('利用料の承認へ、中の画面から進める。承認済みなら何も出さない', async () => {
      world.fee = false;
      await connect();
      expect(await data(await act('POST', '/approval'))).toEqual({ url: 'https://admin.shopify.com/approve' });
      world.fee = true;
      expect(await data(await act('POST', '/approval'))).toEqual({ url: null });
      expect((await act('POST', '/approval', undefined, { exp: 1 })).status).toBe(401);
    });

    it('その画面から来た時は、インストールの画面を通らず、選んだアカウントにつながる', async () => {
      const { authorize, cookie } = await begin('a2', await linkOf());
      expect(authorize.origin + authorize.pathname).toBe(`https://${SHOP}/admin/oauth/authorize`);
      const callback = async (shop: string) => (await visit(`/api/shopping/callback?${await signed({ shop, code: 'c', state: authorize.searchParams.get('state')!, timestamp: '2' })}`, cookie)).headers.get('Location');
      expect(await callback('other.myshopify.com')).toContain('shopify=failed');
      expect(await callback(SHOP)).toContain('shopify=done');
      expect(d.raw.prepare('SELECT account_id FROM shopping_connections').all()).toEqual([{ account_id: 'a2' }]);
    });

    it('お店の証明が無い・書き換えた・期限の切れた物では、そのお店を指せない', async () => {
      const plain = await data(await call('/api/shopping/connection/install?account_id=a', 'POST', {}));
      expect(plain.installUrl).toBe(ENV.SHOPIFY_INSTALL_URL);
      const link = await linkOf();
      const [, expires, mark] = link.split('~');
      for (const bad of [SHOP, `other.myshopify.com~${expires}~${mark}`, `${SHOP}~${Number(expires) + 60}~${mark}`, 7])
        expect((await call('/api/shopping/connection/install?account_id=a', 'POST', { link: bad })).status).toBe(410);
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31 * 60_000 });
      expect((await call('/api/shopping/connection/install?account_id=a', 'POST', { link })).status).toBe(410);
      vi.useRealTimers();
      expect(count('shopping_connect_tickets')).toBe(0);
    });

    it('別のお店とつながっているアカウントには、つながず理由を分けて返す', async () => {
      await connect();
      expect(await connect('a', 'other.myshopify.com')).toContain('shopify=other_shop');
      expect(count('shopping_connections')).toBe(1);
    });
  });

  it('ほかのアカウントでつないでいるお店は、取り上げない', async () => {
    await connect();
    expect(await connect('a2')).toContain('shopify=in_use');
    expect(d.raw.prepare('SELECT account_id FROM shopping_connections').all()).toEqual([{ account_id: 'a' }]);
  });

  it('スタッフと、ほかの組織の店からは触れない', async () => {
    expect((await call('/api/shopping/connection/install?account_id=a', 'POST', undefined, { ...gapOwner, id: 's', role: 'staff' })).status).toBe(403);
    expect((await call('/api/shopping/connection?account_id=b')).status).toBe(404);
  });

  it('設定がそろわない環境では、準備中のまま動かない', async () => {
    const response = await gapCall(app(gapOwner, { SHOPIFY_FEE_PERCENT: undefined }), '/api/shopping/connection?account_id=a');
    expect((await response.json() as { data: { ready: boolean } }).data.ready).toBe(false);
  });

  it('解除すると、鍵・カート・保存した住所が消え、Shopify からもアプリを外す', async () => {
    await connect(); await publish();
    await data(await liff('cart', { body: { variantId: VARIANT, quantity: 2 } }));
    await data(await liff('quote', { body: { delivery, remember: true } }));
    expect((await call('/api/shopping/connection?account_id=a', 'DELETE')).status).toBe(200);
    expect(count("shopping_connections WHERE status='active' OR access_token_encrypted IS NOT NULL OR refresh_token_encrypted IS NOT NULL")).toBe(0);
    expect(count("shopping_customers WHERE cart_json<>'[]' OR delivery_encrypted IS NOT NULL")).toBe(0);
    expect(world.uninstalled).toBe(1);
    expect((await liff('catalog')).status).toBe(404);
  });

  it('期限の切れた鍵は1回だけ新しくする', async () => {
    await connect();
    d.raw.exec("UPDATE shopping_connections SET access_expires_at='2020-01-01T00:00:00.000Z'");
    await data(await call('/api/shopping/connection?account_id=a'));
    await data(await call('/api/shopping/connection?account_id=a'));
    expect(world.refreshes).toBe(1);
  });
});

describe('LINE の中のショッピング', () => {
  beforeEach(async () => { await connect(); });

  it('公開するまでは、お客さまに商品を見せない', async () => {
    expect((await liff('catalog')).status).toBe(404);
    await publish();
    expect(await data(await liff('catalog'))).toMatchObject({ storeName: '見本の店', taxesIncluded: true, collections: [{ name: 'LINE用' }], products: [{ name: '見本の商品', variants: [{ label: '', price: 800, left: 2 }] }] });
  });

  it('閉じている試し用のお店は、アプリの鍵を1つだけ作って読み、鍵が消えたら作り直す', async () => {
    world.locked = true;
    await data(await publish());
    const pages = await Promise.all([liff('catalog'), liff('catalog'), liff('catalog')]);
    for (const page of pages) expect((await data(page)).products).toHaveLength(1);
    expect(world.keys).toEqual(['store-key-0']);
    world.keys = [];
    await toCheckout();
    expect(world.keys).toEqual(['store-key-0']);
  });

  it('本物のお店が自分で閉じた時と、許可が足りない時は、商品を出さず、読むたびに頼み直さない', async () => {
    world.locked = true; world.testShop = false;
    await data(await publish());
    expect((await liff('catalog')).status).toBe(503);
    expect((await liff('catalog')).status).toBe(503);
    expect([world.keys, world.asked]).toEqual([[], 1]);
    world.testShop = true; world.noKey = true;
    await data(await publish());
    expect((await liff('catalog')).status).toBe(503);
  });

  it('1つのコレクションだけを見せる店では、上の種類を出さない', async () => {
    await publish(COLLECTION);
    expect((await data(await liff('catalog'))).collections).toEqual([]);
  });

  it('本人が確かめられない人・ほかのアカウントの LIFF からは使えない', async () => {
    await publish();
    expect((await liff('catalog', { user: 'bad' })).status).toBe(401);
    expect((await liff('catalog', { liffId: 'liff-b' })).status).toBe(401);
  });

  it('カートは人ごとに分かれ、数を変えられ、0 で消える', async () => {
    await publish();
    await data(await liff('cart', { body: { variantId: VARIANT, quantity: 1, add: true } }));
    expect((await data(await liff('cart', { body: { variantId: VARIANT, quantity: 1, add: true } }))).lines[0].quantity).toBe(2);
    expect((await data(await liff('cart', { user: 'Uf2' }))).lines).toEqual([]);
    expect((await data(await liff('cart', { body: { variantId: VARIANT, quantity: 0 } }))).lines).toEqual([]);
    expect((await liff('cart', { body: { variantId: VARIANT, quantity: -1 } })).status).toBe(400);
  });

  it('見積もりに送料が入り、Shopify へ住所を日本の形で渡す', async () => {
    await publish();
    await data(await liff('cart', { body: { variantId: VARIANT, quantity: 2 } }));
    expect(await data(await liff('quote', { body: { delivery, remember: false } }))).toMatchObject({ subtotal: 1600, shipping: 870, shippingName: '通常配送', total: 2470, legalUrl: `https://${SHOP}/policies/legal-notice` });
    expect(world.carts[0]!.delivery.addresses[0].address.deliveryAddress).toMatchObject({ provinceCode: 'JP-13', zip: '150-0001', phone: '+81312345678' });
    expect(JSON.stringify(world.carts[0])).not.toContain('Uf');
  });

  it('送料を運送会社がその場で計算する店でも、送料と合計を出して支払いへ進める', async () => {
    await publish();
    await data(await liff('cart', { body: { variantId: VARIANT, quantity: 2 } }));
    world.shipping = false; world.carrier = 990; world.total = 1600;
    expect(await data(await liff('quote', { body: { delivery, remember: false } }))).toMatchObject({ subtotal: 1600, shipping: 990, shippingName: '宅配便', total: 2590 });
    expect((await data(await liff('checkout', { body: { delivery, total: 2590 } }))).checkoutUrl).toBe(`https://${SHOP}/checkouts/x`);
    // 税別の店：後から届いた送料の税は分からないので、税まで入った合計とは言わない。
    d.raw.exec('UPDATE shopping_connections SET taxes_included = 0');
    world.total = 1760;
    expect(await data(await liff('quote', { body: { delivery, remember: false } }))).toMatchObject({ shipping: 990, total: 2750, taxInTotal: false });
  });

  it('後から届く送料を読めなかった時は、送れない住所とは言わない', async () => {
    await publish();
    await data(await liff('cart', { body: { variantId: VARIANT, quantity: 2 } }));
    world.shipping = false; world.carrierBusy = true;
    expect(await (await liff('quote', { body: { delivery, remember: false } })).json()).toMatchObject({ error: 'shopify_busy' });
  });

  it('Shopify がカートを返さない時は、カートの中身が変わったとは言わない', async () => {
    await publish();
    await data(await liff('cart', { body: { variantId: VARIANT, quantity: 2 } }));
    world.noCart = true;
    const response = await liff('quote', { body: { delivery, remember: false } });
    expect(await response.json()).toMatchObject({ error: 'shopify_failed' });
  });

  it('合計は、割引を引いた Shopify の合計にそろえる。税別の店は、消費税まで入った合計かを返す', async () => {
    await publish();
    await data(await liff('cart', { body: { variantId: VARIANT, quantity: 2 } }));
    world.discount = 200; world.total = 2270;
    expect(await data(await liff('quote', { body: { delivery, remember: false } }))).toMatchObject({ total: 2270, taxInTotal: false });
    d.raw.exec('UPDATE shopping_connections SET taxes_included = 0');
    expect(await data(await liff('quote', { body: { delivery, remember: false } }))).toMatchObject({ total: 2270, taxInTotal: false });
    world.total = 2497;
    expect(await data(await liff('quote', { body: { delivery, remember: false } }))).toMatchObject({ total: 2497, taxInTotal: true });
  });

  it('住所は「次回から入力を省く」を選んだ人だけ暗号で残り、外すと消える', async () => {
    await publish();
    await data(await liff('cart', { body: { variantId: VARIANT, quantity: 2 } }));
    await data(await liff('quote', { body: { delivery, remember: true } }));
    expect(JSON.stringify(d.raw.prepare('SELECT * FROM shopping_customers').all())).not.toContain('渋谷区');
    expect((await data(await liff('cart'))).delivery).toMatchObject({ city: '渋谷区', postalCode: '1500001' });
    expect((await data(await liff('cart', { user: 'Uf2' }))).delivery).toBeNull();
    await data(await liff('quote', { body: { delivery, remember: false } }));
    expect((await data(await liff('cart'))).delivery).toBeNull();
  });

  it('入力の不足・送れない地域・売り切れ・値段の変化では、支払いへ進めない', async () => {
    await publish();
    await data(await liff('cart', { body: { variantId: VARIANT, quantity: 2 } }));
    const reason = async (body: unknown) => { const response = await liff('checkout', { body }); expect(response.status).toBeGreaterThanOrEqual(400); return (await response.json() as { error: string }).error; };
    expect(await reason({ delivery: { ...delivery, postalCode: '1' }, total: 2470 })).toBe('invalid_delivery');
    expect(await reason({ delivery, total: 1 })).toBe('price_changed');
    world.available = false;
    expect(await reason({ delivery, total: 2470 })).toBe('cart_changed');
    world.available = true; world.shipping = false;
    expect(await reason({ delivery, total: 2470 })).toBe('no_shipping');
    expect(count('shopping_customers WHERE attempt IS NOT NULL')).toBe(0);
  });
});

describe('注文の知らせ', () => {
  beforeEach(async () => { await connect(); await publish(); });
  const created = (mark: unknown, financial_status = 'paid') => ({ id: 900, name: '#1001', financial_status, note_attributes: mark });

  it('カードで払った注文は、ご注文の知らせ1通だけ。カートは空になり、履歴と結果に出る', async () => {
    const { mark, attempt } = await toCheckout();
    expect(await data(await liff(`result?attempt=${attempt}`))).toBeNull();
    expect(await webhook('orders/create', created(mark))).toBe(200);
    expect(await webhook('orders/create', created(mark))).toBe(200);
    expect(await webhook('orders/paid', { id: 900, note_attributes: mark, created_at: new Date().toISOString() })).toBe(200);
    expect(world.pushes).toHaveLength(1);
    expect(world.pushes[0]).toMatchObject({ to: 'Uf' });
    expect(world.pushes[0]!.text).toContain('ご注文ありがとうございます');
    expect((await data(await liff('cart'))).lines).toEqual([]);
    expect(await data(await liff(`result?attempt=${attempt}`))).toMatchObject({ number: '#1001', waiting: false, subtotal: 1600, shipping: 870, shippingName: '通常配送', total: 2470, lines: [{ name: '見本の商品', quantity: 2, amount: 1600 }] });
    expect((await data(await liff('orders'))).orders).toMatchObject([{ number: '#1001', total: 2470, items: [{ name: '見本の商品', quantity: 2 }] }]);
    expect((await data(await liff('orders', { user: 'Uf2' }))).orders).toEqual([]);
    expect(await data(await liff(`result?attempt=${attempt}`, { user: 'Uf2' }))).toBeNull();
  });

  it('注文の直後に Shopify がまだ注文を返さなくても、少し待って、その場で知らせを送る', async () => {
    const { mark } = await toCheckout();
    world.unseen = 1;
    expect(await webhook('orders/create', created(mark))).toBe(200);
    expect(world.pushes).toHaveLength(1);
    expect(world.charges).toHaveLength(1);
  });

  it('後払いは「お支払い待ち」を送り、支払われたら「お支払いを確認」を送る', async () => {
    const { mark } = await toCheckout();
    world.financial = 'PENDING';
    await webhook('orders/create', created(mark, 'pending'));
    expect(world.pushes[0]!.text).toContain('ご注文を受け付けました');
    expect(world.charges).toHaveLength(0);
    world.financial = 'PAID';
    await webhook('orders/paid', { id: 900, note_attributes: mark, created_at: new Date().toISOString() });
    expect(world.pushes.map((push) => push.text).join()).toContain('お支払いを確認しました');
    expect(world.pushes).toHaveLength(2);
  });

  it('支払い済みの合図が先に届いたら、Shopify に送り直してもらう', async () => {
    const { mark } = await toCheckout();
    expect(await webhook('orders/paid', { id: 900, note_attributes: mark, created_at: new Date().toISOString() })).toBe(409);
  });

  it('発送とキャンセルを送る。発送は配送会社を日本語で出す', async () => {
    const { mark } = await toCheckout();
    await webhook('orders/create', created(mark));
    await webhook('fulfillments/create', { id: 5, order_id: 900 });
    await webhook('orders/cancelled', { id: 900, note_attributes: mark });
    expect(world.pushes[1]!.text).toContain('ヤマト運輸');
    expect(world.pushes[2]!.text).toContain('ご注文をキャンセルしました');
    expect(new Set(world.pushes.map((push) => push.key)).size).toBe(3);
  });

  it('お店のサイトで買った注文・署名の違う合図は、何も残さない', async () => {
    expect(await webhook('orders/create', created([]))).toBe(200);
    expect(await webhook('fulfillments/create', { id: 5, order_id: 900 })).toBe(200);
    expect(await webhook('orders/create', created([]), { signature: 'x' })).toBe(401);
    expect(count('shopping_orders') + count('shopping_events')).toBe(0);
  });

  it('送れなかった知らせは後で同じ印で送り直し、二重には届かない', async () => {
    const { mark } = await toCheckout();
    world.lineStatus = 500;
    await webhook('orders/create', created(mark));
    expect(world.pushes).toHaveLength(0);
    world.lineStatus = 200;
    await runShoppingEvents(env(), { now: Date.now() + 2 * 60_000 });
    await runShoppingEvents(env(), { now: Date.now() + 3 * 60_000 });
    expect(world.pushes).toHaveLength(1);
    expect(world.pushes[0]!.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('ブロックした人には送らず、送れなかった記録を残す', async () => {
    const { mark } = await toCheckout();
    d.raw.exec("UPDATE friends SET is_following=0 WHERE id='f'");
    await webhook('orders/create', created(mark));
    expect(world.pushes).toHaveLength(0);
    expect(count("notification_instances WHERE status='excluded'")).toBe(1);
  });

  it('利用料は、支払われた商品の代金に対して1回だけ', async () => {
    const { mark } = await toCheckout();
    await webhook('orders/create', created(mark));
    await webhook('orders/paid', { id: 900, note_attributes: mark, created_at: new Date().toISOString() });
    expect(world.charges).toMatchObject([{ price: { amount: 32, currencyCode: 'JPY' }, key: `musubo-${ORDER}` }]);
  });

  it('利用料は、今の設定ではなく、お店が承認した率で請求する', async () => {
    const { mark } = await toCheckout();
    const old = { ...ENV };
    ENV.SHOPIFY_FEE_PERCENT = '5';
    try { await webhook('orders/create', created(mark)); } finally { Object.assign(ENV, old); }
    expect(world.charges).toMatchObject([{ price: { amount: 32 } }]);
  });

  it('利用料は、お知らせの回数の上限を過ぎても7日までは続け、解除の前にものせる', async () => {
    const { mark } = await toCheckout();
    world.financial = 'AUTHORIZED';
    await webhook('orders/create', created(mark, 'authorized'));
    expect(world.pushes[0]!.text).toContain('ご注文ありがとうございます');
    await webhook('orders/paid', { id: 900, note_attributes: mark, created_at: new Date().toISOString() });
    expect(world.charges).toHaveLength(0);
    d.raw.exec("UPDATE shopping_events SET attempts=12 WHERE kind='fee'");
    await runShoppingEvents(env(), { now: Date.now() + 86_400_000 });
    expect(count("shopping_events WHERE kind='fee' AND status='queued'")).toBe(1);
    world.financial = 'PAID';
    expect((await call('/api/shopping/connection?account_id=a', 'DELETE')).status).toBe(200);
    expect(world.charges).toHaveLength(1);
  });

  it('お客さまの記録が消えた後・時間がたった入金の合図は、受け取って終える', async () => {
    const { mark } = await toCheckout();
    expect(await webhook('orders/paid', { id: 900, note_attributes: mark, created_at: new Date(Date.now() - 2 * 3_600_000).toISOString() })).toBe(200);
    d.raw.exec('DELETE FROM shopping_customers');
    expect(await webhook('orders/paid', { id: 900, note_attributes: mark, created_at: new Date().toISOString() })).toBe(200);
  });

  it('公開を止めている間も注文履歴は見られ、アプリを外されたら止まる', async () => {
    const { mark } = await toCheckout();
    await webhook('orders/create', created(mark));
    await data(await call('/api/shopping/connection?account_id=a', 'PUT', { published: false, collectionId: null }));
    expect((await data(await liff('orders'))).orders).toHaveLength(1);
    await webhook('app/uninstalled', { id: 1 });
    expect((await liff('orders')).status).toBe(404);
    await webhook('shop/redact', {});
    expect(count('shopping_customers') + count('shopping_orders') + count('shopping_events')).toBe(0);
  });
});
