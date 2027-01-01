import { logger } from '@line-crm/shared/server';
import { decryptCredential, encryptCredential } from '@line-crm/db';
import type { Env } from '../../worker-env.js';
import { newSecret, sha256Hex } from '../ai-connect/index.js';
import { SHOPIFY_SCOPES, ShoppingError, type ShoppingConfig } from './config.js';
import { requestShopifyTokens, shopifyAdmin, shopifyStorefront, type ShopifyTokens } from './shopify-client.js';

type Bindings = Env['Bindings'];
const TICKET_MS = 30 * 60_000;
const LEASE_MS = 20_000;
export const iso = (time: number): string => new Date(time).toISOString();

export interface ShoppingConnectionRow {
  id: string; organization_id: string; account_id: string; shop_domain: string; shop_name: string; status: 'active' | 'stopped';
  access_token_encrypted: string | null; access_expires_at: string | null; refresh_token_encrypted: string | null;
  taxes_included: number; fee_line_id: string | null; fee_percent: number | null; published: number; collection_id: string | null; version: number;
}

/** 店も契約も生きている接続だけを使わせる。 */
const LIVE = `SELECT c.* FROM shopping_connections c
  JOIN tenants t ON t.id=c.organization_id AND t.status='active'
  JOIN line_accounts a ON a.id=c.account_id AND a.tenant_id=c.organization_id AND a.is_active=1 AND a.archived_at IS NULL
  WHERE c.status='active'`;
export const accountConnection = (db: D1Database, accountId: string): Promise<ShoppingConnectionRow | null> =>
  db.prepare(`${LIVE} AND c.account_id=?`).bind(accountId).first<ShoppingConnectionRow>();
export const shopConnection = (db: D1Database, shop: string): Promise<ShoppingConnectionRow | null> =>
  db.prepare(`${LIVE} AND c.shop_domain=?`).bind(shop).first<ShoppingConnectionRow>();
export const connectionById = (db: D1Database, id: string): Promise<ShoppingConnectionRow | null> =>
  db.prepare(`${LIVE} AND c.id=?`).bind(id).first<ShoppingConnectionRow>();

/** つなぎ始めた人のブラウザだけが続きをできる、30分の札。 */
export async function openTicket(db: D1Database, accountId: string, staffId: string, now: number): Promise<string> {
  const ticket = newSecret('msh_');
  await db.batch([
    db.prepare('DELETE FROM shopping_connect_tickets WHERE expires_at<=?').bind(iso(now)),
    db.prepare('INSERT INTO shopping_connect_tickets(ticket_hash,account_id,staff_id,expires_at) VALUES(?,?,?,?)').bind(await sha256Hex(ticket), accountId, staffId, iso(now + TICKET_MS)),
  ]);
  return ticket;
}

/** お店が決まった時に、札へお店を結び付ける。返した値を、許可の画面への印（state）に使う。 */
export async function bindTicket(db: D1Database, ticket: string, shop: string, now: number): Promise<boolean> {
  const result = await db.prepare('UPDATE shopping_connect_tickets SET shop_domain=? WHERE ticket_hash=? AND used_at IS NULL AND expires_at>?').bind(shop, await sha256Hex(ticket), iso(now)).run();
  return result.meta.changes === 1;
}
export const stateOf = (ticket: string): Promise<string> => sha256Hex(`state:${ticket}`);

async function takeTicket(db: D1Database, ticket: string, shop: string, now: number): Promise<{ account_id: string; staff_id: string } | null> {
  return db.prepare('UPDATE shopping_connect_tickets SET used_at=? WHERE ticket_hash=? AND shop_domain=? AND used_at IS NULL AND expires_at>? RETURNING account_id,staff_id')
    .bind(iso(now), await sha256Hex(ticket), shop, iso(now)).first<{ account_id: string; staff_id: string }>();
}

async function sealed(tokens: ShopifyTokens, key: string | undefined, now: number): Promise<[string, string, string]> {
  return [await encryptCredential(tokens.accessToken, key), iso(now + tokens.expiresIn * 1000), await encryptCredential(tokens.refreshToken, key)];
}

