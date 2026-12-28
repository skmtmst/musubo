import type { Context } from 'hono';
import type { Env } from '../../worker-env.js';
import { base64url } from './secrets.js';

/** つなげる AI のアプリと、戻してよい所。ここに無い所へは、合言葉を渡さない。 */
const APPS = [
  { name: 'Claude', hosts: ['claude.ai', 'claude.com'], path: /^\/api\/mcp\/auth_callback$/ },
  { name: 'ChatGPT', hosts: ['chatgpt.com'], path: /^\/(?:connector_platform_oauth_redirect|connector\/oauth\/[\w-]{1,128})$/ },
] as const;

export interface RedirectTarget { app: string; host: string; desktop?: true }

/**
 * パソコンに入れた AI のアプリ（ChatGPT など）は、そのパソコンの中だけで開く口へ戻る（RFC 8252）。
 * 鍵を受け取れるのは、申し込みを始めたアプリだけ（PKCE）。それがどのアプリかは確かめられないので、
 * 名前は総称で出し、許可の画面で「自分がつなぎ始めた時だけ進む」よう注意する。
 */
function desktopTarget(url: URL): RedirectTarget | null {
  const local = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  return local && /^\/(?:auth\/)?callback(?:\/[\w-]{1,128})?$/.test(url.pathname) ? { app: 'パソコンの AI アプリ', host: `この端末の中（${url.host}）`, desktop: true } : null;
}

/** パソコンの中へ戻る時だけ、つなぐたびに変わるポートを除いて比べる（RFC 8252 7.3）。ほかは1文字も違わないこと。 */
function sameRedirect(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  const [a, b] = [new URL(registered), new URL(requested)];
  return desktopTarget(a) !== null && desktopTarget(b) !== null && a.hostname === b.hostname && a.pathname === b.pathname;
}

/** 戻り先が、決めたアプリの物かを確かめる。違えば null。 */
export function redirectTarget(uri: string): RedirectTarget | null {
  let url: URL;
  try { url = new URL(uri); } catch { return null; }
  if (url.username || url.password || url.search || url.hash) return null;
  const desktop = desktopTarget(url);
  if (desktop) return desktop;
  if (url.protocol !== 'https:' || url.port) return null;
  const app = APPS.find((item) => (item.hosts as readonly string[]).includes(url.hostname) && item.path.test(url.pathname));
  return app ? { app: app.name, host: url.hostname } : null;
}

const PREFIX = 'musubo-1.';

/**
 * アプリの登録番号に、戻り先そのものを書く。誰でも登録できる入口なので、DB に行を増やさせない。
 * 書き換えられても、戻り先は {@link redirectTarget} でもう一度確かめる。
 */
export function clientIdFor(redirectUris: readonly string[]): string {
  return PREFIX + base64url.encode(new TextEncoder().encode(JSON.stringify(redirectUris)));
}

export function clientRedirectUris(clientId: string): string[] | null {
  if (!clientId.startsWith(PREFIX) || clientId.length > 2000) return null;
  try {
    const uris: unknown = JSON.parse(new TextDecoder().decode(base64url.decode(clientId.slice(PREFIX.length))));
    return Array.isArray(uris) && uris.every((uri): uri is string => typeof uri === 'string' && redirectTarget(uri) !== null) ? uris : null;
  } catch { return null; }
}

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  target: RedirectTarget;
}

/** つなぐ申し込みを確かめる。戻り先が正しい時だけ、断る返事も戻り先へ返せる。 */
export function readAuthorizeRequest(read: (name: string) => string | undefined, resource: string): AuthorizeRequest | null {
  const clientId = read('client_id') ?? '';
  const redirectUri = read('redirect_uri') ?? '';
  const state = read('state') ?? '';
  const codeChallenge = read('code_challenge') ?? '';
  const target = redirectTarget(redirectUri);
  const requested = read('resource');
  const valid = target !== null
    && clientRedirectUris(clientId)?.some((uri) => sameRedirect(uri, redirectUri)) === true
    && read('response_type') === 'code'
    && read('code_challenge_method') === 'S256'
    && /^[\w-]{43}$/.test(codeChallenge)
    && state.length > 0 && state.length <= 2000
    && (!requested || requested === resource);
  return valid ? { clientId, redirectUri, state, codeChallenge, target } : null;
}

/** アプリへ返す URL。どの musubo からの返事かも添える（取り違えの防止、RFC 9207）。 */
export function redirectBack(request: AuthorizeRequest, issuer: string, answer: Record<string, string>): string {
  const url = new URL(request.redirectUri);
  for (const [key, value] of Object.entries({ ...answer, state: request.state, iss: issuer })) url.searchParams.set(key, value);
  return url.href;
}

export const issuerUrl = (c: Context<Env>): string => new URL(c.req.url).origin;
export const resourceUrl = (c: Context<Env>): string => `${issuerUrl(c)}/mcp`;

/** 合言葉の無い呼び出しに、つなぎ方の案内の場所を返す。 */
export const challengeHeader = (c: Context<Env>): string =>
  `Bearer resource_metadata="${issuerUrl(c)}/.well-known/oauth-protected-resource/mcp"`;
