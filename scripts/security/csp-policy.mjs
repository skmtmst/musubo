import assert from 'node:assert/strict';

export const PREVIEW_HEADERS_PATH = '/customer-booking-preview/*';
export const PREVIEW_HEADERS_URL = '/customer-booking-preview/';

/** 設定を順序付きの規則へ解析する。許可していない例外パスは受け付けない。 */
export function parseSecurityHeaders(document) {
  const blocks = new Map();
  let operations;
  for (const line of document.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (line.length > 2000) throw new Error('header_line_limit');
    if (!/^\s/.test(line)) {
      const expected = blocks.size === 0 ? '/*' : PREVIEW_HEADERS_PATH;
      if (line !== expected || blocks.has(line) || blocks.size > 1) throw new Error('unexpected_header_block');
      operations = []; blocks.set(line, operations); continue;
    }
    if (!operations) throw new Error('header_without_block');
    const detach = /^\s+! ([\w-]+)\s*$/.exec(line);
    if (detach) { operations.push({ name: detach[1].toLowerCase(), remove: true }); continue; }
    const entry = /^\s+([\w-]+):\s*(.+)$/.exec(line);
    if (!entry) throw new Error('invalid_header_rule');
    operations.push({ name: entry[1].toLowerCase(), value: entry[2] });
  }
  if (!blocks.has('/*')) throw new Error('global_headers_missing');
  return blocks;
}

/** Cloudflare Pagesと同じ順番でdetachと付与を行い、実効ヘッダーを返す。 */
export function securityHeaders(document, pathname = '/') {
  const headers = {};
  for (const [path, operations] of parseSecurityHeaders(document)) {
    if (path !== '/*' && !pathname.startsWith(PREVIEW_HEADERS_URL)) continue;
    for (const operation of operations) {
      if (operation.remove) { delete headers[operation.name]; continue; }
      if (headers[operation.name]) throw new Error('duplicate_policy_header');
      headers[operation.name] = operation.value;
    }
  }
  if (!headers['content-security-policy']) throw new Error('content_security_policy_missing');
  return headers;
}

function policyDirectives(policy) {
  const directives = new Map();
  for (const part of policy.split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (!name) continue;
    if (directives.has(name)) throw new Error('duplicate_csp_directive');
    directives.set(name, values);
  }
  return directives;
}

export function assertPreviewPolicy(headers) {
  const directives = policyDirectives(headers['content-security-policy']);
  const expected = {
    'default-src': ["'none'"], 'connect-src': ["'none'"], 'object-src': ["'none'"],
    'form-action': ["'none'"], 'base-uri': ["'none'"], 'frame-src': ["'none'"], 'script-src-attr': ["'none'"],
    'frame-ancestors': ["'self'"], 'script-src': ["'self'"],
    'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
    'font-src': ['https://fonts.gstatic.com'], 'img-src': ["'self'", 'data:'],
  };
  assert.deepEqual([...directives.keys()].sort(), Object.keys(expected).sort());
  for (const [name, values] of Object.entries(expected)) assert.deepEqual(directives.get(name), values);
  assert.equal(headers['x-frame-options'], 'SAMEORIGIN');
  assert.equal(headers['access-control-allow-origin'], '*');
  assert.equal(headers['access-control-allow-credentials'], undefined);
}

export function assertEnforcedPolicy(headers, target) {
  const report = headers['content-security-policy'];
  assert.ok(report, 'enforced CSP required in production build');
  const directives = policyDirectives(report);
  const scripts = directives.get('script-src') ?? [];
  for (const dangerous of ["'unsafe-inline'", "'unsafe-eval'", '*', 'https:']) assert.ok(!scripts.includes(dangerous));
  assert.ok(scripts.includes('https://static.line-scdn.net'));
  if (target === 'web') assert.ok(scripts.includes('https://challenges.cloudflare.com'));
  assert.deepEqual(directives.get('script-src-attr'), ["'none'"]);
  assert.ok(directives.get('form-action')?.includes("'self'"));
  assert.ok(directives.get('style-src')?.includes('https://fonts.googleapis.com'));
  assert.ok(directives.get('font-src')?.includes('https://fonts.gstatic.com'));
  assert.ok(directives.get('connect-src')?.includes('https:'));
  assert.ok(!headers['content-security-policy-report-only'], 'policy must be enforced');
  assert.deepEqual(directives.get('worker-src'), ["'self'", 'blob:']);
  assert.ok(directives.get('frame-src')?.includes('blob:'));
  assert.ok(!report.includes('*'), 'name specific hosts');
}
