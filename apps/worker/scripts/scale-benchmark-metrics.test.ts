import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  detectGitState,
  evaluateTiming,
  formatSummaryTable,
  parseProbePayload,
  recordingDb,
  resolveOutputPath,
  type ProbeResult,
  type Profile,
} from './scale-benchmark-metrics.js';

type MockBehavior = {
  rowsRead?: unknown;
  throwOn?: 'all' | 'run' | 'first' | 'raw';
};

function createMockD1(behaviors: Record<string, MockBehavior> = {}): D1Database {
  const makeStatement = (sql: string, boundArgs: unknown[] = []): D1PreparedStatement => {
    const behavior = behaviors[sql] ?? { rowsRead: 10 };
    const meta = behavior.rowsRead === undefined ? {} : { rows_read: behavior.rowsRead };
    const statement = {
      sql,
      boundArgs,
      bind: (...args: unknown[]) => makeStatement(sql, args),
      all: vi.fn(async () => {
        if (behavior.throwOn === 'all') throw new Error('all failed');
        return { results: [{ id: 1 }], success: true, meta };
      }),
      run: vi.fn(async () => {
        if (behavior.throwOn === 'run') throw new Error('run failed');
        return { results: [], success: true, meta };
      }),
      first: vi.fn(async () => {
        if (behavior.throwOn === 'first') throw new Error('first failed');
        return { id: 1 };
      }),
      raw: vi.fn(async () => {
        if (behavior.throwOn === 'raw') throw new Error('raw failed');
        return [[1]];
      }),
    };
    return statement as unknown as D1PreparedStatement;
  };

  return {
    prepare: (sql: string) => makeStatement(sql),
    batch: vi.fn(async (statements: D1PreparedStatement[]) =>
      Promise.all(statements.map(statement => statement.all())),
    ),
    exec: vi.fn(async () => ({ count: 1, duration: 1 })),
    dump: vi.fn(async () => new ArrayBuffer(0)),
  } as unknown as D1Database;
}

