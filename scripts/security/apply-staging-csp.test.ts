import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error Native JavaScript module shared with staging deploy workflow.
import { allowCloudflareAnalyticsInHeaders, applyStagingCspFile, CLOUDFLARE_INSIGHTS_SCRIPT_ORIGIN } from './apply-staging-csp.mjs';
// @ts-expect-error Native JavaScript module shared with browser policy runner.
import { assertEnforcedPolicy, securityHeaders } from './csp-policy.mjs';

const SAMPLE_ADMIN_HEADERS = [
  '# Enforced on every static response. Web bootstrap scripts are externalized by postbuild.',
  '/*',
  '  X-Robots-Tag: noindex, nofollow',
  '  X-Content-Type-Options: nosniff',
  '  Referrer-Policy: no-referrer',
  '  X-Frame-Options: DENY',
  '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
  "  Content-Security-Policy: default-src 'self'; script-src 'self' https://static.line-scdn.net https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' https: data: blob:; media-src 'self' https: blob:; connect-src 'self' https:; worker-src 'self' blob:; frame-src 'self' blob: https://challenges.cloudflare.com https://access.line.me; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; script-src-attr 'none'; form-action 'self'",
].join('\n');

interface StagingWorkflowStep {
  name: string;
  ifExpr: string;
  runScript: string;
}

function parseStagingWorkflowSteps(): StagingWorkflowStep[] {
  const workflow = readFileSync(
    resolve(process.cwd(), '.github/workflows/deploy-cloudflare-staging.yml'),
    'utf8',
  );
  const blocks = workflow.split(/\n      - name: /).slice(1);
  return blocks.map((block) => {
    const lines = block.split('\n');
    const name = lines[0].trim();
    const ifLine = lines.find((line) => /^\s+if:\s+/.test(line));
    const ifExpr = ifLine ? ifLine.replace(/^\s+if:\s+/, '').trim() : '';
    const runIndex = lines.findIndex((line) => /^\s+run:\s*\|/.test(line));
    if (runIndex < 0) return { name, ifExpr, runScript: '' };
    const runLines: string[] = [];
    for (let i = runIndex + 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^      \S/.test(line) || /^        \S/.test(line)) break;
      runLines.push(line.replace(/^          /, ''));
    }
    return { name, ifExpr, runScript: runLines.join('\n') };
  });
}

function extractStagingAdminBuildScript(adminRoot: string): string {
  const step = parseStagingWorkflowSteps().find((item) => item.name === 'Build Admin Panel for staging');
  if (!step) throw new Error('Build Admin Panel for staging step not found');
  return step.runScript.replace(/\$\{\{\s*steps\.admin_source\.outputs\.root\s*\}\}/g, adminRoot);
}

function linkCspScriptsInto(rootDir: string) {
  mkdirSync(join(rootDir, 'scripts'), { recursive: true });
  symlinkSync(resolve(process.cwd(), 'scripts', 'security'), join(rootDir, 'scripts', 'security'));
}

