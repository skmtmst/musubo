import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error Native JavaScript module shared with staging deploy workflow.
import { allowCloudflareAnalyticsInHeaders, applyStagingCspFile, CLOUDFLARE_INSIGHTS_SCRIPT_ORIGIN } from './apply-staging-csp.mjs';
import { assertEnforcedPolicy, securityHeaders } from './csp-policy.mjs';

import { SAMPLE_ADMIN_HEADERS } from './header-fixtures.js';

interface StagingWorkflowStep {
  name: string;
  ifExpr: string;
  runScript: string;
}

const STAGING_WORKFLOW_SOURCE = readFileSync(
  resolve(process.cwd(), '.github/workflows/deploy-cloudflare-staging.yml'),
  'utf8',
);
const APPLY_STAGING_CSP_SOURCE = readFileSync(
  resolve(process.cwd(), 'scripts/security/apply-staging-csp.mjs'),
  'utf8',
);
const CSP_POLICY_SOURCE = readFileSync(
  resolve(process.cwd(), 'scripts/security/csp-policy.mjs'),
  'utf8',
);
let cachedWorkflowSteps: StagingWorkflowStep[] | null = null;

function parseStagingWorkflowSteps(): StagingWorkflowStep[] {
  if (cachedWorkflowSteps) return cachedWorkflowSteps;
  const blocks = STAGING_WORKFLOW_SOURCE.split(/\n      - name: /).slice(1);
  cachedWorkflowSteps = blocks.map((block) => {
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
  return cachedWorkflowSteps;
}

function extractStagingAdminBuildScript(adminRoot: string): string {
  const step = parseStagingWorkflowSteps().find((item) => item.name === 'Build Admin Panel for staging');
  if (!step) throw new Error('Build Admin Panel for staging step not found');
  return step.runScript.replace(/\$\{\{\s*steps\.admin_source\.outputs\.root\s*\}\}/g, adminRoot);
}

function stageCspScriptsInto(rootDir: string) {
  const securityDir = join(rootDir, 'scripts', 'security');
  mkdirSync(securityDir, { recursive: true });
  writeFileSync(join(securityDir, 'apply-staging-csp.mjs'), APPLY_STAGING_CSP_SOURCE, 'utf8');
  writeFileSync(join(securityDir, 'csp-policy.mjs'), CSP_POLICY_SOURCE, 'utf8');
}

let sharedBinDir = '';
const NODE_BIN_DIR = dirname(process.execPath);

beforeAll(() => {
  sharedBinDir = mkdtempSync(join(tmpdir(), 'staging-csp-bin-'));
  writeFileSync(
    join(sharedBinDir, 'pnpm'),
    [
      '#!/bin/sh',
      'mkdir -p apps/web/out',
      'if [ "${FAKE_PNPM_HEADERS_FILE:-}" != "" ]; then',
      '  cp "$FAKE_PNPM_HEADERS_FILE" apps/web/out/_headers',
      'fi',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  writeFileSync(
    join(sharedBinDir, 'npx'),
    [
      '#!/bin/sh',
      'if [ "$1" = "wrangler" ] && [ "$2" = "deploy" ]; then',
      '  echo "deployed" > "$FAKE_WORKER_DEPLOY_MARKER"',
      '  echo "Current Version ID: 11111111-1111-1111-1111-111111111111"',
      '  exit 0',
      'fi',
      'if [ "$1" = "wrangler" ] && [ "$2" = "pages" ] && [ "$3" = "deploy" ]; then',
      '  echo "deployed" > "$FAKE_ADMIN_DEPLOY_MARKER"',
      '  exit 0',
      'fi',
      'exit 0',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  writeFileSync(join(sharedBinDir, 'sample-headers.txt'), SAMPLE_ADMIN_HEADERS, 'utf8');
  // 初回実行時の OS 検査を beforeAll で済ませ、遅い作業ツリー上の node_modules/.bin 探索も避ける。
  spawnSync(join(sharedBinDir, 'pnpm'), [], { cwd: sharedBinDir });
  spawnSync(join(sharedBinDir, 'npx'), ['--version'], { cwd: sharedBinDir });
});

afterAll(() => {
  if (sharedBinDir) rmSync(sharedBinDir, { recursive: true, force: true });
});

function isolatedShellPath(): string {
  return `${sharedBinDir}:${NODE_BIN_DIR}:/usr/bin:/bin:/usr/sbin:/sbin`;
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
      const workspaceRoot = join(sandbox, 'workspace');
      mkdirSync(join(adminRoot, 'apps/web/out'), { recursive: true });
      stageCspScriptsInto(adminRoot);
      stageCspScriptsInto(workspaceRoot);
      expect(realpathSync(join(adminRoot, 'scripts/security/apply-staging-csp.mjs')).startsWith(realpathSync(sandbox))).toBe(true);

      const script = extractStagingAdminBuildScript(adminRoot);
      const result = spawnSync('bash', ['-e', '-c', script], {
        cwd: sandbox,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: isolatedShellPath(),
          FAKE_PNPM_HEADERS_FILE: join(sharedBinDir, 'sample-headers.txt'),
          GITHUB_WORKSPACE: workspaceRoot,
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
      const workspaceRoot = join(sandbox, 'workspace');
      mkdirSync(join(adminRoot, 'apps/web/out'), { recursive: true });
      stageCspScriptsInto(workspaceRoot);
      // Even if GITHUB_WORKSPACE has the script, a revision missing scripts/security/apply-staging-csp.mjs must fail.

      const script = extractStagingAdminBuildScript(adminRoot);
      const result = spawnSync('bash', ['-e', '-c', script], {
        cwd: sandbox,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: isolatedShellPath(),
          FAKE_PNPM_HEADERS_FILE: join(sharedBinDir, 'sample-headers.txt'),
          GITHUB_WORKSPACE: workspaceRoot,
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
      const workspaceRoot = join(sandbox, 'workspace');
      mkdirSync(join(adminRoot, 'apps/web/out'), { recursive: true });
      stageCspScriptsInto(adminRoot);
      stageCspScriptsInto(workspaceRoot);
      // Fake pnpm builds without producing apps/web/out/_headers.

      const script = extractStagingAdminBuildScript(adminRoot);
      const result = spawnSync('bash', ['-e', '-c', script], {
        cwd: sandbox,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: isolatedShellPath(),
          FAKE_PNPM_HEADERS_FILE: '',
          GITHUB_WORKSPACE: workspaceRoot,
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
      const workerMarker = join(sandbox, 'worker-deployed.txt');
      const adminMarker = join(sandbox, 'admin-deployed.txt');
      const workspaceRoot = join(sandbox, 'workspace');
      mkdirSync(join(rootDir, 'apps/web/out'), { recursive: true });
      stageCspScriptsInto(workspaceRoot);
      if (hasScript) stageCspScriptsInto(rootDir);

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
          cwd: sandbox,
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: isolatedShellPath(),
            FAKE_PNPM_HEADERS_FILE: hasHeaders ? join(sharedBinDir, 'sample-headers.txt') : '',
            FAKE_WORKER_DEPLOY_MARKER: workerMarker,
            FAKE_ADMIN_DEPLOY_MARKER: adminMarker,
            GITHUB_WORKSPACE: workspaceRoot,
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
