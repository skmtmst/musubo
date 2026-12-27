import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { clientIdFor, exchangeCode, issuerUrl, readAuthorizeRequest, redirectTarget, refreshTokens, resourceUrl } from '../features/ai-connect/index.js';

/** 外の AI のアプリが、ログインでつなぐための公開口。ここだけでは何も許可しない。 */
export const aiConnectOauth = new Hono<Env>();

for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
  aiConnectOauth.get(path, (c) => c.json({
    resource: resourceUrl(c),
    authorization_servers: [issuerUrl(c)],
    bearer_methods_supported: ['header'],
    resource_name: 'musubo',
  }));
}

for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp']) {
  aiConnectOauth.get(path, (c) => c.json({
    issuer: issuerUrl(c),
    authorization_endpoint: `${issuerUrl(c)}/oauth/ai/authorize`,
    token_endpoint: `${issuerUrl(c)}/oauth/ai/token`,
    registration_endpoint: `${issuerUrl(c)}/oauth/ai/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
  }));
}

aiConnectOauth.post('/oauth/ai/register', async (c) => {
  const body = await c.req.json<{ redirect_uris?: unknown }>().catch(() => null);
  const uris = body?.redirect_uris;
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > 5 || !uris.every((uri): uri is string => typeof uri === 'string' && uri.length <= 300 && redirectTarget(uri) !== null)) {
    return c.json({ error: 'invalid_redirect_uri' }, 400);
  }
  return c.json({
    client_id: clientIdFor(uris),
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: redirectTarget(uris[0]!)!.app,
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }, 201);
});

/** 申し込みの形だけを見て、管理画面の確かめの画面へ渡す。許可はそこで人が出す。 */
aiConnectOauth.get('/oauth/ai/authorize', (c) => {
  const admin = c.env.ADMIN_PUBLIC_URL?.trim().replace(/\/+$/, '');
  if (!admin) return c.json({ error: 'temporarily_unavailable' }, 503);
  const request = readAuthorizeRequest((name) => c.req.query(name), resourceUrl(c));
  if (!request) return c.json({ error: 'invalid_request' }, 400);
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  return c.redirect(`${admin}/ai-connect${new URL(c.req.url).search}`, 302);
});

aiConnectOauth.post('/oauth/ai/token', async (c) => {
  c.header('Cache-Control', 'no-store');
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const read = (name: string): string => { const value = form[name]; return typeof value === 'string' && value.length <= 4000 ? value : ''; };
  const now = Date.now();
  if (read('resource') && read('resource') !== resourceUrl(c)) return c.json({ error: 'invalid_target' }, 400);
  const grant = read('grant_type');
  if (grant !== 'authorization_code' && grant !== 'refresh_token') return c.json({ error: 'unsupported_grant_type' }, 400);
  const tokens = grant === 'authorization_code'
    ? await exchangeCode(c.env.DB, { code: read('code'), clientId: read('client_id'), redirectUri: read('redirect_uri'), verifier: read('code_verifier'), now })
    : await refreshTokens(c.env.DB, read('refresh_token'), now);
  return tokens ? c.json(tokens) : c.json({ error: 'invalid_grant' }, 400);
});
