import { isShopDomain, type ShoppingConfig } from './config.js';
import { validHs256 } from './signature.js';

/** Shopify の管理画面の中に出す、musubo のアプリの画面。つなぐアカウントを選ぶのは、musubo の管理画面で行う。 */

const decode = (part: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0))));
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
};

/** 管理画面を開いている人の印（1分だけ使える）を確かめ、どのお店の画面かを返す。 */
export async function shopOfIdToken(header: string | undefined, config: ShoppingConfig, now: number): Promise<string | null> {
  const token = header?.match(/^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/)?.[1];
  if (!token) return null;
  const [head, body, signature] = token.split('.') as [string, string, string];
  if (decode(head)?.alg !== 'HS256' || !await validHs256(`${head}.${body}`, signature, config.clientSecret)) return null;
  const claims = decode(body);
  const seconds = now / 1000;
  if (!claims || claims.aud !== config.clientId || !(Number(claims.exp) > seconds) || !(Number(claims.nbf) <= seconds + 5)) return null;
  const shop = String(claims.dest ?? '').replace(/^https:\/\//, '');
  return isShopDomain(shop) && claims.iss === `https://${shop}/admin` ? shop : null;
}

export interface EmbeddedState { connected: boolean; accountName: string | null; feeApproved: boolean; published: boolean }
export async function embeddedState(db: D1Database, shop: string): Promise<EmbeddedState> {
  const row = await db.prepare(`SELECT a.name,c.fee_line_id,c.published FROM shopping_connections c
    JOIN tenants t ON t.id=c.organization_id AND t.status='active'
    JOIN line_accounts a ON a.id=c.account_id AND a.tenant_id=c.organization_id AND a.is_active=1 AND a.archived_at IS NULL
    WHERE c.shop_domain=? AND c.status='active'`).bind(shop).first<{ name: string; fee_line_id: string | null; published: number }>();
  return { connected: row !== null, accountName: row?.name ?? null, feeApproved: Boolean(row?.fee_line_id), published: row?.published === 1 };
}

const TEXT = {
  ja: {
    lead: 'お店の商品を、LINE の中のショッピングで見せて売れます。商品・在庫・お支払い・発送・返金は、今までどおり Shopify で行います。',
    loading: '読み込んでいます…', failed: '表示できませんでした。', retry: 'もう一度読み込む',
    offTitle: 'musubo とつなぐ', steps: ['［musubo とつなぐ］を押して、musubo にログインする', 'つなぐ LINE 公式アカウントを確かめて、［つなぐ］を押す', '利用料を確かめて、承認する'],
    connect: 'musubo とつなぐ', newTab: '新しいタブで開きます。', join: 'musubo をまだ使っていない方は、先にお申し込みください。', joinLink: 'musubo について見る',
    feeTitle: '利用料', fee: (percent: string, cap: string) => `LINE のショッピングで売れた商品の代金の ${percent}%（30日ごとに ${cap}円まで）。Shopify の請求にまとまります。売れるまでは、かかりません。`,
    onTitle: 'つながっています', account: 'LINE 公式アカウント', feeRow: '利用料の承認', shopRow: 'LINE のショッピング',
    approved: '承認済み', notApproved: 'まだです', open: '公開中', closed: '公開していません', manage: 'musubo で設定する',
    stop: 'つなぐのをやめる時は、musubo の「設定 › 連携」で解除するか、Shopify でこのアプリを削除してください。',
  },
  en: {
    lead: 'Show and sell your products inside LINE. Products, inventory, checkout, shipping and refunds all stay in Shopify.',
    loading: 'Loading…', failed: 'This page could not be loaded.', retry: 'Try again',
    offTitle: 'Connect to musubo', steps: ['Click "Connect to musubo" and log in to musubo', 'Check the LINE Official Account and confirm', 'Review and approve the usage fee'],
    connect: 'Connect to musubo', newTab: 'Opens in a new tab.', join: 'New to musubo? Sign up for a musubo account first.', joinLink: 'About musubo',
    feeTitle: 'Usage fee', fee: (percent: string, cap: string) => `${percent}% of the product total sold through LINE shopping, up to ¥${cap} every 30 days. It is billed through Shopify. There is no charge until you make a sale.`,
    onTitle: 'Connected', account: 'LINE Official Account', feeRow: 'Usage fee', shopRow: 'LINE shopping',
    approved: 'Approved', notApproved: 'Not approved yet', open: 'Published', closed: 'Not published', manage: 'Manage in musubo',
    stop: 'To disconnect, go to Settings › Connections in musubo, or uninstall this app in Shopify.',
  },
} as const;

const escape = (value: string): string => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const STYLE = `*{box-sizing:border-box}body{margin:0;background:#f1f1f1;color:#303030;font:14px/1.6 Inter,-apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif;word-break:auto-phrase}
main{max-width:660px;margin:0 auto;padding:20px 16px 40px;display:grid;gap:16px}h1{font-size:20px;line-height:1.4;margin:0}h2{font-size:14px;line-height:1.5;margin:0}p{margin:0}
section{background:#fff;border-radius:12px;box-shadow:0 1px 0 rgba(26,26,26,.07),0 0 0 1px rgba(0,0,0,.06);padding:16px;display:grid;gap:12px}ol{margin:0;padding-left:22px;display:grid;gap:6px}
dl{margin:0;display:grid}dl div{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 16px;padding:10px 0;border-top:1px solid #ebebeb}dl div:first-child{border-top:0}dt{color:#616161}dd{margin:0;font-weight:600;overflow-wrap:anywhere}
.do{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}.go{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:8px 18px;border:0;border-radius:10px;background:#303030;color:#fff;font:600 14px/1.4 inherit;font-family:inherit;text-decoration:none;cursor:pointer}.go:hover{background:#1a1a1a}
a:focus-visible,button:focus-visible{outline:2px solid #005bd3;outline-offset:2px}.sub{color:#616161}.sub a{color:#005bd3}.ok{color:#0c5132}[hidden]{display:none!important}@media(max-width:480px){.go{width:100%}}`;

export function embeddedPage(config: ShoppingConfig, shop: string, locale: string, nonce: string): string {
  const lang = locale.toLowerCase().startsWith('ja') || !locale ? 'ja' : 'en';
  const t = TEXT[lang];
  const link = `${config.adminUrl}/settings/connections?shopify_shop=${encodeURIComponent(shop)}`;
  const out = (label: string, className = 'go') => `<a class="${className}" href="${escape(link)}" target="_blank" rel="noopener">${label}</a>`;
  const words = JSON.stringify({ approved: t.approved, notApproved: t.notApproved, open: t.open, closed: t.closed }).replace(/</g, '\\u003c');
  // 画面を動かす部品は、Shopify の決まりで、ほかのどのスクリプトよりも先に置く。
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="shopify-api-key" content="${escape(config.clientId)}"><script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script><title>musubo</title><style>${STYLE}</style></head><body><main>
<h1>musubo</h1><p>${t.lead}</p>
<section id="wait" role="status"><p class="sub">${t.loading}</p></section>
<section id="bad" role="alert" hidden><p>${t.failed}</p><div class="do"><button class="go" id="again" type="button">${t.retry}</button></div></section>
<section id="off" hidden><h2>${t.offTitle}</h2><ol>${t.steps.map((step) => `<li>${step}</li>`).join('')}</ol><div class="do">${out(t.connect)}<span class="sub">${t.newTab}</span></div><p class="sub">${t.join} <a href="https://musubo.jp/" target="_blank" rel="noopener">${t.joinLink}</a></p></section>
<section id="on" hidden><h2 class="ok">${t.onTitle}</h2><dl><div><dt>${t.account}</dt><dd id="name"></dd></div><div><dt>${t.feeRow}</dt><dd id="fee"></dd></div><div><dt>${t.shopRow}</dt><dd id="shop"></dd></div></dl><div class="do">${out(t.manage)}<span class="sub">${t.newTab}</span></div><p class="sub">${t.stop}</p></section>
<section><h2>${t.feeTitle}</h2><p>${t.fee(String(config.feePercent), config.feeCap.toLocaleString('ja-JP'))}</p></section>
</main><script nonce="${nonce}">(()=>{const w=${words},$=(id)=>document.getElementById(id);let busy=false,shown=false;
const show=(id)=>{for(const key of ['wait','bad','off','on'])$(key).hidden=key!==id};
const load=async()=>{if(busy)return;busy=true;try{const r=await fetch('/api/shopping/embedded');if(!r.ok)throw 0;const d=(await r.json()).data;if(d.connected){$('name').textContent=d.accountName;$('fee').textContent=d.feeApproved?w.approved:w.notApproved;$('shop').textContent=d.published?w.open:w.closed}show(d.connected?'on':'off');shown=true}catch{if(!shown)show('bad')}finally{busy=false}};
$('again').addEventListener('click',()=>{show('wait');load()});document.addEventListener('visibilitychange',()=>{if(!document.hidden)load()});load()})()</script></body></html>`;
}

/** お店の管理画面の中だけに出せるようにする。 */
export const embeddedPolicy = (shop: string, nonce: string): string =>
  `frame-ancestors https://${shop} https://admin.shopify.com; script-src 'nonce-${nonce}' https://cdn.shopify.com; object-src 'none'; base-uri 'none'; form-action 'none'`;
