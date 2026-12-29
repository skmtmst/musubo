import { Hono, type Context } from 'hono';
import { AI_SCREENS, aiInputIsPast, hasStaffAccess, jstDate, type AiScreen, type AiValues } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { buildOffsetListResponse, parseOffsetPaging } from '../lib/list-paging.js';
import { sensitiveStepUpSatisfied, stepUpRequiredResponse } from '../lib/step-up.js';
import { GapError, gapAccount, gapBody, gapVersion, gapWrite } from '../services/gap-common.js';
import { canAccessAllLineAccounts } from '../services/account-access.js';
import {
  approveConnection, availableScreens, claimInput, EXPIRY_DAYS, issuerUrl, openInput, readAuthorizeRequest, redirectBack, resourceUrl, settleInput,
  type AiInputRow, type AuthorizeRequest,
} from '../features/ai-connect/index.js';

/** ログインでつないだ AI の管理と、AI が用意した入力を開く口。 */
export const aiConnectManage = new Hono<Env>();
aiConnectManage.onError((error, c) => c.json(
  { success: false, error: error instanceof GapError ? error.code : 'ai_connect_unavailable' },
  error instanceof GapError ? error.status : 503,
));

async function managedAccount(c: Context<Env>): Promise<string> {
  const staff = c.get('staff');
  if (!['owner', 'admin'].includes(staff?.role) && staff?.hqRole !== 'operator') throw new GapError('forbidden', 403);
  return gapAccount(c);
}

interface ConnectionRow { id: string; name: string; status: string; expires_at: string; last_used_at: string | null; version: number; ready: number; account_id: string; account_name: string }
const CONNECTIONS = "SELECT c.id,c.name,CASE WHEN c.created_by='' THEN 'stopped' ELSE c.status END AS status,c.expires_at,c.last_used_at,c.version,c.access_hash IS NOT NULL ready,c.account_id,a.name account_name FROM ai_connections c JOIN line_accounts a ON a.id=c.account_id WHERE c.account_id=?";
const connectionView = (row: ConnectionRow) => ({
  id: row.id, name: row.name, accounts: [{ id: row.account_id, name: row.account_name }], expiresAt: row.expires_at, lastUsedAt: row.last_used_at, version: row.version,
  // 人が許可しただけでは、まだ使えない。AI の方が鍵を受け取って、初めてつながる。
  ready: row.ready === 1,
  status: row.status === 'active' && Date.parse(row.expires_at) <= Date.now() ? 'expired' : row.status,
});

aiConnectManage.get('/api/ai-connect/connections', async (c) => {
  const account = await managedAccount(c);
  const rows = await c.env.DB.prepare(`${CONNECTIONS} ORDER BY c.created_at DESC,c.id LIMIT 100`).bind(account).all<ConnectionRow>();
  return c.json({ success: true, data: rows.results.map(connectionView) });
});

aiConnectManage.post('/api/ai-connect/connections/:id/stop', async (c) => {
  const account = await managedAccount(c);
  const body = await gapBody(c);
  const version = gapVersion(body.expectedVersion);
  gapWrite(c, { admin: true, impersonation: true });
  if (c.get('impersonation') && (typeof body.reason !== 'string' || !body.reason.trim())) throw new GapError('reason_required');
  const id = c.req.param('id');
  const result = await c.env.DB.batch([
    c.env.DB.prepare("UPDATE ai_connections SET status='stopped',stopped_by=?,access_hash=NULL,refresh_hash=NULL,version=version+1 WHERE id=? AND account_id=? AND version=? AND status='active'").bind(c.get('staff').id, id, account, version),
    c.env.DB.prepare("INSERT INTO ai_connect_logs(id,connection_id,kind,result,summary,at) SELECT ?,?,'manage','ok','接続を止めた',? WHERE changes()=1").bind(crypto.randomUUID(), id, new Date().toISOString()),
  ]);
  const row = await c.env.DB.prepare(`${CONNECTIONS} AND c.id=?`).bind(account, id).first<ConnectionRow>();
  if (!row) throw new GapError('not_found', 404);
  if (!result[0]!.meta.changes) throw new GapError('version_conflict', 409);
  return c.json({ success: true, data: connectionView(row) });
});

