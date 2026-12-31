import type { Env } from '../../worker-env.js';
import { isShopDomain, type ShoppingConfig } from './config.js';
import { sha256Hex } from '../ai-connect/index.js';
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

export interface EmbeddedState {
  connected: boolean; accountName: string | null; unreadable: boolean; feeApproved: boolean; legalNotice: boolean; published: boolean;
  collectionId: string | null; collections: Array<{ id: string; name: string; productCount: number }>; connectUrl: string;
}
/** 今の Shopify の状態を読み直して返す。読めない時は、もう一度連携できるリンクにする。連携した後のリンクは、アカウントの番号を出さず、照らし合わせる印だけを付ける。読めない時は、つながっているが読めないと返す。 */
export async function embeddedState(env: Env['Bindings'], config: ShoppingConfig, shop: string, now: number): Promise<EmbeddedState> {
  const row = await shopConnection(env.DB, shop);
  const status = row ? await readShopStatus(env, config, row).catch(() => null) : null;
  const account = row ? await env.DB.prepare('SELECT name FROM line_accounts WHERE id=?').bind(row.account_id).first<{ name: string }>() : null;
  return {
    connected: row !== null, accountName: account?.name ?? null, unreadable: row !== null && status === null, feeApproved: Boolean(status?.feeLineId), legalNotice: Boolean(status?.legalUrl), published: row?.published === 1,
    collectionId: row?.collection_id ?? null, collections: status?.collections ?? [],
    connectUrl: `${config.adminUrl}/settings/connections?${row && status ? `shopify_open=${(await sha256Hex(`musubo-account:${row.account_id}`)).slice(0, 16)}` : `shopify_link=${await shopProof(shop, config.clientSecret, now)}`}`,
  };
}

const TEXT = {
  ja: {
    lead: 'Shopify の商品を、LINE の中で売れます。', loading: '読み込んでいます…', failed: '読み込めませんでした。', failedLink: 'お問い合わせ', retry: 'もう一度読み込む',
    offTitle: 'はじめ方', steps: ['musubo にログインする', 'LINE 公式アカウントを選ぶ', '利用料を承認して、商品を公開する'], connect: 'musubo と連携する', only: '日本円で販売し、特定商取引法に基づく表示を登録したお店で使えます。', joinLink: 'musubo に申し込む',
    feeTitle: '利用料', fee: (percent: string, cap: string) => `LINE で売れた商品代金の ${percent}%（30日ごとに最大 ${cap}円）。Shopify の請求にまとまります。`,
    onTitle: '連携しています', account: 'LINE 公式アカウント', state: 'LINE での販売', open: '公開中', closed: '公開していません', open_app: 'musubo を開く',
    needFee: '利用料を承認すると、公開できます。', approve: '利用料を確かめる', needLegal: '特定商取引法に基づく表示を登録すると、公開できます。', legal: '登録する', broken: '時間をおいても変わらない時は、もう一度連携してください。', brokenTitle: 'お店の情報を読めません', again: 'もう一度連携する',
    products: 'LINE で見せる商品', all: 'すべての商品', items: (count: string) => `（${count}点）`, publish: '公開する', save: '保存する', stop: '公開を止める', saved: '保存しました。', published: '公開しました。', stopped: '公開を止めました。', notSaved: '保存できませんでした。もう一度お試しください。', newTab: '新しいタブで開く',
  },
  en: {
    lead: 'Sell your Shopify products inside LINE.', loading: 'Loading…', failed: 'Could not load.', failedLink: 'Contact us', retry: 'Try again',
    offTitle: 'Get started', steps: ['Log in to musubo', 'Choose your LINE Official Account', 'Approve the usage fee and publish your products'], connect: 'Connect to musubo', only: 'For stores that sell in Japanese yen (JPY) and have a legal notice.', joinLink: 'Sign up for musubo',
    feeTitle: 'Usage fee', fee: (percent: string, cap: string) => `${percent}% of product sales made through LINE, up to ¥${cap} every 30 days. Billed through Shopify.`,
    onTitle: 'Connected', account: 'LINE Official Account', state: 'Selling in LINE', open: 'Published', closed: 'Not published', open_app: 'Open musubo',
    needFee: 'Approve the usage fee to publish.', approve: 'Review usage fee', needLegal: 'Add your legal notice (Act on Specified Commercial Transactions) to publish.', legal: 'Add legal notice', broken: 'If this does not clear up shortly, please connect again.', brokenTitle: 'We cannot read your store', again: 'Connect again',
    products: 'Products to show in LINE', all: 'All products', items: (count: string) => ` (${count} items)`, publish: 'Publish', save: 'Save', stop: 'Unpublish', saved: 'Saved.', published: 'Published.', stopped: 'Unpublished.', notSaved: 'Could not save. Please try again.', newTab: 'opens in a new tab',
  },
} as const;

