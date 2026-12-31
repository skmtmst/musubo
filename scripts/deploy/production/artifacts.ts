import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join, resolve } from 'node:path';
import { unstable_readConfig } from 'wrangler';
import { securityHeaders, parseSecurityHeaders, assertPreviewPolicy, PREVIEW_HEADERS_PATH, PREVIEW_HEADERS_URL } from '../../security/csp-policy.mjs';
import { assertSha, cloudflare, command, requireValue } from './common.js';

export function headerRules(source: string): Map<string, string> {
  return new Map(Object.entries(securityHeaders(source)));
}

export function assertHeaderRules(source: string, actual: string, kind: 'admin' | 'worker'): void {
  const wantedBlocks = parseSecurityHeaders(source), foundBlocks = parseSecurityHeaders(actual);
  if (!isDeepStrictEqual([...wantedBlocks.keys()], [...foundBlocks.keys()]) || (kind === 'worker' && wantedBlocks.size !== 1)) throw new Error('headers_block_changed');
  if (kind === 'admin' && wantedBlocks.has(PREVIEW_HEADERS_PATH)) {
    const wantedPreview = securityHeaders(source, PREVIEW_HEADERS_URL), foundPreview = securityHeaders(actual, PREVIEW_HEADERS_URL);
    assertPreviewPolicy(wantedPreview); assertPreviewPolicy(foundPreview);
    if (!isDeepStrictEqual(wantedPreview, foundPreview)) throw new Error('preview_headers_changed');
  }
  const wanted = headerRules(source), found = headerRules(actual);
  if (kind === 'admin' && ['access-control-allow-origin', 'access-control-allow-credentials'].some(name => wanted.has(name) || found.has(name))) throw new Error('global_cors_forbidden');
  const required = ['x-content-type-options', 'referrer-policy', 'permissions-policy', 'content-security-policy', 'x-robots-tag', kind === 'admin' ? 'x-frame-options' : 'content-security-policy-report-only'];
  for (const name of required) if (!wanted.get(name) || wanted.get(name) !== found.get(name)) throw new Error('headers_missing_or_changed');
  const csp = wanted.get('content-security-policy')!;
  if (!csp.includes("object-src 'none'") || (kind === 'admin' ? !csp.includes("frame-ancestors 'none'") || wanted.get('x-frame-options') !== 'DENY' : !csp.includes('https://*.line.me') || found.has('x-frame-options'))) throw new Error('headers_policy');
}
export function verifyHeaders(kind: 'admin' | 'worker'): void {
  const source = kind === 'admin' ? 'apps/web/public/_headers' : 'apps/worker/public/_headers';
  const built = kind === 'admin' ? 'apps/web/out/_headers' : 'apps/worker/dist/client/_headers';
  assertHeaderRules(readFileSync(source, 'utf8'), readFileSync(built, 'utf8'), kind);
  if (kind === 'admin') {
    // Every exported page must reference its same-origin external bootstrap.
    const root = resolve('apps/web/out');
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) { if (entry.name !== '_next') walk(path); continue; }
        if (entry.name.endsWith('.html')) assertBootstrap(readFileSync(path, 'utf8'), file => {
          const target = resolve(root, `.${file.split('?')[0]}`);
          return target.startsWith(`${root}/`) && existsSync(target);
        });
      }
    };
    if (!existsSync(join(root, 'login.html'))) throw new Error('login_html_missing');
    walk(root);
  }
}
export function assertReleaseInputs(): void {
  const source = unstable_readConfig({ config: 'apps/worker/wrangler.toml' });
  if (requireValue(process.env.SECURITY_WORKER_NAME) !== source.name) throw new Error('production_identity');
  if (requireValue(process.env.PAGES_PROJECT_NAME) !== source.vars.ADMIN_PAGES_PROJECT) throw new Error('pages_project');
  requireValue(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);
}
export function prepareAdmin(): void {
  assertReleaseInputs();
  verifyHeaders('admin');
}
export function assertBootstrap(html: string, exists: (file: string) => boolean): void {
  for (const tag of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = tag[1], code = tag[2];
    const src = attrs.match(/\bsrc=["']([^"']+)["']/i)?.[1];
    if (src) {
      if (src.startsWith('/') && !src.startsWith('//') && !exists(src)) throw new Error('bootstrap_missing');
      continue;
    }
    const type = attrs.match(/\btype=["']([^"']+)["']/i)?.[1];
    if (code.trim() && type !== 'application/json' && type !== 'application/ld+json') throw new Error('inline_bootstrap');
  }
}
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const bindingMap = (bindings: any[], key: string) =>
  bindings
    .map(item => [item.binding, item[key]])
    .sort((a, b) => compareStrings(String(a[0]), String(b[0])) || compareStrings(String(a[1]), String(b[1])));
