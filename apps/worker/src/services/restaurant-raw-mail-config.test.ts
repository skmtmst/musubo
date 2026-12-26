import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { restaurantTestEnabled } from '../lib/environment-features.js';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { unstable_readConfig } from 'wrangler';

type Bucket = { binding: string; bucket_name?: string };

const workerRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');

describe('予約メール原文の環境分離', () => {
  const configs = () => ({
    production: unstable_readConfig({ config: join(workerRoot, 'wrangler.toml') }),
    staging: unstable_readConfig({ config: join(workerRoot, 'wrangler.staging.toml') }),
  });
  const bucket = (config: ReturnType<typeof unstable_readConfig>, binding: string) =>
    config.r2_buckets.filter((item: Bucket) => item.binding === binding).map((item: Bucket) => item.bucket_name);

  it('予約メール原文は、本番と検証で別々の専用R2に置き、画像のR2とも分ける', () => {
    const { production, staging } = configs();

    expect(bucket(production, 'RAW_MAIL')).toEqual(['musubo-raw-mail']);
    expect(bucket(staging, 'RAW_MAIL')).toEqual(['musubo-raw-mail-stg']);
    expect(bucket(production, 'IMAGES')).toEqual(['nen-line-images']);
    expect(bucket(staging, 'IMAGES')).toEqual(['nen-line-stg-images']);

    const productionBuckets = production.r2_buckets.map((item: Bucket) => item.bucket_name);
    const stagingBuckets = staging.r2_buckets.map((item: Bucket) => item.bucket_name);
    expect(new Set([...productionBuckets, ...stagingBuckets]).size)
      .toBe(productionBuckets.length + stagingBuckets.length);
  });

  it('予約メールの取り込みドメインは、本番と検証で別々に設定し、原文は90日残す', () => {
    const { production, staging } = configs();

    expect(production.vars.RESTAURANT_INTAKE_DOMAIN).toBe('r.musubo.jp');
    expect(staging.vars.RESTAURANT_INTAKE_DOMAIN).toBe('rs.musubo.jp');
    expect(production.vars.RAW_MAIL_RETENTION_DAYS).toBe('90');
    expect(staging.vars.RAW_MAIL_RETENTION_DAYS).toBe('90');
  });

  it('本番も検証も、APIと画面の飲食店の旗がそろって有効になる', () => {
    const repoRoot = join(workerRoot, '../..');
    const production = readFileSync(join(workerRoot, 'wrangler.toml'), 'utf8');
    const staging = readFileSync(join(workerRoot, 'wrangler.staging.toml'), 'utf8');
    const stagingWorkflow = readFileSync(join(repoRoot, '.github/workflows/deploy-cloudflare-staging.yml'), 'utf8');
    const configured = (source: string) => ({
      DEPLOY_ENV: source.match(/^DEPLOY_ENV = "([^"]+)"$/m)?.[1],
      RESTAURANT_TEST_ENABLED: source.match(/^RESTAURANT_TEST_ENABLED = "([^"]+)"$/m)?.[1],
    });
    expect(restaurantTestEnabled(configured(production))).toBe(true);
    expect(restaurantTestEnabled(configured(staging))).toBe(true);
    const productionWorkflow = readFileSync(join(repoRoot, '.github/workflows/deploy-cloudflare-admin.yml'), 'utf8');
    expect(productionWorkflow).toMatch(/^\s*NEXT_PUBLIC_RESTAURANT_TEST_ENABLED: 'true'$/m);
    expect(stagingWorkflow).toMatch(/^\s*NEXT_PUBLIC_RESTAURANT_TEST_ENABLED: 'true'$/m);
  });

  it('Googleへの書き込みは環境ごとのスイッチで切り替える', () => {
    const production = readFileSync(join(workerRoot, 'wrangler.toml'), 'utf8');
    const staging = readFileSync(join(workerRoot, 'wrangler.staging.toml'), 'utf8');

    expect(production).toMatch(/^GOOGLE_BUSINESS_WRITE_ENABLED = "(true|false)"$/m);
    expect(staging).toMatch(/^GOOGLE_BUSINESS_WRITE_ENABLED = "(true|false)"$/m);
    // 認可に使う値は設定ファイルに置かず、環境ごとのシークレットとして登録する。
    expect(production).not.toMatch(/^GOOGLE_BUSINESS_OAUTH_CLIENT_SECRET\s*=/m);
    expect(staging).not.toMatch(/^GOOGLE_BUSINESS_OAUTH_CLIENT_SECRET\s*=/m);
  });

  it('メール原文を一括で文字列・バッファへ展開する処理を置かない', () => {
    const intakeSource = readFileSync(join(workerRoot, 'src/services/restaurant-email-intake.ts'), 'utf8');

    expect(intakeSource).not.toContain('new Response(message.raw).arrayBuffer()');
    expect(intakeSource).not.toContain('new Response(message.raw).text()');
  });
});