const LOG_RESULTS = ['', 'ok', 'refused', 'error', 'rate_limited'];
/** したことの絞り込み。saved は、入力のうち人が保存した物。 */
const LOG_KINDS = ['', 'read', 'input', 'saved'];
/** 呼び出しの回数を数えるための行（call）は、記録の画面には出さない。 */
aiConnectManage.get('/api/ai-connect/logs', async (c) => {
  const account = await managedAccount(c);
  const paging = parseOffsetPaging({ offset: c.req.query('offset'), page: c.req.query('page'), limit: c.req.query('limit') }, { defaultLimit: 20, offsetPolicy: {} });
  const connection = c.req.query('connectionId') ?? null;
  const result = c.req.query('result') ?? '';
  const kind = c.req.query('kind') ?? '';
  const days = Number(c.req.query('days') ?? 7);
  if (!LOG_RESULTS.includes(result) || !LOG_KINDS.includes(kind) || !Number.isInteger(days) || days < 1 || days > 366) throw new GapError('invalid_filter');
  const where = "FROM ai_connect_logs l JOIN ai_connections c ON c.id=l.connection_id WHERE c.account_id=? AND l.kind<>'call' AND l.at>? AND (? IS NULL OR c.id=?) AND (?='' OR l.result=?) AND (?='' OR (l.result='ok' AND ((?='read' AND l.kind='read') OR (?='input' AND l.kind='input' AND l.saved_at IS NULL) OR (?='saved' AND l.kind='input' AND l.saved_at IS NOT NULL))))";
  const bindings = [account, new Date(Date.now() - days * 86_400_000).toISOString(), connection, connection, result, result, kind, kind, kind, kind];
  const [total, rows] = await Promise.all([
    c.env.DB.prepare(`SELECT count(*) n ${where}`).bind(...bindings).first<{ n: number }>(),
    c.env.DB.prepare(`SELECT l.*,c.name connection_name ${where} ORDER BY l.at DESC,l.id LIMIT ? OFFSET ?`).bind(...bindings, paging.limit, paging.offset)
      .all<{ id: string; at: string; connection_id: string; connection_name: string; kind: string; result: string; summary: string; saved_at: string | null }>(),
  ]);
  const items = rows.results.map((row) => ({ id: row.id, at: row.at, connectionId: row.connection_id, connectionName: row.connection_name, kind: row.kind, result: row.result, summary: row.summary, savedAt: row.saved_at }));
  return c.json({ success: true, data: buildOffsetListResponse({ items, total: total?.n ?? 0, paging, sort: [{ field: 'at', direction: 'desc' }, { field: 'id', direction: 'asc' }] }) });
});

function authorizeRequest(c: Context<Env>, read: (name: string) => string | undefined): AuthorizeRequest {
  const request = readAuthorizeRequest(read, resourceUrl(c));
  if (!request) throw new GapError('invalid_authorize_request');
  return request;
}

/** つなぐ前の画面に出す、アプリの名前と戻り先。断った時の戻り先も、ここで決めて渡す。 */
aiConnectManage.get('/api/ai-connect/request', (c) => {
  const request = authorizeRequest(c, (name) => c.req.query(name));
  c.header('Cache-Control', 'no-store');
  return c.json({ success: true, data: { app: request.target.app, host: request.target.host, desktop: request.target.desktop === true, denyUrl: redirectBack(request, issuerUrl(c), { error: 'access_denied' }) } });
});