/** 期限の1分前からは新しくする。同時に来た時は片方だけが新しくし、もう片方は今の鍵が生きている間はそれを使う。 */
export async function shopToken(env: Bindings, config: ShoppingConfig, row: ShoppingConnectionRow, now = Date.now()): Promise<string> {
  const key = env.LINE_CREDENTIAL_ENCRYPTION_KEY;
  const usable = async (current: ShoppingConnectionRow | null, spare: number) =>
    current?.access_token_encrypted && Date.parse(current.access_expires_at ?? '') > now + spare ? decryptCredential(current.access_token_encrypted, key) : null;
  const token = await usable(row, 60_000);
  if (token) return token;
  const claimed = await env.DB.prepare("UPDATE shopping_connections SET refresh_lease_until=? WHERE id=? AND status='active' AND (refresh_lease_until IS NULL OR refresh_lease_until<=?) RETURNING *")
    .bind(iso(now + LEASE_MS), row.id, iso(now)).first<ShoppingConnectionRow>();
  if (!claimed) {
    const other = await usable(await connectionById(env.DB, row.id), 0);
    if (other) return other;
    throw new ShoppingError('shopify_busy');
  }
  const fresh = await usable(claimed, 60_000);
  if (fresh) {
    await env.DB.prepare('UPDATE shopping_connections SET refresh_lease_until=NULL WHERE id=?').bind(row.id).run();
    return fresh;
  }
  if (!claimed.refresh_token_encrypted) throw new ShoppingError('shopify_denied');
  const tokens = await requestShopifyTokens(row.shop_domain, {
    client_id: config.clientId, client_secret: config.clientSecret, grant_type: 'refresh_token', refresh_token: await decryptCredential(claimed.refresh_token_encrypted, key),
  });
  await env.DB.prepare("UPDATE shopping_connections SET access_token_encrypted=?,access_expires_at=?,refresh_token_encrypted=?,refresh_lease_until=NULL WHERE id=? AND status='active'")
    .bind(...await sealed(tokens, key, now), row.id).run();
  return tokens.accessToken;
}

export const adminFor = async <T>(env: Bindings, config: ShoppingConfig, row: ShoppingConnectionRow, query: string, variables: Record<string, unknown> = {}): Promise<T> =>
  shopifyAdmin<T>(row.shop_domain, await shopToken(env, config, row), query, variables);

const STOREFRONT_TITLE = 'musubo';
const KEY_MS = 10 * 60_000;
const NO_KEY_MS = 60_000;
/** 閉じているお店の鍵。同時に来ても作るのは1つ。作れなかった事も短く覚え、読むたびに頼み直さない。 */
const lockedShops = new Map<string, { until: number; token: Promise<string> }>();
async function storefrontToken(env: Bindings, config: ShoppingConfig, row: ShoppingConnectionRow): Promise<string> {
  const { shop } = await adminFor<{ shop: { plan: { partnerDevelopment: boolean }; storefrontAccessTokens: { nodes: Array<{ title: string; accessToken: string }> } } }>(env, config, row,
    '{shop{plan{partnerDevelopment} storefrontAccessTokens(first:100){nodes{title accessToken}}}}');
  // 鍵で読むのは、合言葉を外せない試し用のお店だけ。本物のお店が自分で閉じた時は、LINE でも売らない。
  if (!shop.plan.partnerDevelopment) throw new ShoppingError('store_locked');
  const made = shop.storefrontAccessTokens.nodes.find((item) => item.title === STOREFRONT_TITLE);
  if (made) return made.accessToken;
  // 許可が足りない時は、中身の無い返事が来る。
  const { storefrontAccessTokenCreate: result } = await adminFor<{ storefrontAccessTokenCreate: { storefrontAccessToken: { accessToken: string } | null } | null }>(env, config, row,
    'mutation($input:StorefrontAccessTokenInput!){storefrontAccessTokenCreate(input:$input){storefrontAccessToken{accessToken} userErrors{message}}}', { input: { title: STOREFRONT_TITLE } });
  if (!result?.storefrontAccessToken) {
    logger.warn('shopping.storefront_key_refused');
    throw new ShoppingError('store_locked');
  }
  return result.storefrontAccessToken.accessToken;
}

