import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// scripts/codex/doctor.sh の直接契約テスト。
// curl と gh をスタブに差し替え、通信と秘密の有無だけを切り替えて判定を見る。
// 秘密の値はテストでも扱わない。漏えい検査用のカナリアは出力に現れてはならない。

const DOCTOR_SOURCE = readFileSync(resolve(process.cwd(), 'scripts/codex/doctor.sh'), 'utf8');

const LOCAL_CREDENTIAL_VARS = [
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_WORKERS_API_TOKEN',
  'CLOUDFLARE_PAGES_API_TOKEN',
  'CF_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'CF_ACCOUNT_ID',
] as const;

const ALL_STAGING_NAMES = [
  'CLOUDFLARE_WORKERS_API_TOKEN',
  'CLOUDFLARE_PAGES_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
].join(' ');

const CURL_STUB = `#!/bin/sh
url="$1"
while [ $# -gt 0 ]; do url="$1"; shift; done
case "$url" in
  *api.cloudflare.com*) code="\${STUB_CF_CODE:-404}" ;;
  *api.github.com*) code="\${STUB_GITHUB_CODE:-200}" ;;
  *registry.npmjs.org*) code="\${STUB_NPM_CODE:-200}" ;;
  *) code="200" ;;
esac
printf '%s' "$code"
[ "$code" = "000" ] && exit 1
exit 0
`;

const GH_STUB = `#!/bin/sh
printf '%s\\n' "$1" >> "$STUB_GH_CALL_FILE"
if [ "$1" = "auth" ]; then
  [ "\${STUB_GH_AUTH:-ok}" = "ok" ] && exit 0 || exit 1
fi
if [ "$1" = "secret" ]; then
  [ "$*" = "secret list -R skmtmst/musubo -e staging --json name --jq .[].name" ] || exit 1
  [ "\${STUB_GH_LIST_OK:-ok}" = "ok" ] || exit 1
  # 本物の gh --jq と同じく秘密名だけを 1 行ずつ出す。値は出さない。
  for name in $STUB_GH_SECRETS; do printf '%s\\n' "$name"; done
  exit 0
fi
exit 1
`;

function createStubDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'doctor-stub-'));
  const curlPath = join(dir, 'curl');
  const ghPath = join(dir, 'gh');
  const nodePath = join(dir, 'node');
  const pnpmPath = join(dir, 'pnpm');
  writeFileSync(join(dir, 'doctor.sh'), DOCTOR_SOURCE, 'utf8');
  writeFileSync(nodePath, '#!/bin/sh\n[ "$*" = "--version" ] || exit 1\nprintf "v22.23.4-doctor-stub\\n"\n', 'utf8');
  chmodSync(nodePath, 0o755);
  writeFileSync(pnpmPath, '#!/bin/sh\n[ "$*" = "--version" ] || exit 1\nprintf "9.15.4-doctor-stub\\n"\n', 'utf8');
  chmodSync(pnpmPath, 0o755);
  writeFileSync(curlPath, CURL_STUB, 'utf8');
  writeFileSync(ghPath, GH_STUB, 'utf8');
  chmodSync(curlPath, 0o755);
  chmodSync(ghPath, 0o755);
  return dir;
}

let sharedStubDir = '';
let script = '';
let callSeq = 0;

beforeAll(() => {
  sharedStubDir = createStubDir();
  script = join(sharedStubDir, 'doctor.sh');
  // 初回実行時の OS による実行ファイル検査を beforeAll で済ませ、各ケースの実行時間を安定させる。
  spawnSync('bash', [script], {
    cwd: sharedStubDir,
    encoding: 'utf8',
    env: { PATH: `${sharedStubDir}:/usr/bin:/bin`, STUB_GH_SECRETS: ALL_STAGING_NAMES, STUB_GH_CALL_FILE: join(sharedStubDir, 'warmup') },
  });
});

afterAll(() => {
  if (sharedStubDir) rmSync(sharedStubDir, { recursive: true, force: true });
});

