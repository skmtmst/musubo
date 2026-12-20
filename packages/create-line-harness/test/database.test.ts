import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../src/steps/database.js';
import { wrangler, WranglerError } from '../src/lib/wrangler.js';
import { createSetupDatabase, SetupDatabaseStoppedError, type SetupDatabaseState } from '../src/lib/setup-database.js';
import { writePrivateState } from '../src/lib/private-state.js';

vi.mock('../src/lib/wrangler.js', async (original) => ({
  ...await original<typeof import('../src/lib/wrangler.js')>(),
  wrangler: vi.fn(),
}));
vi.mock('@clack/prompts', () => ({
  spinner: () => ({ start: vi.fn(), stop: vi.fn() }),
  log: { warn: vi.fn() },
}));

const id = '00000000-0000-4000-8000-000000000001';
let repo: string;
let db: DatabaseSync;
let files: string[];
let commands: string[];
let failFile: string | undefined;
let failLedger: boolean;

function writeMeta(names: string[], count = names.length) {
  writeFileSync(join(repo, 'packages/db/bootstrap-meta.json'), JSON.stringify({
    includedMigrations: names, migrationCount: count,
  }));
}

function ledgerNames(): string[] {
  const exists = db.prepare("SELECT name FROM sqlite_master WHERE name='_migrations'").get();
  return exists ? db.prepare('SELECT name FROM _migrations ORDER BY name').all().map(row => String(row.name)) : [];
}

function setupState(): SetupDatabaseState & { completedSteps: string[]; lineChannelSecret: string } {
  return { projectName: 'fresh', accountId: 'account-a', completedSteps: ['credentials'], lineChannelSecret: 'fixture-secret' };
}
const statePath = () => join(repo, '.line-harness-setup.json');
const persist = (state: SetupDatabaseState) => () => writePrivateState(repo, statePath(), JSON.stringify(state));

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'q03-database-test-'));
  mkdirSync(join(repo, 'packages/db/migrations'), { recursive: true });
  db = new DatabaseSync(':memory:');
  files = [];
  commands = [];
  failFile = undefined;
  failLedger = false;
  writeFileSync(join(repo, 'packages/db/schema.sql'), 'CREATE TABLE line_accounts (id TEXT);');
  writeFileSync(join(repo, 'packages/db/bootstrap.sql'), 'CREATE TABLE line_accounts (id TEXT, label TEXT);');
  writeFileSync(join(repo, 'packages/db/migrations/001_label.sql'), 'ALTER TABLE line_accounts ADD COLUMN label TEXT;');
  writeFileSync(join(repo, 'packages/db/migrations/002_data.sql'), "INSERT INTO line_accounts VALUES ('one', 'label');");
  writeMeta(['001_label.sql']);
  vi.mocked(wrangler).mockImplementation(async args => {
    if (args[1] === 'create') return `database_id = "${id}"`;
    if (args[1] === 'list') return JSON.stringify([{ name: 'fresh', uuid: id }]);
    const path = args[args.indexOf('--file') + 1];
    const sql = args.includes('--file') ? readFileSync(path, 'utf8') : args[args.indexOf('--command') + 1];
    if (args.includes('--file')) files.push(path);
    commands.push(sql);
    if (path === failFile) throw new WranglerError('apply failed', 'syntax error');
    if (failLedger && /INSERT OR IGNORE INTO _migrations/.test(sql)) throw new WranglerError('ledger failed', 'permission denied');
    if (/^SELECT/.test(sql)) return JSON.stringify(db.prepare(sql).all());
    try { db.exec(sql); } catch (error) {
      throw new WranglerError('SQL failed', error instanceof Error ? error.message : String(error));
    }
    return '';
  });
});

