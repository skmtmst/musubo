import { afterEach, beforeEach, expect, it } from 'vitest';
import { gapApp, gapFixture, gapOwner } from '../test-utils/gap1.js';
import { sha256Hex } from '../middleware/auth.js';
import { mcpConnections } from './mcp-connections.js';
import { mcpRpc } from './mcp-rpc.js';

let d: ReturnType<typeof gapFixture>;
const operator = { ...gapOwner, id: 's', role: 'admin' as const, hqRole: 'operator' as const };
beforeEach(async () => {
  d = gapFixture();
  d.raw.exec("UPDATE staff_members SET role='admin',account_scope='all' WHERE id='s'");
  for (const staff of [gapOwner, operator]) {
    d.raw.prepare('INSERT INTO admin_sessions(token_hash,staff_id,expires_at,step_up_at) VALUES(?,?,?,?)')
      .run(await sha256Hex(`session-${staff.id}`), staff.id, new Date(Date.now() + 3600000).toISOString(), new Date().toISOString());
  }
});
afterEach(() => d.raw.close());
const app = (staff = gapOwner) => gapApp(d, [mcpConnections, mcpRpc], staff);
const post = (staff: typeof gapOwner, path: string, body: unknown) => app(staff).request(path, {
  method: 'POST', headers: { Authorization: `Bearer lh_session:session-${staff.id}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
const create = (staff = gapOwner) => post(staff, '/api/mcp-connections?account_id=a', { name: '見本の接続', level: 'read' });
async function ownerConnection() {
  const response = await create(); expect(response.status).toBe(201);
  return (await response.json() as { data: { key: string; connection: { id: string; version: number } } }).data;
}

it('本人確認済みの統括運用担当でも接続を作れず、鍵を保存しない', async () => {
  const response = await create(operator);
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ error: 'owner_required' });
  expect(d.raw.prepare('SELECT COUNT(*) n FROM mcp_connections').get()).toEqual({ n: 0 });
});

it('統括運用担当の鍵の作り直しを拒否し、既存鍵・版・操作記録を変えない', async () => {
  const { connection } = await ownerConnection();
  const before = d.raw.prepare('SELECT key_hash,version FROM mcp_connections').get();
  const response = await post(operator, `/api/mcp-connections/${connection.id}/rotate?account_id=a`, { expectedVersion: connection.version });
  expect(response.status).toBe(403);
  expect(d.raw.prepare('SELECT key_hash,version FROM mcp_connections').get()).toEqual(before);
  expect(d.raw.prepare('SELECT COUNT(*) n FROM mcp_call_logs').get()).toEqual({ n: 0 });
});

it('本人確認したオーナーは作成と鍵の作り直しができる', async () => {
  const { connection, key } = await ownerConnection();
  const response = await post(gapOwner, `/api/mcp-connections/${connection.id}/rotate?account_id=a`, { expectedVersion: connection.version });
  expect(response.status).toBe(200);
  const body = await response.json() as { data: { key: string } };
  expect(body.data.key).not.toBe(key);
});

it('オーナーでも本人確認なしの作成は従来どおり401', async () => {
  const response = await app().request('/api/mcp-connections?account_id=a', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '見本', level: 'read' }),
  });
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ code: 'STEP_UP_REQUIRED' });
});

it('管理者の既存接続の閲覧・停止は維持し、他統括のアカウントは扱わない', async () => {
  const { connection } = await ownerConnection();
  expect((await app(operator).request('/api/mcp-connections?account_id=a')).status).toBe(200);
  expect((await create({ ...operator, hqRole: undefined })).status).toBe(403);
  expect((await post(gapOwner, '/api/mcp-connections?account_id=b', { name: '別店', level: 'read' })).status).toBe(404);
  expect((await post({ ...operator, hqRole: undefined }, `/api/mcp-connections/${connection.id}/stop?account_id=a`, { expectedVersion: connection.version })).status).toBe(200);
});

it('MCP実行側はオーナーが作った鍵だけを受け付ける従来の守りを維持する', async () => {
  const { key, connection } = await ownerConnection();
  const rpc = () => app().request('/mcp', { method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
  });
  expect((await rpc()).status).toBe(200);
  d.raw.prepare('UPDATE mcp_connections SET created_by=? WHERE id=?').run('s', connection.id);
  expect((await rpc()).status).toBe(401);
});
