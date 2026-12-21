import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { richMenuUriError } from './rich-menu.js';

it.each([
  'https://stg-admin.musubo.jp/', 'https://admin.musubo.jp/booking',
  'http://admin.musubo.jp/coupons', 'https://ADMIN.musubo.jp.:443/visit-stamps',
  'https://nen-line-stg-admin.pages.dev/', 'https://preview.nen-line-stg-admin.pages.dev/',
  'https://nen-line-admin-98712679.pages.dev/', 'https://preview.nen-line-admin-98712679.pages.dev/',
  'https://nen-line-stg-admin-git.pages.dev/', 'https://codex-development.nen-line-stg-admin-git.pages.dev/',
  '/booking', '/coupons', '/visit-stamps', '//admin.musubo.jp/',
])('お客さまのリッチメニューに管理画面URLを許可しない: %s', uri => {
  expect(richMenuUriError(uri)).not.toBeNull();
});
it.each([
  'https://liff.line.me/shop/?page=coupons', 'https://liff.line.me/shop/?page=visit-stamps',
  'https://liff.line.me/shop/?page=restaurant&token=test-only',
  'https://shop.example.test/booking', 'https://www.google.com/maps/search/?api=1&query=shop',
  'https://other-nen-line-stg-admin-git.pages.dev/', 'https://my-shop.pages.dev/',
  'https://admin.musubo.jp.example.test/', 'https://example.test/admin.musubo.jp',
  'https://api.musubo.jp/t/test', 'https://stg-api.musubo.jp/o', 'https://nen-line-stg.skmtmst.workers.dev/',
  'tel:0300005678', 'mailto:info@example.test',
])('お客さまが使えるURLや電話・メールは許可する: %s', uri => {
  expect(richMenuUriError(uri)).toBeNull();
});

// 期待するホストを別の手書きリストにせず、実際の配備先から抽出する。
const root = fileURLToPath(new URL('../../../', import.meta.url));
function deployScripts(directory: string): string[] {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap(entry => {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return deployScripts(path);
    return /\.(?:sh|mjs|ts)$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name) ? [path] : [];
  });
}
const sources = [
  ...readdirSync(join(root, 'apps/worker')).filter(name => /^wrangler.*\.toml$/.test(name)).map(name => `apps/worker/${name}`),
  ...readdirSync(join(root, '.github/workflows')).filter(name => /\.ya?ml$/.test(name)).map(name => `.github/workflows/${name}`),
  ...deployScripts('scripts/deploy'),
  'docs/DEPLOY-GATE.md',
];
const productionConfig = readFileSync(join(root, 'apps/worker/wrangler.toml'), 'utf8');
const productionProject = productionConfig.match(/^ADMIN_PAGES_PROJECT\s*=\s*"([a-z0-9-]+)"/m)?.[1];
function deploymentUrls(file: string, config = readFileSync(join(root, file), 'utf8')): string[] {
  const urls = new Set<string>();
  const project = (value: string) => urls.add(`https://${value}.pages.dev/`);
  for (const match of config.matchAll(/\b(?:ADMIN_PAGES_PROJECT|STAGING_PAGES_PROJECT|PAGES_PROJECT_NAME)\s*[:=]\s*["']?([a-z0-9-]+)(?=["'\s])/g)) project(match[1]);
  for (const match of config.matchAll(/\b(?:ADMIN_PUBLIC_URL|ADMIN_ORIGIN|admin_url)\s*[:=]\s*["']?(https?:[^\s"']+)/g)) {
    for (const uri of match[1].split(',')) urls.add(uri);
  }
  // 管理画面の出力を配るCLIへ直接プロジェクト名を書いた場合も見張る。
  for (const line of config.replace(/\\\r?\n/g, ' ').split('\n')) {
    if (!/\bpages\s+deploy\b/.test(line)) continue;
    const match = line.match(/--project-name(?:=|\s+)["']?([a-z0-9-]+)(?=["'\s]|$)/);
    if (match && (/apps\/web\/out/.test(line) || match[1].includes('admin'))) project(match[1]);
  }
  // 公開確認やCORS設定に直接書かれた管理画面URLも拾う。
  for (const match of config.matchAll(/https?:\/\/[^\s"'`<>),;]+/g)) {
    try { if (new URL(match[0]).hostname.includes('admin')) urls.add(match[0]); } catch { /* 変数参照は下で解決する。 */ }
  }
  // 本番workflowの変数はproduction/preflightでwranglerのADMIN_PAGES_PROJECTとの一致が必須。
  if (/PAGES_PROJECT_NAME:\s*\$\{\{\s*vars\.PAGES_PROJECT_NAME\s*\}\}/.test(config)) {
    if (!productionProject) throw new Error('本番Pagesプロジェクトの設定がありません');
    project(productionProject);
  }
  if (file === 'docs/DEPLOY-GATE.md') {
    const row = config.match(/^\| 管理画面 Pages \|(.+)$/m)?.[1];
    if (!row) throw new Error('DEPLOY-GATEの管理画面Pages行がありません');
    for (const match of row.matchAll(/`([a-z0-9-]+)`/g)) project(match[1]);
  }
  return [...urls];
}
it.each(['--project-name new-console', '--project-name="new-console"'])('CLIの直書きも抽出する: %s', argument => {
  expect(deploymentUrls('workflow.yml', `npx wrangler pages deploy apps/web/out ${argument}`))
    .toContain('https://new-console.pages.dev/');
});
it('公開ドキュメントの配備先を管理画面に混ぜない', () => {
  expect(deploymentUrls('workflow.yml', 'npx wrangler pages deploy apps/docs/out --project-name help-site')).toEqual([]);
});
const deployments = sources.map(file => ({ file, urls: deploymentUrls(file) }));
it('wrangler・配備workflow・DEPLOY-GATEを抽出できている', () => {
  for (const file of ['apps/worker/wrangler.toml', 'apps/worker/wrangler.staging.toml',
    '.github/workflows/deploy-cloudflare-staging.yml', '.github/workflows/deploy-cloudflare-admin.yml',
    '.github/workflows/migrate-d1-production.yml', 'docs/DEPLOY-GATE.md']) {
    expect(deployments.find(source => source.file === file)?.urls.length, file).toBeGreaterThan(0);
  }
});
it.each(deployments.filter(source => source.urls.length))('$file の管理画面URLとPagesプレビューをすべて拒否する', ({ file, urls }) => {
  for (const uri of urls) {
    expect(richMenuUriError(uri), `${file}: ${uri}`).not.toBeNull();
    const url = new URL(uri);
    if (url.hostname.endsWith('.pages.dev')) {
      url.hostname = `preview.${url.hostname}`;
      expect(richMenuUriError(url.toString()), `${file}: ${url}`).not.toBeNull();
    }
  }
});