describe('scale-benchmark の記録と集計', () => {
  it('all / run / batch / 読取 first / 読取 raw の往復数と読取行数を正確に記録する', async () => {
    const rawDb = createMockD1({
      'SELECT * FROM friends': { rowsRead: 120 },
      'UPDATE chats SET status = ?': { rowsRead: 3 },
      'SELECT COUNT(*) FROM tags': { rowsRead: 200 },
      'WITH c AS (SELECT 1) SELECT * FROM c': { rowsRead: 15 },
      'SELECT id FROM broadcasts': { rowsRead: 50 },
    });
    const profile: Profile = { statements: [], roundTrips: 0, complete: true };
    const db = recordingDb(rawDb, profile);

    await db.prepare('SELECT * FROM friends').bind('acc').all();
    await db.prepare('UPDATE chats SET status = ?').bind('resolved').run();
    await db.prepare('SELECT COUNT(*) FROM tags').first();
    await db.prepare('WITH c AS (SELECT 1) SELECT * FROM c').raw();
    // batch は 2 文まとめて 1 往復として数える。
    await db.batch([
      db.prepare('SELECT id FROM broadcasts'),
      db.prepare('SELECT * FROM friends'),
    ]);

    expect(profile.complete).toBe(true);
    expect(profile.roundTrips).toBe(5);
    expect(profile.statements).toHaveLength(6);
    expect(profile.statements.map(entry => entry.rowsRead)).toEqual([120, 3, 200, 15, 50, 120]);
  });

  it('rows_read が欠損・負数・非整数の時は未完了（complete=false）にする', async () => {
    for (const invalid of [undefined, null, -1, 1.5, Number.NaN, '10']) {
      const profile: Profile = { statements: [], roundTrips: 0, complete: true };
      const db = recordingDb(createMockD1({ 'SELECT 1': { rowsRead: invalid } }), profile);
      await db.prepare('SELECT 1').all();
      expect(profile.complete).toBe(false);
      expect(profile.statements[0]?.rowsRead).toBeNull();
    }
  });

  it('first/raw に書込文が渡された場合は二重実行せず未完了にする', async () => {
    const profile: Profile = { statements: [], roundTrips: 0, complete: true };
    const db = recordingDb(createMockD1({ 'INSERT INTO tags VALUES (1)': { rowsRead: 1 } }), profile);
    await db.prepare('INSERT INTO tags VALUES (1)').first();
    expect(profile.complete).toBe(false);
    expect(profile.roundTrips).toBe(1);
    expect(profile.statements[0]?.rowsRead).toBeNull();
  });

  it('クエリ失敗・未ラップ batch・未計測 D1 メソッド呼び出しで未完了にする', async () => {
    const failProfile: Profile = { statements: [], roundTrips: 0, complete: true };
    const failDb = recordingDb(createMockD1({ 'SELECT boom': { throwOn: 'all' } }), failProfile);
    await expect(failDb.prepare('SELECT boom').all()).rejects.toThrow('all failed');
    expect(failProfile.complete).toBe(false);
    expect(failProfile.roundTrips).toBe(1);

    const rawDb = createMockD1({ 'SELECT 1': { rowsRead: 5 } });
    const unwrappedProfile: Profile = { statements: [], roundTrips: 0, complete: true };
    const wrappedDb = recordingDb(rawDb, unwrappedProfile);
    await wrappedDb.batch([rawDb.prepare('SELECT 1')]);
    expect(unwrappedProfile.complete).toBe(false);

    const execProfile: Profile = { statements: [], roundTrips: 0, complete: true };
    const execDb = recordingDb(createMockD1(), execProfile);
    await execDb.exec('SELECT 1');
    expect(execProfile.complete).toBe(false);
  });

  it('時間の判定は中央値超え・2回以上超えを不合格、1回超えを注意、0回を目安内にする', () => {
    expect(evaluateTiming([100, 200, 300, 400, 3000], 3000)).toMatchObject({
      medianMs: 300,
      overCount: 0,
      verdict: 'ok',
    });
    expect(evaluateTiming([100, 200, 300, 400, 3000.1], 3000)).toMatchObject({
      medianMs: 300,
      overCount: 1,
      overValues: [3000.1],
      verdict: 'warn',
    });
    expect(evaluateTiming([100, 200, 300, 3000.1, 3000.2], 3000)).toMatchObject({
      medianMs: 300,
      overCount: 2,
      verdict: 'fail',
    });
    expect(evaluateTiming([100, 200, 3000.1, 3000.2, 3000.3], 3000)).toMatchObject({
      medianMs: 3000.1,
      overCount: 3,
      verdict: 'fail',
    });
    expect(evaluateTiming([100, Number.NaN, 200, 300, 400], 3000).verdict).toBe('fail');
  });

  it('応答本文は success===true と非空 data を必須にし、非一覧口と絞り込み口の中身も検査する', () => {
    // 欠落・異常 JSON はすべて ok:false
    for (const bad of ['{}', '[]', '{"error":"x"}', '{"data":[]}', '{"data":{"all":20000}}', '{"success":1,"data":[]}', '{"success":true,"data":null}', '{"success":false,"data":[]}', 'not-json']) {
      expect(parseProbePayload(bad, 'inbox-counts').ok).toBe(false);
      expect(parseProbePayload(bad, 'dashboard').ok).toBe(false);
      expect(parseProbePayload(bad, 'tags').ok).toBe(false);
    }

    expect(parseProbePayload(JSON.stringify({ success: true, data: [1, 2, 3] }), 'tags')).toEqual({
      ok: true, rows: 3, checkMetric: null, filterValid: true,
    });
    expect(parseProbePayload(JSON.stringify({ success: true, data: { all: 20_000, reply: 8000 } }), 'inbox-counts')).toEqual({
      ok: true, rows: null, checkMetric: 20_000, filterValid: true,
    });
    expect(parseProbePayload(JSON.stringify({ success: true, data: { friends: { total: 50_000 }, partialFailures: [] } }), 'dashboard')).toEqual({
      ok: true, rows: null, checkMetric: 50_000, filterValid: true,
    });
    expect(parseProbePayload(JSON.stringify({ success: true, data: { friends: { total: 50_000 }, partialFailures: ['quota'] } }), 'dashboard').ok).toBe(false);

    // 名前検索・タグ絞り込みが効いているか確認する
    expect(parseProbePayload(JSON.stringify({
      success: true,
      data: { total: 1000, items: [{ displayName: '山田 50' }, { displayName: '山田 100' }] },
    }), 'friends-search')).toEqual({ ok: true, rows: 2, checkMetric: 1000, filterValid: true });
    expect(parseProbePayload(JSON.stringify({
      success: true,
      data: { total: 50_000, items: [{ displayName: '友だち 1' }] },
    }), 'friends-search').filterValid).toBe(false);
    expect(parseProbePayload(JSON.stringify({
      success: true,
      data: { total: 3500, items: [{ tags: [{ id: 't001' }] }] },
    }), 'friends-tag')).toEqual({ ok: true, rows: 1, checkMetric: 3500, filterValid: true });
    expect(parseProbePayload(JSON.stringify({
      success: true,
      data: { total: 50_000, items: [{ tags: [{ id: 't002' }] }] },
    }), 'friends-tag').filterValid).toBe(false);
  });

  it('出力先の相対パスは INIT_CWD 基準で解決し、絶対パスはそのまま使う', () => {
    expect(resolveOutputPath('scale-benchmark.json', { INIT_CWD: '/workspace/repo' }, '/workspace/repo/apps/worker'))
      .toBe(path.resolve('/workspace/repo', 'scale-benchmark.json'));
    expect(resolveOutputPath('/tmp/scale-benchmark.json', { INIT_CWD: '/workspace/repo' }, '/workspace/repo/apps/worker'))
      .toBe('/tmp/scale-benchmark.json');
  });

  it('計測リポジトリの実 HEAD を正にし、環境変数との不一致や未コミット変更を検知する', () => {
    const tempRepo = mkdtempSync(path.join(os.tmpdir(), 'scale-git-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: tempRepo });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tempRepo });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tempRepo });
      writeFileSync(path.join(tempRepo, 'a.txt'), 'v1\n');
      execFileSync('git', ['add', 'a.txt'], { cwd: tempRepo });
      execFileSync('git', ['commit', '-qm', 'init'], { cwd: tempRepo });
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: tempRepo, encoding: 'utf8' }).trim();

      expect(detectGitState({}, tempRepo)).toEqual({ commitSha: head, gitDirty: false });
      expect(detectGitState({ SCALE_COMMIT_SHA: head.toUpperCase() }, tempRepo)).toEqual({ commitSha: head, gitDirty: false });
      expect(() => detectGitState({ SCALE_COMMIT_SHA: 'b'.repeat(40) }, tempRepo)).toThrow(/一致しません/);
      expect(() => detectGitState({ SCALE_COMMIT_SHA: 'bad' }, tempRepo)).toThrow(/40桁/);

      writeFileSync(path.join(tempRepo, 'a.txt'), 'v2\n');
      expect(detectGitState({}, tempRepo)).toEqual({ commitSha: head, gitDirty: true });
    } finally {
      rmSync(tempRepo, { recursive: true, force: true });
    }
  });

  it('まとめの表は1回超えを注意と値付きで出し、2回超えを超えたとして出す', () => {
    const baseResult = (overrides: Partial<ProbeResult>): ProbeResult => ({
      key: 'tags',
      label: 'タグの一覧（人数つき）',
      screen: 'タグ',
      path: '/api/tags?withCounts=1&lineAccountId=scale-account',
      status: 200,
      warmupStatus: 200,
      runStatuses: [200, 200, 200, 200, 200],
      profileStatus: 200,
      medianMs: 400,
      runsMs: [400, 400, 400, 400, 3000.5],
      rows: 200,
      warmupRows: 200,
      runRows: [200, 200, 200, 200, 200],
      profileRows: 200,
      checkMetric: null,
      warmupCheckMetric: null,
      runCheckMetrics: [null, null, null, null, null],
      profileCheckMetric: null,
      filterValid: true,
      responseOk: true,
      queries: 20,
      roundTrips: 20,
      rowsRead: 500_000,
      metricsComplete: true,
      timeStatus: 'warn',
      overThreshold: false,
      scans: [],
      heaviest: [],
      ...overrides,
    });
    const counts = { friends: 50_000, tags: 200, friend_tags: 249_033, messages_log: 100_000, chats: 20_000, broadcasts: 500 };
    const warnMd = formatSummaryTable([baseResult({})], counts, 1000, {
      seed: 20261025,
      now: '2026-12-23T00:00:00.000Z',
      runs: 5,
      thresholdMs: 3000,
      slowControl: false,
      commitSha: 'a'.repeat(40),
      gitDirty: false,
    });
    expect(warnMd).toContain('| 注意 |');
    expect(warnMd).toContain('注意：1 件');
    expect(warnMd).toContain('3,000.5ms');

    const failMd = formatSummaryTable([baseResult({
      runsMs: [400, 400, 400, 3000.5, 3001.2],
      timeStatus: 'fail',
      overThreshold: true,
    })], counts, 1000, {
      seed: 20261025,
      now: '2026-12-23T00:00:00.000Z',
      runs: 5,
      thresholdMs: 3000,
      slowControl: false,
      commitSha: 'a'.repeat(40),
      gitDirty: false,
    });
    expect(failMd).toContain('| 超えた |');
    expect(failMd).toContain('目安を超えた口：1 件');
  });
});
