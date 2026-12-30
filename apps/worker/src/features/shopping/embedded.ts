import type { Env } from '../../worker-env.js';
import { isShopDomain, type ShoppingConfig } from './config.js';
import { readShopStatus, shopConnection } from './connection.js';
import { shopProof, validHs256 } from './signature.js';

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

export interface EmbeddedState { connected: boolean; accountName: string | null; unreadable: boolean; feeApproved: boolean; published: boolean; connectUrl: string }
/** 今の Shopify の状態を読み直して返す。読めない時は、つながっているが読めないと返す。 */
export async function embeddedState(env: Env['Bindings'], config: ShoppingConfig, shop: string, now: number): Promise<EmbeddedState> {
  const row = await shopConnection(env.DB, shop);
  const status = row ? await readShopStatus(env, config, row).catch(() => null) : null;
  const account = row ? await env.DB.prepare('SELECT name FROM line_accounts WHERE id=?').bind(row.account_id).first<{ name: string }>() : null;
  return {
    connected: row !== null, accountName: account?.name ?? null, unreadable: row !== null && status === null, feeApproved: Boolean(status?.feeLineId), published: row?.published === 1,
    connectUrl: `${config.adminUrl}/settings/connections${row ? '' : `?shopify_link=${await shopProof(shop, config.clientSecret, now)}`}`,
  };
}

const TEXT = {
  ja: {
    lead: 'お店の商品を、LINE の中のショッピングで見せて売れます。商品・在庫・お支払い・発送・返金は、今までどおり Shopify で行います。',
    loading: '読み込んでいます…', failed: '連携の状態を読めませんでした。時間をおいて、もう一度お試しください。続く時は、', failedLink: 'musubo にお問い合わせください', retry: 'もう一度読み込む',
    offTitle: 'musubo と連携する', steps: ['［musubo と連携する］を押して、musubo にログインする', '連携する LINE 公式アカウントを確かめて、［連携する］を押す', '利用料を確かめて、承認する', 'LINE で見せる商品を選んで、公開する'],
    connect: 'musubo と連携する', newTab: '新しいタブで開きます。', join: 'musubo をまだ使っていない方は、先にお申し込みください。', joinLink: 'musubo について見る', only: '日本円で販売しているお店で使えます。',
    feeTitle: '利用料', fee: (percent: string, cap: string) => `LINE のショッピングで売れた商品の代金の ${percent}%（30日ごとに ${cap}円まで）。Shopify の請求にまとまります。売れるまでは、かかりません。`,
    onTitle: '連携しています', account: 'LINE 公式アカウント', feeRow: '利用料の承認', shopRow: 'LINE のショッピング',
    approved: '承認済み', notApproved: 'まだです', open: '公開中', closed: '公開していません', manage: 'musubo で設定する', pick: '開いたら、画面の上でこの LINE 公式アカウントを選んでください。', needFee: '利用料の承認がまだです。musubo の「設定 › 連携」の Shopify から承認すると、公開できます。', notOpen: 'まだ公開していません。musubo の「設定 › 連携」の Shopify で、見せる商品を選んで公開してください。', broken: 'Shopify の情報を読めなくなっています。musubo の「設定 › 連携」で、もう一度連携してください。',
    stop: '連携をやめる時は、musubo の「設定 › 連携」で解除するか、Shopify でこのアプリを削除してください。',
  },
  en: {
    lead: 'Show and sell your products inside LINE. Products, inventory, checkout, shipping and refunds all stay in Shopify.',
    loading: 'Loading…', failed: 'We could not load your connection. Please wait a moment and try again. If it keeps happening, ', failedLink: 'contact musubo', retry: 'Try again',
    offTitle: 'Connect to musubo', steps: ['Click "Connect to musubo" and log in to musubo', 'Check the LINE Official Account and confirm', 'Review and approve the usage fee', 'Choose the products to show in LINE and publish'],
    connect: 'Connect to musubo', newTab: 'Opens in a new tab.', join: 'New to musubo? Sign up for a musubo account first.', joinLink: 'About musubo', only: 'Available for stores that sell in Japanese yen (JPY).',
    feeTitle: 'Usage fee', fee: (percent: string, cap: string) => `${percent}% of the product total sold through LINE shopping, up to ¥${cap} every 30 days. It is billed through Shopify. There is no charge until you make a sale.`,
    onTitle: 'Connected', account: 'LINE Official Account', feeRow: 'Usage fee', shopRow: 'LINE shopping',
    approved: 'Approved', notApproved: 'Not approved yet', open: 'Published', closed: 'Not published', manage: 'Manage in musubo', pick: 'After it opens, select this LINE Official Account at the top of the page.', needFee: 'The usage fee is not approved yet. Approve it in musubo under Settings › Connections › Shopify to publish.', notOpen: 'Not published yet. Choose products and publish in musubo under Settings › Connections › Shopify.', broken: 'musubo can no longer read your store. Reconnect in musubo under Settings › Connections.',
    stop: 'To disconnect, go to Settings › Connections in musubo, or uninstall this app in Shopify.',
  },
} as const;