describe('setupの作成記録と安全な停止（外部通信なし）', () => {
  it('作成記録がない既存DBはUUIDと段階不明を案内し、作成済みとして記録しない', async () => {
    const state = setupState();
    const original = vi.mocked(wrangler).getMockImplementation()!;
    vi.mocked(wrangler).mockImplementation(async args => {
      if (args[1] === 'create') throw new WranglerError('exists', 'already exists');
      return original(args);
    });
    const error = await createSetupDatabase(repo, state, persist(state)).catch(value => value);
    expect(error.message).toContain(id); expect(error.message).toContain('段階: 不明');
    expect(existsSync(statePath())).toBe(false);
    expect(commands).toEqual([]);
  });

  it('初期化前にUUID・名前・アカウントを非公開の記録へ保存し、工程を完了にしない', async () => {
    const state = setupState();
    const snapshots: SetupDatabaseState[] = [];
    const original = vi.mocked(wrangler).getMockImplementation()!;
    vi.mocked(wrangler).mockImplementation(async args => {
      if (args[1] === 'execute') {
        const saved = JSON.parse(readFileSync(statePath(), 'utf8'));
        expect(saved).toMatchObject({ d1DatabaseId: id, d1DatabaseName: 'fresh', accountId: 'account-a' });
        expect(saved.completedSteps).not.toContain('database');
      }
      return original(args);
    });
    await createSetupDatabase(repo, state, () => {
      persist(state)(); snapshots.push(JSON.parse(readFileSync(statePath(), 'utf8')));
    });
    expect(snapshots[0].databaseSetup).toMatchObject({ databaseId: id, databaseName: 'fresh', accountId: 'account-a', stage: 'created' });
    expect(state.databaseSetup?.stage).toBe('ready');
    expect(state.completedSteps).toEqual(['credentials']);
    expect(statSync(statePath()).mode & 0o777).toBe(0o600);
  });

  it.each(['bootstrap', 'ledger', 'verify'] as const)('%sで失敗すると記録したIDと段階・手動復旧を案内して停止する', async failure => {
    const state = setupState();
    const original = vi.mocked(wrangler).getMockImplementation()!;
    if (failure === 'bootstrap') failFile = join(repo, 'packages/db/bootstrap.sql');
    if (failure === 'ledger') failLedger = true;
    vi.mocked(wrangler).mockImplementation(async args => {
      if (failure === 'verify' && args.includes('--command') && args.at(-1)?.startsWith('SELECT')) return '[]';
      return original(args);
    });
    const error = await createSetupDatabase(repo, state, persist(state)).catch(value => value);
    expect(error).toBeInstanceOf(SetupDatabaseStoppedError);
    for (const text of [id, 'fresh', 'account-a', 'バックアップ', '承認', '実行担当', '手動', 'docs/DEPLOY-GATE.md']) expect(error.message).toContain(text);
    expect(error.message).not.toContain('fixture-secret');
    const saved = JSON.parse(readFileSync(statePath(), 'utf8'));
    expect(saved.databaseSetup.stage).toBe({ bootstrap: 'initializing', ledger: 'recording', verify: 'verifying' }[failure]);
    expect(saved.completedSteps).not.toContain('database');
    expect(files.filter(path => path.endsWith('/bootstrap.sql'))).toHaveLength(1);
    expect(vi.mocked(wrangler).mock.calls.some(([args]) => args[1] === 'delete')).toBe(false);
  });

  it('記録のUUIDと同じ既存D1でも再実行は引き受けず、SQLと記録を増やさない', async () => {
    const state = setupState();
    failFile = join(repo, 'packages/db/bootstrap.sql');
    await expect(createSetupDatabase(repo, state, persist(state))).rejects.toBeInstanceOf(SetupDatabaseStoppedError);
    const before = readFileSync(statePath(), 'utf8');
    const applied = [...commands];
    const original = vi.mocked(wrangler).getMockImplementation()!;
    vi.mocked(wrangler).mockImplementation(async args => {
      if (args[1] === 'create') throw new WranglerError('exists', 'already exists');
      return original(args);
    });
    await expect(createSetupDatabase(repo, state, persist(state))).rejects.toThrow('記録のUUIDと一致しても引き受けません');
    expect(readFileSync(statePath(), 'utf8')).toBe(before);
    expect(commands).toEqual(applied);
  });

  it('別のUUIDの既存D1も案内だけとし、前回の作成記録を上書きしない', async () => {
    const state = setupState();
    failFile = join(repo, 'packages/db/bootstrap.sql');
    await expect(createSetupDatabase(repo, state, persist(state))).rejects.toBeInstanceOf(SetupDatabaseStoppedError);
    const before = readFileSync(statePath(), 'utf8');
    const found = '00000000-0000-4000-8000-000000000002';
    vi.mocked(wrangler).mockImplementation(async args => {
      if (args[1] === 'create') throw new WranglerError('exists', 'already exists');
      if (args[1] === 'list') return JSON.stringify([{ name: 'fresh', uuid: found }]);
      throw new Error('SQL must not run');
    });
    const error = await createSetupDatabase(repo, state, persist(state)).catch(value => value);
    expect(error.message).toContain(id); expect(error.message).toContain(found);
    expect(readFileSync(statePath(), 'utf8')).toBe(before);
  });

  it('保存先を使えなくてもSQLを始めず、表示で作成したUUIDを控えられる', async () => {
    const state = setupState();
    const target = join(repo, 'untouched'); writeFileSync(target, 'unchanged');
    symlinkSync(target, statePath());
    await expect(createSetupDatabase(repo, state, persist(state))).rejects.toThrow(id);
    expect(commands).toEqual([]);
    expect(readFileSync(target, 'utf8')).toBe('unchanged');
  });

  it('別アカウントへ新規作成した場合も、前回のUUIDと段階を履歴に残す', async () => {
    const state = setupState();
    failFile = join(repo, 'packages/db/bootstrap.sql');
    await expect(createSetupDatabase(repo, state, persist(state))).rejects.toBeInstanceOf(SetupDatabaseStoppedError);
    state.accountId = 'account-b'; failFile = undefined;
    const nextId = '00000000-0000-4000-8000-000000000002';
    const original = vi.mocked(wrangler).getMockImplementation()!;
    vi.mocked(wrangler).mockImplementation(async args => args[1] === 'create' ? `database_id = "${nextId}"` : original(args));
    await createSetupDatabase(repo, state, persist(state));
    const saved = JSON.parse(readFileSync(statePath(), 'utf8'));
    expect(saved.databaseSetup).toMatchObject({ databaseId: nextId, accountId: 'account-b', stage: 'ready' });
    expect(saved.databaseSetupHistory).toEqual([expect.objectContaining({ databaseId: id, accountId: 'account-a', stage: 'initializing' })]);
  });
});

