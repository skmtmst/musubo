import { describe, expect, it } from 'vitest';
import { assertStagingCronSource } from './staging-cron-policy.mjs';

const canonical = '[triggers]\ncrons = ["2-57/5 * * * *", "*/2 * * * *", "3-58/5 * * * *"]\n\n[vars]\nHQ_MEDIA_PURGE_ENABLED = "false"';

describe('staging cron allowlist', () => {
  it('accepts token renewal, banner generation and the isolated HQ media cleanup lane', () => {
    expect(() => assertStagingCronSource(canonical)).not.toThrow();
  });
  it.each([
    canonical.replace('3-58/5 * * * *', '* * * * *'),
    canonical.replace('3-58/5 * * * *', '2-57/5 * * * *'),
    canonical.replace(']\n\n[vars]', ', "0 * * * *"]\n\n[vars]'),
    canonical + '\n[triggers]\ncrons = ["* * * * *"]',
    canonical.replace('\n\n[vars]', '\nextra = true\n\n[vars]'),
  ])('rejects unapproved or duplicate trigger declarations', source => {
    expect(() => assertStagingCronSource(source)).toThrow('may only schedule LINE token renewal');
  });
});
