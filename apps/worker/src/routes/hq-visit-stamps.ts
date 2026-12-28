import { Hono, type Context } from 'hono';
import type { VisitStampGroupCardInput, VisitStampStoreRules } from '@line-crm/shared';
import { getStaffById } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { UnexpectedRouteError } from '../lib/unhandled-error.js';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { getVisibleLineAccountScope } from '../services/account-access.js';
import { dbFor } from '../services/db-router.js';
import { requireHqMediaAuthority } from '../services/hq-media-authority.js';
import { readGroupCard, readStoreGroupCard, saveGroupCard, saveStoreRules } from '../services/visit-stamp-group.js';
import { groupCandidates, groupCardStats, groupCardSummaries } from '../services/visit-stamp-group-stats.js';
import { requireStampPublication } from '../services/visit-stamp-api-contract.js';
import { StampError, stampId } from '../services/visit-stamps.js';
import { requireRole } from '../middleware/role-guard.js';
import { account, backgroundImage, body } from './visit-stamps.js';

/** 統括の共通の来店スタンプと、共通カードを使う店の口。 */
export const groupVisitStamps = new Hono<Env>();
const HQ = '/api/hq/visit-stamps/*', STORE = '/api/visit-stamps/group-card';

groupVisitStamps.onError((e, c) => {
  if (!(e instanceof StampError)) throw new UnexpectedRouteError(c, { success: false, error: 'スタンプの処理を確認できません' });
  return inputError(c, { success: false, ...((e.status === 400 || e.status === 422) ? { fields: e.fields } : {}), error: e.message }, e.status);
});
for (const path of [HQ, STORE]) groupVisitStamps.use(path, async (c, next) => { c.header('Cache-Control', 'private, no-store'); await next(); });
groupVisitStamps.use(HQ, requireHqMediaAuthority);
// 統括の担当者には出さない。オーナーと管理者だけ。
groupVisitStamps.use(HQ, requireRole('owner', 'admin'));

const tenant = (c: Context<Env>) => { const id = c.get('staff')?.tenantId; if (!id) throw new StampError('ログインが必要です', 401); return id; };
async function save(c: Context<Env>, id?: string) {
  const input = await body(c) as unknown as VisitStampGroupCardInput;
  if (!Array.isArray(input.stores)) throw new StampError('店を選んでください', 400, ['stores']);
  await backgroundImage(c, input);
  requireStampPublication(c.env.VISIT_STAMP_MILESTONE_ENABLED, c.req.header('X-Visit-Stamp-Contract'));
  const joined = id ? (await readGroupCard(dbFor(c.env), tenant(c), stampId(id))).stores.map(store => store.accountId) : [];
  const visible = [...(await getVisibleLineAccountScope(dbFor(c.env), c.get('staff'))).ids, ...joined];
  if (input.stores.some(store => !visible.includes(store?.accountId))) throw new StampError('指定した店舗は使えません', 403);
  return saveGroupCard(dbFor(c.env), tenant(c), input, id);
}

groupVisitStamps.get('/api/hq/visit-stamps/cards', async c => c.json({ success: true, data: await groupCardSummaries(dbFor(c.env), tenant(c), c.req.query('month') ?? '') }));
groupVisitStamps.get('/api/hq/visit-stamps/cards/:id', async c => c.json({ success: true, data: await readGroupCard(dbFor(c.env), tenant(c), stampId(c.req.param('id'))) }));
groupVisitStamps.post('/api/hq/visit-stamps/cards', inputJsonBoundary(), async c => c.json({ success: true, data: await save(c) }, 201));
groupVisitStamps.put('/api/hq/visit-stamps/cards/:id', inputJsonBoundary(), async c => c.json({ success: true, data: await save(c, c.req.param('id')) }));
groupVisitStamps.get('/api/hq/visit-stamps/cards/:id/stats', async c => {
  const card = await readGroupCard(dbFor(c.env), tenant(c), stampId(c.req.param('id')));
  return c.json({ success: true, data: await groupCardStats(dbFor(c.env), card.id, card.stores.map(store => store.accountId), c.req.query('month') ?? '') });
});

groupVisitStamps.get('/api/hq/visit-stamps/stores', async c => c.json({ success: true, data: await groupCandidates(dbFor(c.env), tenant(c), (await getVisibleLineAccountScope(dbFor(c.env), c.get('staff'))).ids) }));

groupVisitStamps.use(STORE, requireRole('owner', 'admin', 'staff'));
groupVisitStamps.get(STORE, async c => {
  const accountId = await account(c, c.req.query('accountId'));
  return c.json({ success: true, data: await readStoreGroupCard(dbFor(c.env), tenant(c), accountId) });
});
groupVisitStamps.put(STORE, requireRole('owner', 'admin'), inputJsonBoundary(), async c => {
  const staff = c.get('staff'), member = await getStaffById(c.env.DB, staff.id);
  if (staff.readOnly || member?.access_level === 'read_only') throw new StampError('閲覧のみの権限です', 403);
  const input = await body(c), accountId = await account(c, input.accountId);
  if (!input.rules || typeof input.rules !== 'object' || !Number.isSafeInteger(input.expectedVersion)) throw new StampError('店の決まりを確認してください', 400, ['rules', 'expectedVersion']);
  return c.json({ success: true, data: await saveStoreRules(dbFor(c.env), tenant(c), accountId, input.rules as VisitStampStoreRules, input.expectedVersion as number) });
});