const escape = (value: string): string => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const STYLE = `*{box-sizing:border-box}body{margin:0;background:#f1f1f1;color:#303030;font:14px/1.6 Inter,-apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif;word-break:auto-phrase}
main{max-width:660px;margin:0 auto;padding:20px 16px 40px;display:grid;gap:16px}h1{font-size:20px;line-height:1.4;margin:0}h2{font-size:14px;line-height:1.5;margin:0}p{margin:0}
section{background:#fff;border-radius:12px;box-shadow:0 1px 0 rgba(26,26,26,.07),0 0 0 1px rgba(0,0,0,.06);padding:16px;display:grid;gap:12px}ol{margin:0;padding-left:22px;display:grid;gap:6px}
dl{margin:0;display:grid}dl div{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 16px;padding:10px 0;border-top:1px solid #ebebeb}dl div:first-child{border-top:0}dt{color:#616161}dd{margin:0;font-weight:600;overflow-wrap:anywhere}
.do{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}.go{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:8px 18px;border:0;border-radius:10px;background:#303030;color:#fff;font:600 14px/1.4 inherit;font-family:inherit;text-decoration:none;cursor:pointer}.go:hover{background:#1a1a1a}
a:focus-visible,button:focus-visible,select:focus-visible{outline:2px solid #005bd3;outline-offset:2px}.go svg{width:14px;height:14px;margin-left:8px}.go:disabled{background:#d4d4d4;color:#616161;cursor:default}.plain{min-height:44px;padding:8px 16px;border:1px solid #8a8a8a;border-radius:10px;background:#fff;color:#303030;font:600 14px/1.4 inherit;font-family:inherit;cursor:pointer}.link{color:#005bd3;padding:10px 4px;justify-self:start}.link svg{width:12px;height:12px;margin-left:5px}#need,form{display:grid;gap:12px;margin:0}label{font-weight:600}select{width:100%;min-height:44px;padding:8px 12px;border:1px solid #8a8a8a;border-radius:8px;background:#fff;color:inherit;font:inherit}.note:empty{display:none}.sub{color:#616161}.ok{color:#0c5132}.todo{background:#fff1d6;border-radius:8px;padding:10px 12px;color:#4f3a00}[hidden]{display:none!important}@media(max-width:480px){.go,.plain{width:100%}}`;

/** 新しいタブで開く印。 */
const ARROW = '<svg aria-hidden="true" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10l6-6M5 4h5v5"/></svg>';

