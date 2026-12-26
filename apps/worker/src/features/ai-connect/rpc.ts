import type { Context } from 'hono';
import { logger } from '@line-crm/shared/server';
import type { Env } from '../../worker-env.js';
import { accountFeatureIsEnabled } from '../../services/feature-enforcement.js';
import { connectionForAccessToken, type AiConnection } from './connections.js';
import { challengeHeader } from './clients.js';
import { AI_TOOLS, isAiTool, runAiTool, type ToolAnswer } from './tools.js';

const MAX_BODY = 128 * 1024;
const CALLS_PER_MINUTE = 60;
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const INSTRUCTIONS = 'musubo は、お店の予約と LINE の管理画面です。お店の人の代わりに画面の欄を埋め、開くリンクを渡します。保存・公開・送信はできません。足りないことは、想像せずお店の人に聞いてください。お店の人は musubo に詳しくないので、画面の名前だけで説明せず、やさしい言葉で話してください。';

export function unauthorized(c: Context<Env>): Response {
  c.header('WWW-Authenticate', challengeHeader(c));
  return c.json({ error: 'unauthorized' }, 401);
}

async function record(db: D1Database, connection: AiConnection, now: number, entry: { kind: 'read' | 'input'; result: 'ok' | 'refused' | 'error' | 'rate_limited'; summary: string; screen: string | null }): Promise<void> {
  await db.prepare('INSERT INTO ai_connect_logs(id,connection_id,kind,result,screen,summary,at) VALUES(?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), connection.id, entry.kind, entry.result, entry.screen, entry.summary, new Date(now).toISOString()).run();
}

/** 1分の回数を数えるのと、呼び出しの行を足すのを、1つの文で行う。 */
async function withinLimit(db: D1Database, connection: AiConnection, now: number): Promise<boolean> {
  const at = new Date(now).toISOString();
  const [counted] = await db.batch([
    db.prepare(`INSERT INTO ai_connect_logs(id,connection_id,kind,result,summary,at) SELECT ?,?,'call','ok','接続の呼び出し',?
      WHERE (SELECT count(*) FROM ai_connect_logs WHERE connection_id=? AND kind='call' AND at>?)<${CALLS_PER_MINUTE}`)
      .bind(crypto.randomUUID(), connection.id, at, connection.id, new Date(now - 60_000).toISOString()),
    db.prepare('UPDATE ai_connections SET last_used_at=? WHERE id=?').bind(at, connection.id),
  ]);
  return counted!.meta.changes > 0;
}

interface RpcRequest { id: unknown; method: string; params: Record<string, unknown> }
const asRecord = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

function readRequest(raw: string): RpcRequest | 'parse' | 'invalid' {
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return 'parse'; }
  const { jsonrpc, id = null, method, params } = asRecord(body);
  return jsonrpc === '2.0' && typeof method === 'string' ? { id, method, params: asRecord(params) } : 'invalid';
}

async function callTool(c: Context<Env>, connection: AiConnection, params: Record<string, unknown>, now: number): Promise<unknown> {
  const name = typeof params.name === 'string' ? params.name : '';
  const say = (data: unknown, isError: boolean) => ({ ...(isError ? { isError } : {}), content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }] });
  const adminUrl = c.env.ADMIN_PUBLIC_URL?.trim().replace(/\/+$/, '');
  if (!isAiTool(name) || !adminUrl || !await accountFeatureIsEnabled(c.env.DB, connection.account_id, 'external_integrations')) {
    await record(c.env.DB, connection, now, { kind: 'read', result: 'refused', summary: 'この接続ではできないこと', screen: null });
    return say('この操作は許可されていません', true);
  }
  let answer: ToolAnswer;
  try {
    answer = await runAiTool(c.env.DB, connection, name, asRecord(params.arguments), adminUrl, now);
  } catch {
    logger.error('ai_connect_tool_failed');
    await record(c.env.DB, connection, now, { kind: 'read', result: 'error', summary: '途中で止まった', screen: null });
    return say('操作を完了できませんでした。少し待ってから、もう一度試してください', true);
  }
  if (answer.log) await record(c.env.DB, connection, now, { kind: name === 'prepare_input' ? 'input' : 'read', result: answer.ok ? 'ok' : 'refused', ...answer.log });
  return say(answer.data, !answer.ok);
}

/** ログインでつないだ AI からの呼び出し。鍵の接続の道具は、ここからは使えない。 */
export async function handleAiRpc(c: Context<Env>, token: string): Promise<Response> {
  const now = Date.now();
  const db = c.env.DB;
  const connection = await connectionForAccessToken(db, token, now);
  if (!connection) return unauthorized(c);
  if (Number(c.req.header('content-length') ?? 0) > MAX_BODY) return c.json({ error: 'body_too_large' }, 413);
  const raw = await c.req.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY) return c.json({ error: 'body_too_large' }, 413);
  const request = readRequest(raw);
  if (request === 'parse') return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
  if (request === 'invalid') return c.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } }, 400);
  if (!await withinLimit(db, connection, now)) {
    await record(db, connection, now, { kind: 'read', result: 'rate_limited', summary: '回数の上限', screen: null });
    c.header('Retry-After', '60');
    return c.json({ error: 'rate_limited' }, 429);
  }
  const finish = (result: unknown) => c.json({ jsonrpc: '2.0', id: request.id, result });
  if (request.method.startsWith('notifications/')) return c.body(null, 202);
  switch (request.method) {
    case 'initialize': {
      const asked = String(request.params.protocolVersion ?? '');
      return finish({ protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'musubo', version: '1.0.0' }, instructions: INSTRUCTIONS });
    }
    case 'ping': return finish({});
    case 'tools/list': return finish({ tools: AI_TOOLS });
    case 'tools/call': return finish(await callTool(c, connection, request.params, now));
    default: return c.json({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } });
  }
}