aiConnectManage.post('/api/ai-connect/approve', async (c) => {
  const account = await managedAccount(c);
  gapWrite(c, { admin: true });
  if (c.get('staff').role !== 'owner') throw new GapError('owner_required', 403);
  const body = await gapBody(c);
  const days = Number(body.expiryDays ?? 90);
  if (!EXPIRY_DAYS.includes(days)) throw new GapError('invalid_connection');
  const request = authorizeRequest(c, (name) => typeof body[name] === 'string' ? body[name] as string : undefined);
  if (!await sensitiveStepUpSatisfied(c, 'mcp.connection')) return stepUpRequiredResponse(c, '接続の作成には本人確認が必要です');
  const code = await approveConnection(c.env.DB, { request, accountId: account, staffId: c.get('staff').id, days, now: Date.now() });
  c.header('Cache-Control', 'no-store');
  return c.json({ success: true, data: { redirectUrl: redirectBack(request, issuerUrl(c), { code }) } }, 201);
});

/** 入力は、店に入れて、その画面を変える権限がある人だけに見せる。無い・切れた・見せられないは区別しない。 */
async function findInput(c: Context<Env>, id: string): Promise<{ row: AiInputRow; screen: AiScreen; allowed: boolean }> {
  c.header('Cache-Control', 'no-store');
  const row = /^[a-f0-9]{64}$/.test(id) ? await openInput(c.env.DB, id, Date.now()) : null;
  const screen = AI_SCREENS.find((item) => item.key === row?.screen);
  const staff = c.get('staff');
  if (!row || !screen || !staff || !await canAccessAllLineAccounts(c.env.DB, staff, [row.account_id])) throw new GapError('ai_input_closed', 404);
  return { row, screen, allowed: hasStaffAccess(staff, screen.permissionKey) };
}

async function readableInput(c: Context<Env>, id: string): Promise<{ row: AiInputRow; screen: AiScreen; items: AiValues[] }> {
  const { row, screen, allowed } = await findInput(c, id);
  if (!allowed) throw new GapError('forbidden', 403);
  if (!(await availableScreens(c.env.DB, row.account_id)).includes(screen)) throw new GapError('ai_input_closed', 404);
  const items = JSON.parse(row.items_json) as AiValues[];
  if (items.slice(row.saved_count).some((item) => aiInputIsPast(screen, item, jstDate()))) throw new GapError('ai_input_closed', 404);
  return { row, screen, items };
}

async function inputId(c: Context<Env>): Promise<{ id: string; body: Record<string, unknown> }> {
  const body = await gapBody(c);
  return { id: typeof body.id === 'string' ? body.id : '', body };
}

/** リンクの文字列は、URL や記録に残らないよう本文で受ける。 */
aiConnectManage.post('/api/ai-inputs/open', async (c) => {
  const { id } = await inputId(c);
  const found = await findInput(c, id);
  // 画面の権限が無い人には、画面の名前だけを返す。開いた先で、いつもの「権限がありません」を見せる。
  if (!found.allowed) return c.json({ success: true, data: { screen: found.screen.key, accountId: found.row.account_id, allowed: false } });
  const { row, screen, items } = await readableInput(c, id);
  return c.json({ success: true, data: { screen: screen.key, accountId: row.account_id, allowed: true, items, next: row.saved_count } });
});

aiConnectManage.post('/api/ai-inputs/claim', async (c) => {
  gapWrite(c);
  const { id, body } = await inputId(c);
  const { row } = await readableInput(c, id);
  const result = await claimInput(c.env.DB, row, gapVersion(body.index), Date.now());
  if ('refused' in result) throw new GapError(`ai_input_${result.refused}`, 409);
  return c.json({ success: true, data: { claim: result.claim } });
});

aiConnectManage.post('/api/ai-inputs/settle', async (c) => {
  gapWrite(c);
  const { id, body } = await inputId(c);
  const { row } = await readableInput(c, id);
  if (typeof body.claim !== 'string' || typeof body.saved !== 'boolean' || !await settleInput(c.env.DB, row, body.claim, body.saved, Date.now())) throw new GapError('ai_input_saved', 409);
  return c.json({ success: true, data: { next: row.saved_count + (body.saved ? 1 : 0), total: row.item_count } });
});