const escape = (value: string): string => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const STYLE = `*{box-sizing:border-box}body{margin:0;background:#f1f1f1;color:#303030;font:14px/1.6 Inter,-apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif;word-break:auto-phrase}
main{max-width:660px;margin:0 auto;padding:20px 16px 40px;display:grid;gap:16px}h1{font-size:20px;line-height:1.4;margin:0}h2{font-size:14px;line-height:1.5;margin:0}p{margin:0}
section{background:#fff;border-radius:12px;box-shadow:0 1px 0 rgba(26,26,26,.07),0 0 0 1px rgba(0,0,0,.06);padding:16px;display:grid;gap:12px}ol{margin:0;padding-left:22px;display:grid;gap:6px}
dl{margin:0;display:grid}dl div{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 16px;padding:10px 0;border-top:1px solid #ebebeb}dl div:first-child{border-top:0}dt{color:#616161}dd{margin:0;font-weight:600;overflow-wrap:anywhere}
.do{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}.go{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:8px 18px;border:0;border-radius:10px;background:#303030;color:#fff;font:600 14px/1.4 inherit;font-family:inherit;text-decoration:none;cursor:pointer}.go:hover{background:#1a1a1a}
a:focus-visible,button:focus-visible{outline:2px solid #005bd3;outline-offset:2px}.sub{color:#616161}.sub a{color:#005bd3}.ok{color:#0c5132}.todo{background:#fff1d6;border-radius:8px;padding:10px 12px;color:#4f3a00}[hidden]{display:none!important}@media(max-width:480px){.go{width:100%}}`;

export function embeddedPage(config: ShoppingConfig, locale: string, nonce: string): string {
  const lang = locale.toLowerCase().startsWith('ja') || !locale ? 'ja' : 'en';
  const t = TEXT[lang];
  const out = (label: string) => `<a class="go" data-out href="${escape(config.adminUrl)}/settings/connections" target="_blank" rel="noopener">${label}</a>`;
  const words = JSON.stringify({ approved: t.approved, notApproved: t.notApproved, open: t.open, closed: t.closed, needFee: t.needFee, notOpen: t.notOpen, broken: t.broken }).replace(/</g, '\\u003c');
  // 画面を動かす部品は、Shopify の決まりで、ほかのどのスクリプトよりも先に置く。
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="shopify-api-key" content="${escape(config.clientId)}"><script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script><title>musubo</title><style>${STYLE}</style></head><body><main>
<h1>musubo</h1><p>${t.lead}</p>
<section id="wait" role="status"><p class="sub">${t.loading}</p></section>
<section id="bad" role="alert" hidden><p>${t.failed}<a href="https://musubo.jp/contact/" target="_blank" rel="noopener">${t.failedLink}</a></p><div class="do"><button class="go" id="again" type="button">${t.retry}</button></div></section>
<section id="off" hidden><h2>${t.offTitle}</h2><ol>${t.steps.map((step) => `<li>${step}</li>`).join('')}</ol><div class="do">${out(t.connect)}<span class="sub">${t.newTab}</span></div><p class="sub">${t.only}</p><p class="sub">${t.join} <a href="https://musubo.jp/" target="_blank" rel="noopener">${t.joinLink}</a></p></section>
<section id="on" hidden><h2 class="ok">${t.onTitle}</h2><p class="todo" id="todo" hidden></p><dl><div><dt>${t.account}</dt><dd id="name"></dd></div><div><dt>${t.feeRow}</dt><dd id="fee"></dd></div><div><dt>${t.shopRow}</dt><dd id="shop"></dd></div></dl><div class="do">${out(t.manage)}<span class="sub">${t.newTab}</span></div><p class="sub">${t.pick}</p><p class="sub">${t.stop}</p></section>
<section><h2>${t.feeTitle}</h2><p>${t.fee(String(config.feePercent), config.feeCap.toLocaleString('ja-JP'))}</p></section>
</main><script nonce="${nonce}">(()=>{const w=${words},$=(id)=>document.getElementById(id);let busy=false,shown=false;
const show=(id)=>{for(const key of ['wait','bad','off','on'])$(key).hidden=key!==id};
const load=async()=>{if(busy)return;busy=true;try{const r=await fetch('/api/shopping/embedded');if(!r.ok)throw 0;const d=(await r.json()).data;for(const a of document.querySelectorAll('[data-out]'))a.href=d.connectUrl;if(d.connected){const todo=d.unreadable?w.broken:!d.feeApproved?w.needFee:!d.published?w.notOpen:'';$('todo').textContent=todo;$('todo').hidden=!todo;$('name').textContent=d.accountName;$('fee').textContent=d.unreadable?'—':d.feeApproved?w.approved:w.notApproved;$('shop').textContent=d.published?w.open:w.closed}show(d.connected?'on':'off');shown=true}catch{if(!shown)show('bad')}finally{busy=false}};
$('again').addEventListener('click',()=>{show('wait');load()});document.addEventListener('visibilitychange',()=>{if(!document.hidden)load()});load()})()</script></body></html>`;
}

/** お店の管理画面の中だけに出せるようにする。 */
export const embeddedPolicy = (shop: string | null, nonce: string): string =>
  `frame-ancestors ${shop ? `https://${shop} ` : ''}https://admin.shopify.com; script-src 'nonce-${nonce}' https://cdn.shopify.com; object-src 'none'; base-uri 'none'; form-action 'none'`;

/** 枠の中に、読める文で失敗を出す。設定がまだの時と、署名の合わない時に使う。 */
export const embeddedError = (): string => `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>musubo</title><style>${STYLE}</style></head><body><main><h1>musubo</h1><section role="alert"><p>この画面を開けませんでした。Shopify の管理画面の「アプリ」から、もう一度開いてください。</p><p lang="en">This page could not be opened. Please open the app again from Apps in your Shopify admin.</p></section></main></body></html>`;
