import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { touchStoreDeviceSession, deleteAdminSession } from './staff.js';

function asD1(sqlite: Database.Database): D1Database {
  function prepare(query: string): D1PreparedStatement {
    const statement = sqlite.prepare(query);
    const bound = (params: unknown[]): D1PreparedStatement => ({
      bind: (...next: unknown[]) => bound(next),
      async all<T>() {
        return { results: statement.all(...params) as T[], success: true, meta: {} };
      },
      async first<T>() {
        return (statement.get(...params) as T | undefined) ?? null;
      },
      async run<T>() {
        const result = statement.run(...params);
        return { success: true, meta: { changes: result.changes }, results: [] } as T;
      },
    } as unknown as D1PreparedStatement);
    return bound([]);
  }
  return {
    prepare,
    async batch<T>(statements: D1PreparedStatement[]) {
      return Promise.all(statements.map((statement) => statement.run())) as T;
    },
  } as unknown as D1Database;
}


it('生きたセッションだけ操作時刻を更新し、失効後の書込みでは印を復活させない', async () => {
  const sqlite = new Database(':memory:');
  sqlite.exec(`CREATE TABLE admin_sessions(token_hash TEXT PRIMARY KEY,staff_id TEXT);
    CREATE TABLE platform_settings(key TEXT PRIMARY KEY,value TEXT,updated_by TEXT,updated_at TEXT);
    CREATE TABLE impersonation_sessions(staff_id TEXT,ended_at TEXT);
    INSERT INTO admin_sessions VALUES ('sample-hash','sample-staff');`);
  const db = asD1(sqlite);
  await touchStoreDeviceSession(db, 'sample-hash', 'sample-staff', 1000);
  await touchStoreDeviceSession(db, 'sample-hash', 'sample-staff', 2000);
  expect(sqlite.prepare('SELECT value FROM platform_settings').get()).toEqual({ value: '2000' });
  await touchStoreDeviceSession(db, 'sample-hash', 'other-staff', 3000);
  expect(sqlite.prepare('SELECT value FROM platform_settings').get()).toEqual({ value: '2000' });
  // 認証を通った要求の後処理より先に、別要求のログアウトが完了する順序。
  await deleteAdminSession(db, 'sample-hash');
  await touchStoreDeviceSession(db, 'sample-hash', 'sample-staff', 4000);
  expect(sqlite.prepare('SELECT count(*) AS n FROM platform_settings').get()).toEqual({ n: 0 });
  expect(sqlite.prepare('SELECT count(*) AS n FROM admin_sessions').get()).toEqual({ n: 0 });
  sqlite.close();
});