/** 商品とカートを読む口。閉じている試し用のお店は、アプリの鍵で読む。 */
export async function storefrontFor<T>(env: Bindings, config: ShoppingConfig, row: ShoppingConnectionRow, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const name = `${row.id}:${row.version}`;
  const withKey = async (): Promise<T> => {
    let known = lockedShops.get(name);
    if (!known || known.until <= Date.now()) {
      if (lockedShops.size >= 200) lockedShops.clear();
      const made = { until: Date.now() + KEY_MS, token: storefrontToken(env, config, row) };
      made.token.catch(() => { made.until = Date.now() + NO_KEY_MS; });
      lockedShops.set(name, made);
      known = made;
    }
    return shopifyStorefront<T>(row.shop_domain, query, variables, await known.token);
  };
  const known = lockedShops.get(name);
  if (known && known.until > Date.now()) {
    try { return await withKey(); } catch (error) {
      // 鍵が消されていたら、覚えを捨てて最初から読み直す。
      if (!(error instanceof ShoppingError) || error.code !== 'shopify_denied') throw error;
      lockedShops.delete(name);
    }
  }
  try {
    return await shopifyStorefront<T>(row.shop_domain, query, variables);
  } catch (error) {
    if (!(error instanceof ShoppingError) || error.code !== 'store_locked') throw error;
  }
  return withKey();
}

const TOPICS: ReadonlyArray<[topic: string, fields: string[]]> = [
  ['ORDERS_CREATE', ['id', 'name', 'note_attributes', 'financial_status']],
  ['ORDERS_PAID', ['id', 'note_attributes', 'created_at']],
  ['ORDERS_CANCELLED', ['id', 'note_attributes']],
  ['FULFILLMENTS_CREATE', ['id', 'order_id']],
  ['APP_UNINSTALLED', ['id']],
];
export const WEBHOOK_PATH = '/api/shopping/webhooks';

async function subscribeWebhooks(shop: string, token: string, config: ShoppingConfig): Promise<void> {
  const uri = new URL(WEBHOOK_PATH, config.callbackUrl).href;
  for (const [topic, includeFields] of TOPICS) {
    const data = await shopifyAdmin<{ webhookSubscriptionCreate: { userErrors: Array<{ message: string }> } }>(shop, token,
      'mutation($topic:WebhookSubscriptionTopic!,$input:WebhookSubscriptionInput!){webhookSubscriptionCreate(topic:$topic,webhookSubscription:$input){userErrors{message}}}',
      { topic, input: { uri, format: 'JSON', includeFields } });
    // 同じ合図がもう登録されている時は、成功とみなす。
    if (data.webhookSubscriptionCreate.userErrors.some((error) => !/already been taken/i.test(error.message))) throw new ShoppingError('webhook_failed');
  }
}

/** 利用料を承認する画面の URL。もう承認されていれば null。 */
export async function feeApprovalUrl(shop: string, token: string, config: ShoppingConfig, returnUrl = `${config.adminUrl}/settings/connections?shopify=done`): Promise<string | null> {
  if (approvedFee(await shopifyAdmin<Installation>(shop, token, `{${INSTALLATION}}`), config)) return null;
  const data = await shopifyAdmin<{ appSubscriptionCreate: { confirmationUrl: string | null; userErrors: unknown[] } }>(shop, token,
    'mutation($name:String!,$url:URL!,$test:Boolean,$lines:[AppSubscriptionLineItemInput!]!){appSubscriptionCreate(name:$name,returnUrl:$url,test:$test,lineItems:$lines){confirmationUrl userErrors{message}}}', {
      name: 'musubo ショッピング', url: returnUrl, test: config.feeTest,
      lines: [{ plan: { appUsagePricingDetails: { terms: feeTerms(config.feePercent), cappedAmount: { amount: config.feeCap, currencyCode: 'JPY' } } } }],
    });
  if (!data.appSubscriptionCreate.confirmationUrl || data.appSubscriptionCreate.userErrors.length) throw new ShoppingError('billing_failed');
  return data.appSubscriptionCreate.confirmationUrl;
}