export function embeddedPage(config: ShoppingConfig, shop: string, locale: string, nonce: string): string {
  const lang = locale.toLowerCase().startsWith('ja') || !locale ? 'ja' : 'en';
  const t = TEXT[lang];
  const out = (label: string, id: string) => `<a class="go" id="${id}" data-out aria-describedby="tab" href="${escape(config.adminUrl)}/settings/connections" target="_blank" rel="noopener">${label}${ARROW}</a>`;
  const { fee: _fee, steps: _steps, items, ...plain } = t;
  const words = JSON.stringify({ ...plain, items: items('#') }).replace(/</g, '\\u003c');
  // 画面を動かす部品は、Shopify の決まりで、ほかのどのスクリプトよりも先に置く。
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="shopify-api-key" content="${escape(config.clientId)}"><script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script><title>musubo</title><style>${STYLE}</style></head><body><main>
<h1>musubo</h1><p>${t.lead}</p>
<section id="wait" role="status"><p class="sub">${t.loading}</p></section>
<section id="bad" role="alert" hidden><p>${t.failed}</p><div class="do"><button class="go" id="again" type="button">${t.retry}</button><a class="link" href="https://musubo.jp/contact/" target="_blank" rel="noopener">${t.failedLink}</a></div></section>
<section id="off" hidden><h2>${t.offTitle}</h2><ol>${t.steps.map((step) => `<li>${step}</li>`).join('')}</ol><div class="do">${out(t.connect, 'start')}<a class="link" href="${escape(config.adminUrl)}/register" target="_blank" rel="noopener">${t.joinLink}</a></div><p class="sub">${t.only}</p></section>
<section id="on" hidden><h2 class="ok" id="title">${t.onTitle}</h2><dl><div><dt>${t.account}</dt><dd id="name"></dd></div><div><dt>${t.state}</dt><dd id="state"></dd></div></dl>
<div id="need" hidden><p class="todo" id="todo"></p><div class="do"><button class="go" id="approve" type="button">${t.approve}</button><a class="go" id="legal" target="_top" href="https://${escape(shop)}/admin/settings/legal">${t.legal}</a>${out(t.again, 'again2')}</div></div>
<form id="sell" hidden><label for="products">${t.products}</label><select id="products"></select><div class="do"><button class="go" id="save" type="submit"></button><button class="plain" id="stop" type="button">${t.stop}</button></div></form>
<p class="note" id="note" role="status"></p><a class="link" data-out target="_blank" rel="noopener" href="${escape(config.adminUrl)}/settings/connections">${t.open_app}${ARROW}</a></section>
<span id="tab" hidden>${t.newTab}</span>
<section><h2>${t.feeTitle}</h2><p>${t.fee(String(config.feePercent), config.feeCap.toLocaleString('ja-JP'))}</p></section>
</main><script nonce="${nonce}">(()=>{const w=${words},$=(id)=>document.getElementById(id),hide=(id,off)=>{$(id).hidden=off};let busy=false,shown=false,now=null;
const show=(id)=>{for(const key of ['wait','bad','off','on'])hide(key,key!==id)};
const call=async(method,path,body)=>{const r=await fetch('/api/shopping/embedded'+path,{method,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});if(!r.ok)throw new Error(String(r.status));return(await r.json()).data};
const touch=()=>{$('save').textContent=now.published?w.save:w.publish;$('save').disabled=now.published&&$('products').value===(now.collectionId||'')};
const draw=(d,keep)=>{const picked=keep&&now?$('products').value:null;now=d;for(const a of document.querySelectorAll('[data-out]'))a.href=d.connectUrl;
if(d.connected){$('name').textContent=d.accountName;$('title').textContent=d.unreadable?w.brokenTitle:w.onTitle;$('title').className=d.unreadable?'':'ok';$('state').parentElement.hidden=d.unreadable;$('state').textContent=d.published?w.open:w.closed;
const need=d.unreadable?'broken':!d.feeApproved?'needFee':!d.legalNotice?'needLegal':'';hide('need',!need);$('todo').textContent=need?w[need]:'';hide('approve',need!=='needFee');hide('legal',need!=='needLegal');$('again2').hidden=need!=='broken';hide('sell',Boolean(need)&&!(d.published&&!d.unreadable));
$('products').replaceChildren(new Option(w.all,''),...d.collections.map((c)=>new Option(c.name+w.items.replace('#',c.productCount),c.id)));$('products').value=picked??d.collectionId??'';if($('products').selectedIndex<0)$('products').value='';hide('stop',!d.published);touch()}
show(d.connected?'on':'off');shown=true};
const lock=(on)=>{busy=on;for(const id of ['save','stop','approve','products'])$(id).disabled=on;if(!on&&now&&now.connected)touch()};
const load=async()=>{if(busy)return;busy=true;try{draw(await call('GET',''),shown)}catch{if(!shown)show('bad')}finally{busy=false}};
const put=async(published)=>{if(busy)return;const was=now.published;lock(true);$('note').textContent='';try{draw(await call('PUT','',{published,collectionId:$('products').value||null}));$('note').textContent=!published?w.stopped:was?w.saved:w.published}catch{$('note').textContent=w.notSaved}finally{lock(false)}};
$('products').addEventListener('change',()=>{$('note').textContent='';touch()});$('sell').addEventListener('submit',(e)=>{e.preventDefault();put(true)});$('stop').addEventListener('click',()=>put(false));
$('approve').addEventListener('click',async()=>{if(busy)return;lock(true);$('note').textContent='';let url=null,ok=false;try{url=(await call('POST','/approval')).url;ok=true}catch{$('note').textContent=w.notSaved}finally{lock(false)}if(url)open(url,'_top');else if(ok)load()});
$('again').addEventListener('click',()=>{show('wait');load()});document.addEventListener('visibilitychange',()=>{if(!document.hidden)load()});load()})()</script></body></html>`;
}

/** お店の管理画面の中だけに出せるようにする。 */
export const embeddedPolicy = (shop: string | null, nonce: string): string =>
  `frame-ancestors ${shop ? `https://${shop} ` : ''}https://admin.shopify.com; script-src 'nonce-${nonce}' https://cdn.shopify.com; object-src 'none'; base-uri 'none'; form-action 'none'`;

/** 枠の中に、読める文で失敗を出す。設定がまだの時と、署名の合わない時に使う。 */
export const embeddedError = (): string => `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>musubo</title><style>${STYLE}</style></head><body><main><h1>musubo</h1><section role="alert"><p>開けませんでした。Shopify の「アプリ」から、もう一度開いてください。</p><p lang="en">Could not open. Please open the app again from Apps in Shopify.</p></section></main></body></html>`;
