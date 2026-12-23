import { SAMPLE_ADMIN_HEADERS, SAMPLE_PREVIEW_HEADERS } from './header-fixtures.js';
// @ts-expect-error Native staging helper.
import {allowCloudflareAnalyticsInHeaders} from './apply-staging-csp.mjs';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertEnforcedPolicy, assertPreviewPolicy, securityHeaders } from './csp-policy.mjs';

describe('production static policies', () => {
  for (const target of ['web', 'liff']) it(`${target}: enforces the script boundary without unsafe script sources`, () => {
    const source = readFileSync(`apps/${target}/public/_headers`, 'utf8');
    const headers = securityHeaders(source);
    expect(() => assertEnforcedPolicy(headers, target)).not.toThrow();
    const report = headers['content-security-policy'];
    for (const bad of [undefined, report.replace('https://static.line-scdn.net', ''), report.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"), report.replace("script-src-attr 'none';", '')]) {
      expect(() => assertEnforcedPolicy({ ...headers, 'content-security-policy': bad }, target)).toThrow();
    }
    expect(() => securityHeaders(source.replace('/*', '/preview/*'))).toThrow();
    expect(() => assertEnforcedPolicy({ ...headers, 'content-security-policy': undefined, 'content-security-policy-report-only': report }, target)).toThrow();
  });
});

it('予約見本だけ同じ管理画面へ埋め込め、通信は禁止したままにする',()=>{
  const source = `${SAMPLE_ADMIN_HEADERS}\n${SAMPLE_PREVIEW_HEADERS}`;
  for(const path of ['/settings/customer-look','/booking','/customer-booking-preview-other/']){
    const headers=securityHeaders(source,path);
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['access-control-allow-origin']).toBeUndefined();
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  }
  for(const path of ['/customer-booking-preview/','/customer-booking-preview/subpage/','/customer-booking-preview/assets/']){
    expect(()=>assertPreviewPolicy(securityHeaders(source,path))).not.toThrow();
    const staged=allowCloudflareAnalyticsInHeaders(source);
    expect(()=>assertPreviewPolicy(securityHeaders(staged,path))).not.toThrow();
    expect(securityHeaders(staged,path)['content-security-policy']).not.toContain('cloudflareinsights');
  }
  expect(()=>securityHeaders(source.replace('  ! Content-Security-Policy\n',''),'/customer-booking-preview/')).toThrow();
});