interface Installation { currentAppInstallation: { activeSubscriptions: Array<{ status: string; test: boolean; lineItems: Array<{ id: string; plan: { pricingDetails: { __typename: string; terms?: string } } }> }> } }
const INSTALLATION = 'currentAppInstallation{activeSubscriptions{status test lineItems{id plan{pricingDetails{__typename ...on AppUsagePricing{terms}}}}}}';
const feeTerms = (percent: number): string => `LINE のショッピングで売れた商品の代金の ${percent}%`;
/** お店が承認した請求の行と率。試験の承認は、本番の請求には使わない。率は、承認の画面に出した文から読む。 */
function approvedFee(data: Installation, config: ShoppingConfig): { id: string; percent: number } | null {
  for (const plan of data.currentAppInstallation.activeSubscriptions) {
    if (plan.status !== 'ACTIVE' || plan.test !== config.feeTest) continue;
    for (const line of plan.lineItems) {
      const percent = Number(line.plan.pricingDetails.terms?.match(/ (\d+(?:\.\d+)?)%$/)?.[1]);
      if (line.plan.pricingDetails.__typename === 'AppUsagePricing' && percent > 0 && percent < 100) return { id: line.id, percent };
    }
  }
  return null;
}

export type ConnectResult = { kind: 'approve'; url: string } | { kind: 'done' } | { kind: 'in_use' } | { kind: 'other_shop' } | { kind: 'currency' };

/** Shopify で許可された後の仕上げ。鍵を受け取り、合図を登録し、利用料の承認へ進める。 */
export async function finishConnect(env: Bindings, config: ShoppingConfig, input: { ticket: string; shop: string; code: string; now: number }): Promise<ConnectResult> {
  const { shop, now } = input;
  const ticket = await takeTicket(env.DB, input.ticket, shop, now);
  if (!ticket) throw new ShoppingError('ticket_expired', 410);
  // 新しい鍵を受け取ると、同じお店の前の鍵は使えなくなる。使用中のお店は、受け取る前に断る。
  const current = await env.DB.prepare("SELECT id,account_id FROM shopping_connections WHERE shop_domain=? AND status='active'").bind(shop).first<{ id: string; account_id: string }>();
  if (current && current.account_id !== ticket.account_id) return { kind: 'in_use' };
  if (await env.DB.prepare("SELECT 1 FROM shopping_connections WHERE account_id=? AND shop_domain<>? AND status='active'").bind(ticket.account_id, shop).first()) return { kind: 'other_shop' };
  const tokens = await requestShopifyTokens(shop, { client_id: config.clientId, client_secret: config.clientSecret, code: input.code, expiring: '1' });
  const { shop: info } = await shopifyAdmin<{ shop: { name: string; currencyCode: string; taxesIncluded: boolean } }>(shop, tokens.accessToken, '{shop{name currencyCode taxesIncluded}}');
  if (info.currencyCode !== 'JPY') return { kind: 'currency' };
  const [access, expires, refresh] = await sealed(tokens, env.LINE_CREDENTIAL_ENCRYPTION_KEY, now);
  const at = iso(now);
  const written = current
    ? await env.DB.prepare("UPDATE shopping_connections SET shop_name=?,taxes_included=?,access_token_encrypted=?,access_expires_at=?,refresh_token_encrypted=?,refresh_lease_until=NULL,version=version+1,updated_at=? WHERE id=? AND status='active'")
      .bind(info.name, info.taxesIncluded ? 1 : 0, access, expires, refresh, at, current.id).run()
    : await env.DB.prepare(`INSERT INTO shopping_connections(id,organization_id,account_id,shop_domain,shop_name,taxes_included,access_token_encrypted,access_expires_at,refresh_token_encrypted,created_by,created_at,updated_at)
        SELECT ?,a.tenant_id,a.id,?,?,?,?,?,?,?,?,? FROM line_accounts a WHERE a.id=? AND a.is_active=1 AND a.archived_at IS NULL
          AND NOT EXISTS(SELECT 1 FROM shopping_connections c WHERE c.status='active' AND (c.account_id=a.id OR c.shop_domain=?))`)
      .bind(crypto.randomUUID(), shop, info.name, info.taxesIncluded ? 1 : 0, access, expires, refresh, ticket.staff_id, at, at, ticket.account_id, shop).run();
  if (written.meta.changes !== 1) return { kind: 'in_use' };
  await subscribeWebhooks(shop, tokens.accessToken, config);
  const url = await feeApprovalUrl(shop, tokens.accessToken, config);
  return url ? { kind: 'approve', url } : { kind: 'done' };
}