const PRODUCTION_STAMPED_VARS: Readonly<Record<string, string | null>> = {
  ADMIN_ORIGIN: 'https://admin.musubo.jp',
  ADMIN_ALLOW_CROSS_SITE: 'false',
  WORKER_URL: 'https://api.musubo.jp',
  BUILD_GIT_COMMIT: null,
  BUILD_VERSION: null,
  BUILD_RELEASED_AT: null,
};
const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const SEND_EMAIL_ADDRESS_LIST_KEYS = new Set(['allowed_sender_addresses', 'allowed_destination_addresses']);
function normalizeStringMultiset(items: unknown): string[] | null {
  if (!Array.isArray(items) || items.some(item => typeof item !== 'string' || item.trim().length === 0)) return null;
  return [...items].sort(compareStrings);
}
function normalizeRouteEntries(routes: unknown): unknown[] | null {
  if (!Array.isArray(routes)) return null;
  const entries: Array<{ key: string; value: unknown }> = [];
  for (const item of routes) {
    if (typeof item === 'string') {
      entries.push({ key: `s:${item}`, value: item });
    } else if (isPlainRecord(item)) {
      const normalized: Record<string, unknown> = {};
      for (const key of Object.keys(item).sort(compareStrings)) {
        if (item[key] !== undefined) normalized[key] = item[key];
      }
      entries.push({ key: `o:${JSON.stringify(normalized)}`, value: normalized });
    } else {
      return null;
    }
  }
  return entries.sort((a, b) => compareStrings(a.key, b.key)).map(entry => entry.value);
}
function normalizeSendEmailBindings(items: unknown): Array<Record<string, unknown>> | null {
  if (items === undefined) return [];
  if (!Array.isArray(items)) return null;
  const normalized: Array<Record<string, unknown>> = [];
  for (const item of items) {
    if (!isPlainRecord(item) || typeof item.name !== 'string' || item.name.length === 0) return null;
    const entry: Record<string, unknown> = {};
    for (const key of Object.keys(item).sort(compareStrings)) {
      const value = item[key];
      if (value === undefined) continue;
      if (SEND_EMAIL_ADDRESS_LIST_KEYS.has(key)) {
        const addresses = normalizeStringMultiset(value);
        if (addresses === null) return null;
        entry[key] = addresses;
      } else {
        entry[key] = value;
      }
    }
    normalized.push(entry);
  }
  return normalized.sort(
    (a, b) => compareStrings(String(a.name), String(b.name)) || compareStrings(JSON.stringify(a), JSON.stringify(b)),
  );
}
function normalizeCronTriggers(config: unknown): string[] | null {
  if (!isPlainRecord(config) || config.crons !== undefined) return null;
  if (config.triggers === undefined) return [];
  if (!isPlainRecord(config.triggers)) return null;
  const triggerKeys = Object.keys(config.triggers).filter(key => config.triggers && (config.triggers as Record<string, unknown>)[key] !== undefined);
  if (triggerKeys.some(key => key !== 'crons')) return null;
  const crons = (config.triggers as Record<string, unknown>).crons ?? [];
  return normalizeStringMultiset(crons);
}
function assertWorkerVars(source: Record<string, unknown>, built: Record<string, unknown>, allowStampedVars: boolean): void {
  const sourceVars = source.vars === undefined ? {} : isPlainRecord(source.vars) ? source.vars : null;
  const builtVars = built.vars === undefined ? (source.vars === undefined ? {} : null) : isPlainRecord(built.vars) ? built.vars : null;
  if (sourceVars === null || builtVars === null) throw new Error('vars_drift');
  if (!allowStampedVars) {
    if (!isDeepStrictEqual(builtVars, sourceVars)) throw new Error('vars_drift');
    return;
  }
  for (const [key, expected] of Object.entries(sourceVars)) {
    if (!Object.hasOwn(builtVars, key)) throw new Error('vars_drift');
    if (Object.hasOwn(PRODUCTION_STAMPED_VARS, key)) {
      const fixed = PRODUCTION_STAMPED_VARS[key];
      const actual = builtVars[key];
      if (typeof actual !== 'string' || actual.length === 0) throw new Error('vars_drift');
      if (fixed !== null && actual !== fixed && !isDeepStrictEqual(actual, expected)) throw new Error('vars_drift');
    } else if (!isDeepStrictEqual(builtVars[key], expected)) {
      throw new Error('vars_drift');
    }
  }
  for (const [key, actual] of Object.entries(builtVars)) {
    if (Object.hasOwn(sourceVars, key)) continue;
    if (!Object.hasOwn(PRODUCTION_STAMPED_VARS, key)) throw new Error('vars_drift');
    const fixed = PRODUCTION_STAMPED_VARS[key];
    if (typeof actual !== 'string' || actual.length === 0) throw new Error('vars_drift');
    if (fixed !== null && actual !== fixed) throw new Error('vars_drift');
  }
}
export function assertWorkerConfig(source: any, built: any, options?: { allowStampedVars?: boolean }): void {
  if (!isPlainRecord(source) || !isPlainRecord(built)) throw new Error('worker_config_invalid');
  for (const key of ['name', 'workers_dev', 'preview_urls', 'routes']) {
    // Wrangler's default preview_urls follows workers_dev when absent in TOML.
    const expected = key === 'preview_urls' ? source.preview_urls ?? source.workers_dev : source[key];
    const actual = key === 'preview_urls' ? built.preview_urls ?? built.workers_dev : built[key];
    if (key === 'routes') {
      const expectedRoutes = normalizeRouteEntries(expected);
      const actualRoutes = normalizeRouteEntries(actual);
      if (expectedRoutes === null || actualRoutes === null || !isDeepStrictEqual(actualRoutes, expectedRoutes)) {
        throw new Error('worker_route_drift');
      }
      continue;
    }
    if (expected === undefined || !isDeepStrictEqual(actual, expected)) throw new Error('worker_route_drift');
  }
  for (const key of ['nodejs_compat', 'global_fetch_strictly_public']) if (!Array.isArray(built.compatibility_flags) || !built.compatibility_flags.includes(key)) throw new Error('compatibility_flag');
  for (const [collection, key] of [['d1_databases', 'database_name'], ['d1_databases', 'database_id'], ['r2_buckets', 'bucket_name']]) {
    const sourceBindings = source[collection];
    const builtBindings = built[collection];
    if (!Array.isArray(sourceBindings) || !sourceBindings.length || !Array.isArray(builtBindings) || JSON.stringify(bindingMap(sourceBindings, key)) !== JSON.stringify(bindingMap(builtBindings, key))) throw new Error('binding_drift');
  }
  const expectedEmail = normalizeSendEmailBindings(source.send_email);
  const actualEmail = normalizeSendEmailBindings(built.send_email);
  if (expectedEmail === null || actualEmail === null || !isDeepStrictEqual(actualEmail, expectedEmail)) throw new Error('send_email_drift');
  const expectedCrons = normalizeCronTriggers(source);
  const actualCrons = normalizeCronTriggers(built);
  if (expectedCrons === null || actualCrons === null || !isDeepStrictEqual(actualCrons, expectedCrons)) throw new Error('cron_drift');
  assertWorkerVars(source, built, Boolean(options?.allowStampedVars));
}
export function workerArtifactPath(name: string): string {
  if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name)) throw new Error('worker_name');
  return `apps/worker/dist/${name.replaceAll('-', '_')}/wrangler.json`;
}
export function prepareWorker(sha: string): void {
  assertSha(sha);
  const source = unstable_readConfig({ config: 'apps/worker/wrangler.toml' });
  const path = workerArtifactPath(source.name);
  const built = JSON.parse(readFileSync(path, 'utf8'));
  assertWorkerConfig(source, built); // Reject drift before changing anything.
  if (source.d1_databases?.[0]?.database_name !== requireValue(process.env.D1_DATABASE_NAME) || source.d1_databases?.[0]?.database_id !== requireValue(process.env.D1_DATABASE_ID) || source.account_id !== requireValue(process.env.CLOUDFLARE_ACCOUNT_ID) || source.name !== requireValue(process.env.SECURITY_WORKER_NAME)) throw new Error('production_identity');
  built.vars = { ...built.vars, ADMIN_ORIGIN: 'https://admin.musubo.jp', ADMIN_ALLOW_CROSS_SITE: 'false', WORKER_URL: 'https://api.musubo.jp', BUILD_GIT_COMMIT: sha, BUILD_VERSION: JSON.parse(readFileSync('package.json', 'utf8')).version, BUILD_RELEASED_AT: new Date().toISOString() };
  writeFileSync(path, JSON.stringify(built));
  assertWorkerConfig(source, JSON.parse(readFileSync(path, 'utf8')), { allowStampedVars: true });
  requireValue(process.env.GITHUB_ENV);
  // Only an internally derived relative path, never configuration values.
  command('node', ['-e', 'require("fs").appendFileSync(process.env.GITHUB_ENV, "WORKER_DEPLOY_CONFIG="+process.argv[1]+"\\n")', path.replace('apps/worker/', '')]);
}
export async function verifyPages(sha: string): Promise<void> {
  assertSha(sha);
  const project = requireValue(process.env.PAGES_PROJECT_NAME);
  const source = unstable_readConfig({ config: 'apps/worker/wrangler.toml' });
  if (project !== source.vars.ADMIN_PAGES_PROJECT) throw new Error('pages_project');
  for (let attempt = 0; attempt < 15; attempt++) {
    const metadata = await cloudflare(`pages/projects/${encodeURIComponent(project)}`);
    const canonical = metadata.canonical_deployment;
    if (canonical?.environment === 'production' && canonical?.deployment_trigger?.metadata?.commit_hash === sha && canonical?.deployment_trigger?.metadata?.branch === 'main') return;
    if (attempt < 14) await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new Error('pages_canonical_sha');
}