describe('staging Cloudflare Web Analytics CSP helper', () => {
  it('adds only static.cloudflareinsights.com to script-src and is idempotent', () => {
    const stagingSource = allowCloudflareAnalyticsInHeaders(SAMPLE_ADMIN_HEADERS);
    const stagingHeaders = securityHeaders(stagingSource);
    expect(() => assertEnforcedPolicy(stagingHeaders, 'web')).not.toThrow();

    const csp: string = stagingHeaders['content-security-policy'];
    const scriptDirective = csp.split(';').map((part) => part.trim()).find((part) => part.startsWith('script-src '));
    expect(scriptDirective).toBe(
      `script-src 'self' https://static.line-scdn.net https://challenges.cloudflare.com ${CLOUDFLARE_INSIGHTS_SCRIPT_ORIGIN}`,
    );

    expect(allowCloudflareAnalyticsInHeaders(stagingSource)).toBe(stagingSource);
  });

  it('updates _headers when given the built output directory path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'staging-csp-'));
    try {
      const target = join(dir, '_headers');
      writeFileSync(target, SAMPLE_ADMIN_HEADERS, 'utf8');
      applyStagingCspFile(dir);
      const written = readFileSync(target, 'utf8');
      expect(written).toContain(CLOUDFLARE_INSIGHTS_SCRIPT_ORIGIN);
      expect(written).toContain('X-Frame-Options: DENY');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects malformed or unsafe input headers', () => {
    const unsafe = SAMPLE_ADMIN_HEADERS.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'");
    expect(() => allowCloudflareAnalyticsInHeaders(unsafe)).toThrow();
  });

  it('applies staging CSP when both _headers and the script exist in the built revision', () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'staging-csp-ok-'));
    try {
      const adminRoot = join(sandbox, 'admin-source');
      const binDir = join(sandbox, 'bin');
      mkdirSync(join(adminRoot, 'apps/web/out'), { recursive: true });
      mkdirSync(binDir, { recursive: true });
      linkCspScriptsInto(adminRoot);
      writeFileSync(
        join(binDir, 'pnpm'),
        `#!/bin/sh\nmkdir -p apps/web/out\ncat <<'EOF' > apps/web/out/_headers\n${SAMPLE_ADMIN_HEADERS}\nEOF\n`,
        { mode: 0o755 },
      );

      const script = extractStagingAdminBuildScript(adminRoot);
      const result = spawnSync('bash', ['-e', '-c', script], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          GITHUB_WORKSPACE: process.cwd(),
        },
      });
      expect(result.status, result.stderr).toBe(0);
      const builtHeaders = readFileSync(join(adminRoot, 'apps/web/out/_headers'), 'utf8');
      expect(builtHeaders).toContain(CLOUDFLARE_INSIGHTS_SCRIPT_ORIGIN);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('stops the deploy with an error when the CSP script is missing from the built revision', () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'staging-csp-missing-script-'));
    try {
      const adminRoot = join(sandbox, 'admin-source');
      const binDir = join(sandbox, 'bin');
      mkdirSync(join(adminRoot, 'apps/web/out'), { recursive: true });
      mkdirSync(binDir, { recursive: true });
      // Even if GITHUB_WORKSPACE has the script, a revision missing scripts/security/apply-staging-csp.mjs must fail.
      writeFileSync(
        join(binDir, 'pnpm'),
        `#!/bin/sh\nmkdir -p apps/web/out\ncat <<'EOF' > apps/web/out/_headers\n${SAMPLE_ADMIN_HEADERS}\nEOF\n`,
        { mode: 0o755 },
      );

      const script = extractStagingAdminBuildScript(adminRoot);
      const result = spawnSync('bash', ['-e', '-c', script], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          GITHUB_WORKSPACE: process.cwd(),
        },
      });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain('::error::検証用CSPスクリプトが見つからないため配備を停止しました');
      expect(result.stdout).not.toContain('::warning::');
      const builtHeaders = readFileSync(join(adminRoot, 'apps/web/out/_headers'), 'utf8');
      expect(builtHeaders).not.toContain(CLOUDFLARE_INSIGHTS_SCRIPT_ORIGIN);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('stops the deploy with an error when the built output is missing _headers', () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'staging-csp-no-headers-'));
    try {
      const adminRoot = join(sandbox, 'admin-source');
      const binDir = join(sandbox, 'bin');
      mkdirSync(join(adminRoot, 'apps/web/out'), { recursive: true });
      mkdirSync(binDir, { recursive: true });
      linkCspScriptsInto(adminRoot);
      // Fake pnpm builds without producing apps/web/out/_headers.
      writeFileSync(join(binDir, 'pnpm'), '#!/bin/sh\nmkdir -p apps/web/out\n', { mode: 0o755 });

      const script = extractStagingAdminBuildScript(adminRoot);
      const result = spawnSync('bash', ['-e', '-c', script], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          GITHUB_WORKSPACE: process.cwd(),
        },
      });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain('::error::ビルド出力に _headers が無いため配備を停止しました');
      expect(result.stdout).not.toContain('::warning::');
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('validates _headers and the CSP script before deploying either Worker or Admin', () => {
    const steps = parseStagingWorkflowSteps();
    const names = steps.map((step) => step.name);
    const depsIdx = names.indexOf('Build Admin Panel dependencies');
    const buildAdminIdx = names.indexOf('Build Admin Panel for staging');
    const workerDeployIdx = names.indexOf('Deploy Worker to staging');
    const adminDeployIdx = names.indexOf('Deploy Admin Panel to staging');

    expect(depsIdx).toBeGreaterThanOrEqual(0);
    expect(buildAdminIdx).toBeGreaterThan(depsIdx);
    expect(workerDeployIdx).toBeGreaterThan(buildAdminIdx);
    expect(adminDeployIdx).toBeGreaterThan(workerDeployIdx);

    const buildAdminStep = steps[buildAdminIdx];
    expect(buildAdminStep.ifExpr).toContain("env.DELIVERY_TARGET != 'worker'");
    expect(buildAdminStep.runScript).toContain('apply-staging-csp.mjs');
    expect(buildAdminStep.runScript).toContain('apps/web/out/_headers');
  });

  it.each([
    { label: 'missing CSP script', hasScript: false, hasHeaders: true },
    { label: 'missing _headers', hasScript: true, hasHeaders: false },
  ])('does not reach Worker deploy in target=all apply when $label', ({ hasScript, hasHeaders }) => {
    const sandbox = mkdtempSync(join(tmpdir(), 'staging-csp-order-'));
    try {
      const rootDir = join(sandbox, 'source');
      const binDir = join(sandbox, 'bin');
      const workerMarker = join(sandbox, 'worker-deployed.txt');
      const adminMarker = join(sandbox, 'admin-deployed.txt');
      mkdirSync(join(rootDir, 'apps/web/out'), { recursive: true });
      mkdirSync(binDir, { recursive: true });
      if (hasScript) linkCspScriptsInto(rootDir);

      const pnpmBody = hasHeaders
        ? `#!/bin/sh\nmkdir -p apps/web/out\ncat <<'EOF' > apps/web/out/_headers\n${SAMPLE_ADMIN_HEADERS}\nEOF\n`
        : '#!/bin/sh\nmkdir -p apps/web/out\n';
      writeFileSync(join(binDir, 'pnpm'), pnpmBody, { mode: 0o755 });
      writeFileSync(
        join(binDir, 'npx'),
        [
          '#!/bin/sh',
          'if [ "$1" = "wrangler" ] && [ "$2" = "deploy" ]; then',
          `  echo "deployed" > "${workerMarker}"`,
          '  echo "Current Version ID: 11111111-1111-1111-1111-111111111111"',
          '  exit 0',
          'fi',
          'if [ "$1" = "wrangler" ] && [ "$2" = "pages" ] && [ "$3" = "deploy" ]; then',
          `  echo "deployed" > "${adminMarker}"`,
          '  exit 0',
          'fi',
          'exit 0',
          '',
        ].join('\n'),
        { mode: 0o755 },
      );

      const sha = 'a'.repeat(40);
      const replacements: Record<string, string> = {
        'steps.admin_source.outputs.root': rootDir,
        'steps.worker_source.outputs.root': rootDir,
        'steps.build_metadata.outputs.worker_sha': sha,
        'steps.build_metadata.outputs.worker_version': '0.24.0',
        'steps.build_metadata.outputs.released_at': '2026-12-01T00:00:00Z',
      };

      const targetNames = new Set([
        'Build Admin Panel for staging',
        'Deploy Worker to staging',
        'Deploy Admin Panel to staging',
      ]);
      const orderedSteps = parseStagingWorkflowSteps().filter((step) => targetNames.has(step.name));
      expect(orderedSteps).toHaveLength(3);

      let failedStep: string | null = null;
      for (const step of orderedSteps) {
        const script = step.runScript.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_all, key: string) => {
          if (!replacements[key]) throw new Error(`Unexpected expression: ${key}`);
          return replacements[key];
        });
        const result = spawnSync('bash', ['-e', '-c', script], {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH}`,
            GITHUB_WORKSPACE: process.cwd(),
            GITHUB_SHA: sha,
            GITHUB_OUTPUT: join(sandbox, 'github-output.txt'),
            GITHUB_STEP_SUMMARY: join(sandbox, 'github-summary.txt'),
            RUNNER_TEMP: sandbox,
            WORKER_CONFIG_REPLAY: 'false',
            PAGES_CONFIG_REPLAY: 'false',
            STAGING_PAGES_PROJECT: 'nen-line-stg-admin-git',
          },
        });
        if (result.status !== 0) {
          failedStep = step.name;
          break;
        }
      }

      expect(failedStep).toBe('Build Admin Panel for staging');
      expect(existsSync(workerMarker)).toBe(false);
      expect(existsSync(adminMarker)).toBe(false);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
