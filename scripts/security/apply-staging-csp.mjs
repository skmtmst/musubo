// Staging-only CSP adjustment for Cloudflare Web Analytics.
// Production (`apps/web/public/_headers`) is kept untouched; this script only
// appends Cloudflare's cookieless beacon script origin to the built staging
// `_headers` file right before uploading `apps/web/out` to Cloudflare Pages.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertEnforcedPolicy, assertPreviewPolicy, securityHeaders, parseSecurityHeaders, PREVIEW_HEADERS_PATH, PREVIEW_HEADERS_URL } from './csp-policy.mjs';

export const CLOUDFLARE_INSIGHTS_SCRIPT_ORIGIN = 'https://static.cloudflareinsights.com';

export function allowCloudflareAnalyticsInHeaders(source) {
  const headers = securityHeaders(source);
  assertEnforcedPolicy(headers, 'web');

  if (parseSecurityHeaders(source).has(PREVIEW_HEADERS_PATH)) assertPreviewPolicy(securityHeaders(source,PREVIEW_HEADERS_URL));
  let updated = false;
  let currentBlock = '';
  const output = source.split('\n').map((line) => {
    if (line && !/^\s|#/.test(line)) currentBlock = line;
    const match = /^(\s+Content-Security-Policy:\s*)(.+)$/i.exec(line);
    if (!match || currentBlock !== '/*') return line;
    updated = true;
    const directives = match[2].split(';').map((part) => {
      const trimmed = part.trim();
      if (!trimmed) return '';
      const tokens = trimmed.split(/\s+/);
      if (tokens[0] !== 'script-src') return trimmed;
      if (tokens.includes(CLOUDFLARE_INSIGHTS_SCRIPT_ORIGIN)) return trimmed;
      return [...tokens, CLOUDFLARE_INSIGHTS_SCRIPT_ORIGIN].join(' ');
    }).filter(Boolean);
    return `${match[1]}${directives.join('; ')}`;
  }).join('\n');

  assert.ok(updated, 'Content-Security-Policy header line not found');
  const nextHeaders = securityHeaders(output);
  assertEnforcedPolicy(nextHeaders, 'web');
  if (parseSecurityHeaders(output).has(PREVIEW_HEADERS_PATH)) assertPreviewPolicy(securityHeaders(output,PREVIEW_HEADERS_URL));
  return output;
}

/** Accept either the built output directory (`apps/web/out`) or the `_headers` file path directly. */
export function resolveStagingHeadersPath(targetPath) {
  const fullPath = resolve(targetPath);
  if (existsSync(fullPath) && statSync(fullPath).isDirectory()) {
    return join(fullPath, '_headers');
  }
  return fullPath;
}

export function applyStagingCspFile(targetPath) {
  const headersPath = resolveStagingHeadersPath(targetPath);
  const source = readFileSync(headersPath, 'utf8');
  const next = allowCloudflareAnalyticsInHeaders(source);
  writeFileSync(headersPath, next, 'utf8');
  return next;
}

if (
  process.argv[1] &&
  existsSync(resolve(process.argv[1])) &&
  pathToFileURL(realpathSync(resolve(process.argv[1]))).href === import.meta.url
) {
  const target = process.argv[2] ?? 'apps/web/out';
  const headersPath = resolveStagingHeadersPath(target);
  applyStagingCspFile(headersPath);
  console.log(`Updated staging CSP in ${headersPath}`);
}