afterEach(() => {
  vi.useRealTimers();
  db.close();
  rmSync(repo, { recursive: true, force: true });
});

describe('新規DBの基準の形と適用記録（外部通信なし）', () => {
  it('最後の完了記録の一時エラーでも書き込みを自動再試行しない', async () => {
    vi.useFakeTimers();
    const original = vi.mocked(wrangler).getMockImplementation()!;
    let writes = 0;
    vi.mocked(wrangler).mockImplementation(async args => {
      if (args.includes('--command') && args.at(-1)?.startsWith('UPDATE _musubo_migration_history')) {
        writes++;
        throw new WranglerError('temporarily unavailable', 'code: 10043');
      }
      return original(args);
    });
    const outcome = createDatabase(repo, 'fresh').catch(error => error);
    await vi.runAllTimersAsync();
    expect(await outcome).toBeInstanceOf(WranglerError);
    expect(writes).toBe(1);
  });

  it('作成直後の進行記録を保存してから初期化SQLへ進む', async () => {
    const phases: string[] = [];
    const original = vi.mocked(wrangler).getMockImplementation()!;
    vi.mocked(wrangler).mockImplementation(async args => {
      if (args[1] === 'execute') expect(phases[0]).toBe('created');
      return original(args);
    });
    await createDatabase(repo, 'fresh', progress => {
      expect(progress.databaseId).toBe(id);
      expect(progress.databaseName).toBe('fresh');
      phases.push(progress.stage);
    });
    expect(phases).toEqual(['created', 'initializing', 'recording', 'initializing', 'recording', 'verifying', 'recording', 'ready']);
  });

  it('作成記録を保存できない場合は初期化SQLを一度も実行しない', async () => {
    await expect(createDatabase(repo, 'fresh', () => { throw new Error('save unavailable'); }))
      .rejects.toThrow('save unavailable');
    expect(commands).toEqual([]);
  });

  it.each(['bootstrap', 'ledger', 'verify'] as const)('失敗した%sの段階が最後の記録に残る', async failure => {
    const phases: string[] = [];
    const original = vi.mocked(wrangler).getMockImplementation()!;
    if (failure === 'bootstrap') failFile = join(repo, 'packages/db/bootstrap.sql');
    if (failure === 'ledger') failLedger = true;
    vi.mocked(wrangler).mockImplementation(async args => {
      if (failure === 'verify' && args.includes('--command') && args.at(-1)?.startsWith('SELECT')) {
        throw new WranglerError('verify failed', 'verification refused');
      }
      return original(args);
    });
    await expect(createDatabase(repo, 'fresh', progress => { phases.push(progress.stage); })).rejects.toThrow();
    expect(phases[0]).toBe('created');
    expect(phases.at(-1)).toBe({ bootstrap: 'initializing', ledger: 'recording', verify: 'verifying' }[failure]);
    expect(phases).not.toContain('ready');
  });

  it('実際の基準の形を立ち上げると全履歴が名前どおりに記録される', async () => {
    const realDb = fileURLToPath(new URL('../../db/', import.meta.url));
    rmSync(join(repo, 'packages/db/migrations'), { recursive: true });
    for (const name of ['bootstrap.sql', 'bootstrap-meta.json', 'migrations']) {
      cpSync(join(realDb, name), join(repo, 'packages/db', name), { recursive: true });
    }
    const allNames = readdirSync(join(realDb, 'migrations')).filter(name => name.endsWith('.sql')).sort();
    await createDatabase(repo, 'fresh');
    expect(ledgerNames()).toEqual(allNames);
    expect(commands.filter(sql => /INSERT OR IGNORE INTO _migrations/.test(sql))).toHaveLength(1);
    expect(files.filter(path => path.endsWith('/ledger.sql')).every(path => !existsSync(path))).toBe(true);
  });

  it('bootstrap分と後続の成功分を記録し、次回の未適用を空にする', async () => {
    await expect(createDatabase(repo, 'fresh')).resolves.toEqual({ databaseId: id, databaseName: 'fresh' });
    expect(ledgerNames()).toEqual(['001_label.sql', '002_data.sql']);
    expect(db.prepare('SELECT * FROM line_accounts').all()).toEqual([{ id: 'one', label: 'label' }]);
    expect(files).not.toContain(join(repo, 'packages/db/migrations/001_label.sql'));
    expect(commands.findIndex(sql => /INSERT OR IGNORE INTO _migrations/.test(sql)))
      .toBeLessThan(commands.findIndex(sql => sql.includes("VALUES ('one'")));
  });

  it('本数だけでなく名前ごとに記録し、同番号の別ファイルも残す', async () => {
    writeFileSync(join(repo, 'packages/db/migrations/001_other.sql'), 'CREATE TABLE other (id TEXT);');
    writeFileSync(join(repo, 'packages/db/bootstrap.sql'), 'CREATE TABLE line_accounts (id TEXT, label TEXT); CREATE TABLE other (id TEXT);');
    writeMeta(['001_label.sql', '001_other.sql']);
    await createDatabase(repo, 'fresh');
    expect(ledgerNames()).toEqual(['001_label.sql', '001_other.sql', '002_data.sql']);
  });

  it('1000番以降も番号の数値順で後続を適用する', async () => {
    writeFileSync(join(repo, 'packages/db/migrations/999_parent.sql'), 'CREATE TABLE parent (id TEXT);');
    writeFileSync(join(repo, 'packages/db/migrations/1000_child.sql'), "INSERT INTO parent VALUES ('ok');");
    await createDatabase(repo, 'fresh');
    expect(db.prepare('SELECT * FROM parent').all()).toEqual([{ id: 'ok' }]);
    expect(ledgerNames()).toContain('1000_child.sql');
  });

  it('bootstrap失敗時は含まれる名前も後続も記録しない', async () => {
    failFile = join(repo, 'packages/db/bootstrap.sql');
    await expect(createDatabase(repo, 'fresh')).rejects.toThrow('apply failed');
    expect(ledgerNames()).toEqual([]);
    expect(files).not.toContain(join(repo, 'packages/db/migrations/002_data.sql'));
  });

  it('新規bootstrapの重複エラーを成功扱いしない', async () => {
    writeFileSync(join(repo, 'packages/db/bootstrap.sql'), 'CREATE TABLE line_accounts (id TEXT); CREATE TABLE line_accounts (id TEXT);');
    await expect(createDatabase(repo, 'fresh')).rejects.toThrow('SQL failed');
    expect(ledgerNames()).toEqual([]);
  });

  it('後続が失敗した名前は記録せず、bootstrap分だけ残す', async () => {
    failFile = join(repo, 'packages/db/migrations/002_data.sql');
    await expect(createDatabase(repo, 'fresh')).rejects.toThrow('apply failed');
    expect(ledgerNames()).toEqual(['001_label.sql']);
    expect(db.prepare("SELECT state FROM _musubo_migration_history WHERE name='__lock__'").get()).toEqual({state:'applying'});
  });

  it('記録保存が失敗したら後続へ進まない', async () => {
    failLedger = true;
    await expect(createDatabase(repo, 'fresh')).rejects.toThrow('ledger failed');
    expect(files).not.toContain(join(repo, 'packages/db/migrations/002_data.sql'));
    expect(ledgerNames()).toEqual([]);
    expect(files.filter(path => path.endsWith('/ledger.sql')).every(path => !existsSync(path))).toBe(true);
  });

  it('metaなしの導入は過去SQLを再実行せず停止する', async () => {
    rmSync(join(repo, 'packages/db/bootstrap-meta.json'));
    await expect(createDatabase(repo, 'fresh')).rejects.toThrow('bootstrap');
    expect(ledgerNames()).toEqual([]);
    expect(commands).toEqual([]);
  });

  it('後続が一部だけ適用されて重複エラーになっても記録しない', async () => {
    writeFileSync(join(repo, 'packages/db/migrations/002_data.sql'),
      'CREATE TABLE line_accounts (id TEXT); CREATE TABLE skipped (id TEXT);');
    await expect(createDatabase(repo, 'fresh')).rejects.toThrow('SQL failed');
    expect(ledgerNames()).toEqual(['001_label.sql']);
    expect(db.prepare("SELECT state FROM _musubo_migration_history WHERE name='__lock__'").get()).toEqual({state:'applying'});
  });

  it.each([
    { names: ['001_label.sql'], count: 2 },
    { names: ['001_label.sql', '001_label.sql'], count: 2 },
    { names: ['../escape.sql'], count: 1 },
    { names: ['001_missing.sql'], count: 1 },
  ])('不整合なmetaを適用済みの根拠にしない: $names / $count', async ({ names, count }) => {
    writeMeta(names, count);
    await expect(createDatabase(repo, 'fresh')).rejects.toThrow('bootstrap');
    expect(files).not.toContain(join(repo, 'packages/db/bootstrap.sql'));
    expect(ledgerNames()).not.toContain('001_missing.sql');
    expect(ledgerNames()).not.toContain('../escape.sql');
    expect(commands).toEqual([]);
  });

  it('既存DBではbootstrapも適用記録の追記も行わない', async () => {
    const mock = vi.mocked(wrangler).getMockImplementation()!;
    vi.mocked(wrangler).mockImplementation(async args => {
      if (args[1] === 'create') throw new WranglerError('exists', 'already exists');
      return mock(args);
    });
    await expect(createDatabase(repo, 'fresh')).rejects.toThrow('既存D1');
    expect(files).not.toContain(join(repo, 'packages/db/bootstrap.sql'));
    expect(ledgerNames()).toEqual([]);
    expect(commands.some(sql => sql.includes('_migrations'))).toBe(false);
  });

  it('新規作成後に台帳保存が失敗しても、再実行で既存DBのSQLを再適用しない', async () => {
    const original = vi.mocked(wrangler).getMockImplementation()!;
    let created = false;
    vi.mocked(wrangler).mockImplementation(async args => {
      if (args[1] === 'create') {
        if (created) throw new WranglerError('exists', 'already exists');
        created = true;
      }
      return original(args);
    });
    failLedger = true;
    await expect(createDatabase(repo, 'fresh')).rejects.toThrow('ledger failed');
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='line_accounts'").get()).toBeTruthy();
    const applied = [...commands];
    failLedger = false;
    await expect(createDatabase(repo, 'fresh')).rejects.toThrow('既存D1');
    expect(commands).toEqual(applied);
  });
});