/** つなぎを止める。鍵と、お客さまの保存した住所・カートをすぐに消す。 */
export async function stopConnection(db: D1Database, id: string, now: number): Promise<void> {
  await db.batch([
    db.prepare("UPDATE shopping_connections SET status='stopped',published=0,access_token_encrypted=NULL,access_expires_at=NULL,refresh_token_encrypted=NULL,refresh_lease_until=NULL,version=version+1,updated_at=? WHERE id=? AND status='active'").bind(iso(now), id),
    db.prepare("UPDATE shopping_customers SET cart_json='[]',delivery_encrypted=NULL,attempt=NULL,updated_at=? WHERE connection_id=?").bind(iso(now), id),
    db.prepare("UPDATE shopping_events SET status='skipped',error_code='disconnected' WHERE connection_id=? AND status='queued'").bind(id),
  ]);
}

/** お店の Shopify からもアプリを外す。失敗しても、musubo 側はもう止まっている。 */
export async function uninstallApp(shop: string, token: string): Promise<void> {
  await shopifyAdmin(shop, token, 'mutation{appUninstall{userErrors{message}}}');
}

export interface ShopStatus {
  feeLineId: string | null;
  legalUrl: string | null;
  collections: Array<{ id: string; name: string; productCount: number }>;
}
interface StatusData extends Installation {
  shop: { shopPolicies: Array<{ type: string; url: string; body: string }> };
  collections: { nodes: Array<{ id: string; title: string; productsCount: { count: number } | null }> };
}

/** 公開してよいかを決める、今の Shopify の状態。 */
export async function readShopStatus(env: Bindings, config: ShoppingConfig, row: ShoppingConnectionRow): Promise<ShopStatus> {
  const data = await adminFor<StatusData>(env, config, row, `{${INSTALLATION} shop{shopPolicies{type url body}} collections(first:100,sortKey:TITLE){nodes{id title productsCount{count}}}}`);
  const legal = data.shop.shopPolicies.find((policy) => policy.type === 'LEGAL_NOTICE' && policy.body.trim());
  const fee = approvedFee(data, config);
  if ((fee?.id ?? null) !== row.fee_line_id || (fee?.percent ?? null) !== row.fee_percent) await env.DB.prepare('UPDATE shopping_connections SET fee_line_id=?,fee_percent=? WHERE id=?').bind(fee?.id ?? null, fee?.percent ?? null, row.id).run();
  return { feeLineId: fee?.id ?? null, legalUrl: legal?.url ?? null, collections: data.collections.nodes.map((item) => ({ id: item.id, name: item.title, productCount: item.productsCount?.count ?? 0 })) };
}

/** LINE で見せる商品と、公開を決める。musubo の画面からも、Shopify の中の画面からも、同じ条件で確かめる。 */
export async function saveShopping(env: Bindings, config: ShoppingConfig, row: ShoppingConnectionRow, body: { published?: unknown; collectionId?: unknown }): Promise<void> {
  const collection = body.collectionId;
  if (typeof body.published !== 'boolean' || !(collection === null || (typeof collection === 'string' && /^gid:\/\/shopify\/Collection\/\d{1,20}$/.test(collection)))) throw new ShoppingError('invalid_body', 400);
  if (body.published || collection) {
    const status = await readShopStatus(env, config, row);
    if (body.published && !status.feeLineId) throw new ShoppingError('billing_required', 409);
    if (body.published && !status.legalUrl) throw new ShoppingError('legal_notice_required', 409);
    if (collection && !status.collections.some((item) => item.id === collection)) throw new ShoppingError('collection_missing', 409);
  }
  await env.DB.prepare("UPDATE shopping_connections SET published=?,collection_id=?,version=version+1,updated_at=? WHERE id=? AND status='active'").bind(body.published ? 1 : 0, collection, iso(Date.now()), row.id).run();
}