function runDoctor(extraEnv: Record<string, string> = {}): {
  status: number | null;
  stdout: string;
  ghCalls: string;
} {
  const ghCallFile = join(sharedStubDir, `gh-calls-${++callSeq}`);
  const env: Record<string, string | undefined> = {
    ...process.env,
    PATH: `${sharedStubDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
    ...extraEnv,
    STUB_GH_CALL_FILE: ghCallFile,
  };
  for (const name of LOCAL_CREDENTIAL_VARS) {
    if (!(name in extraEnv)) {
      delete env[name];
    }
  }
  if (!('DOCTOR_LOCAL' in extraEnv)) {
    delete env.DOCTOR_LOCAL;
  }
  const result = spawnSync('bash', [script], { cwd: sharedStubDir, encoding: 'utf8', env });
  expect(result.stdout).toContain('Node.js: v22.23.4-doctor-stub');
  expect(result.stdout).toContain('pnpm: 9.15.4-doctor-stub');
  return { status: result.status, stdout: result.stdout ?? '', ghCalls: existsSync(ghCallFile) ? readFileSync(ghCallFile, 'utf8') : '' };
}

function lastLine(stdout: string): string {
  return stdout.trim().split('\n').pop() ?? '';
}

describe('doctor Cloudflare 判定（#661）', () => {
  it('404 到達・ローカルなし・staging 完備なら最終行が合格になる', () => {
    const { status, stdout, ghCalls } = runDoctor({
      STUB_CF_CODE: '404',
      STUB_GH_SECRETS: ALL_STAGING_NAMES,
    });

    expect(status).toBe(0);
    expect(lastLine(stdout)).toBe('合格');
    expect(stdout).toContain('到達成功');
    expect(stdout).toContain('Worker 用 token: staging に設定あり');
    expect(stdout).toContain('Pages 用 token: staging に設定あり');
    expect(stdout).toContain('Account ID: staging に設定あり');
    expect(ghCalls).toBe('auth\nsecret\n');
  });

  it('HTTP 000 だけが到達失敗で要確認になる', () => {
    const { status, stdout } = runDoctor({
      STUB_CF_CODE: '000',
      STUB_GH_SECRETS: ALL_STAGING_NAMES,
    });

    expect(status).toBe(1);
    expect(lastLine(stdout)).toContain('要確認');
    expect(lastLine(stdout)).toContain('Cloudflare APIへ到達できない');
  });

  it('Worker 用の秘密名が不足すると要確認になり、足りている役割は通る', () => {
    const { status, stdout, ghCalls } = runDoctor({
      STUB_CF_CODE: '404',
      STUB_GH_SECRETS: 'CLOUDFLARE_PAGES_API_TOKEN CLOUDFLARE_ACCOUNT_ID',
    });

    expect(status).toBe(1);
    expect(lastLine(stdout)).toContain('要確認');
    expect(stdout).toContain('Worker 用 token: staging に不足');
    expect(stdout).toContain('Pages 用 token: staging に設定あり');
    expect(stdout).toContain('Account ID: staging に設定あり');
    expect(ghCalls).toBe('auth\nsecret\n');
  });

  it('CF_API_TOKEN だけでも Worker と Pages の代わりになる', () => {
    const { status, stdout } = runDoctor({
      STUB_CF_CODE: '404',
      STUB_GH_SECRETS: 'CF_API_TOKEN CF_ACCOUNT_ID',
    });

    expect(status).toBe(0);
    expect(lastLine(stdout)).toBe('合格');
  });

  it('gh 未認証なら要確認になる', () => {
    const { status, stdout } = runDoctor({
      STUB_CF_CODE: '404',
      STUB_GH_AUTH: 'fail',
      STUB_GH_SECRETS: ALL_STAGING_NAMES,
    });

    expect(status).toBe(1);
    expect(lastLine(stdout)).toContain('要確認');
    expect(stdout).toContain('gh 未認証のため確認不可');
  });

  it('ローカルに秘密があれば要確認になり、値は一文字も出ない', () => {
    const canary = 'CANARY-TOKEN-VALUE-9f8e7d6c5b4a';
    const { status, stdout } = runDoctor({
      STUB_CF_CODE: '404',
      STUB_GH_SECRETS: ALL_STAGING_NAMES,
      CLOUDFLARE_API_TOKEN: canary,
    });

    expect(status).toBe(1);
    expect(lastLine(stdout)).toContain('要確認');
    expect(stdout).toContain('CLOUDFLARE_API_TOKENが設定されている');
    expect(stdout).not.toContain(canary);
  });

  it('DOCTOR_LOCAL=1 は staging の秘密を照会せず、検査しないことを表示する', () => {
    const { status, stdout, ghCalls } = runDoctor({
      DOCTOR_LOCAL: '1',
      STUB_GH_SECRETS: ALL_STAGING_NAMES,
    });

    expect(status).toBe(0);
    expect(lastLine(stdout)).toBe('合格');
    expect(stdout).toContain('判定なし');
    expect(stdout).toContain('Worker 用 token: 手元では調べない');
    expect(stdout).toContain('Pages 用 token: 手元では調べない');
    expect(ghCalls).toBe('');
  });
  it.each([
    ['Worker 用 token', 'CLOUDFLARE_PAGES_API_TOKEN CLOUDFLARE_ACCOUNT_ID'],
    ['Pages 用 token', 'CLOUDFLARE_WORKERS_API_TOKEN CLOUDFLARE_ACCOUNT_ID'],
    ['Account ID', 'CLOUDFLARE_WORKERS_API_TOKEN CLOUDFLARE_PAGES_API_TOKEN'],
  ])('%s の不足は手元では調べず、クラウドでは要確認になる', (role, names) => {
    for (const local of ['1', '']) {
      const { status, stdout } = runDoctor({
        DOCTOR_LOCAL: local,
        STUB_GH_SECRETS: names,
      });
      expect(stdout).toContain(local === '1' ? '手元では調べない' : role + ': staging に不足');
      expect(status).toBe(local === '1' ? 0 : 1);
      expect(lastLine(stdout)).toMatch(local === '1' ? /^合格$/ : /^要確認/);
      if (local === '1') expect(stdout).not.toContain('staging に不足');
    }
  });

  it.each([
    ['未認証', { STUB_GH_AUTH: 'fail' }],
    ['一覧取得失敗', { STUB_GH_LIST_OK: 'fail' }],
  ])('staging の%sも手元では調べず、クラウドでは要確認になる', (_, env) => {
    for (const local of ['1', '']) {
      const { status, stdout } = runDoctor({ ...env, DOCTOR_LOCAL: local });
      expect(stdout).toContain(local === '1' ? '手元では調べない' : 'GitHub staging の秘密名を確認できない');
      expect(status).toBe(local === '1' ? 0 : 1);
      expect(lastLine(stdout)).toMatch(local === '1' ? /^合格$/ : /^要確認/);
    }
  });

  it('手元では配備用の秘密が全て未設定で Cloudflare に到達できなくても合格になる', () => {
    const { status, stdout } = runDoctor({
      DOCTOR_LOCAL: '1',
      STUB_CF_CODE: '000',
      STUB_GH_SECRETS: '',
    });
    expect(status).toBe(0);
    expect(lastLine(stdout)).toBe('合格');
    expect(stdout).toContain('手元では調べない');
    expect(stdout).toContain('Cloudflare API: 判定なし');
  });

  it('手元でも通常の通信が失敗すれば要確認になる', () => {
    const { status, stdout } = runDoctor({ DOCTOR_LOCAL: '1', STUB_GITHUB_CODE: '000' });
    expect(status).toBe(1);
    expect(lastLine(stdout)).toContain('GitHub APIへ到達できない');
  });

  it.each(LOCAL_CREDENTIAL_VARS)('手元でも %s の設定を検出し、値を出さず要確認にする', (name) => {
    const canary = 'CANARY-LOCAL-CREDENTIAL';
    const { status, stdout } = runDoctor({ DOCTOR_LOCAL: '1', [name]: canary });
    expect(status).toBe(1);
    expect(lastLine(stdout)).toContain(name + 'が設定されている');
    expect(stdout).not.toContain(canary);
    expect(stdout).not.toContain('GitHub staging secrets:');
  });

});
