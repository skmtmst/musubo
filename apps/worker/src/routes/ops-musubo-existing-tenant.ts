import { Hono, type Context } from 'hono';
import {
  getMusuboPricingCondition, musuboPricingConditionDefinition, planExistingTenantMusuboSwitch,
  recordPlatformAudit, switchExistingTenantToMusubo,
  type MusuboExistingTenantSwitchPlan, type MusuboExistingTenantSwitchRefusal, type MusuboPricingConditionRecord,
} from '@line-crm/db';
import { applyMusuboConditionAtApproval, jstDate, type AppliedMusuboCondition } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { requirePlatformAdmin, requirePlatformAdminWrite } from '../middleware/platform-admin.js';
import { inputJsonBoundary } from '../lib/input-errors.js';
import { dbFor } from '../services/db-router.js';
import { clientIp } from '../services/admin-session.js';

/**
 * 運営だけが使う、今ある統括を新料金へ移す入口。
 * GET は下見（何も書かない）、POST は下見で確かめた LINE の一覧と同じときだけ書き込む。
 * 決済サービスの契約はここでは作らない。カード登録と契約は通常の流れが受け持つ。
 */
export const opsMusuboExistingTenant = new Hono<Env>();
const PATH = '/api/ops/tenants/:tenantId/musubo-pricing-switch';
opsMusuboExistingTenant.use(PATH, requirePlatformAdmin());

const REFUSALS: Record<MusuboExistingTenantSwitchRefusal, { status: 404 | 409; error: string }> = {
  tenant_missing: { status: 404, error: '統括が見つかりません' },
  already_switched: { status: 409, error: 'この統括はすでに新料金の契約です' },
  legacy_subscription: { status: 409, error: '以前のプランの契約が残っています。先に終了してください' },
  no_active_line: { status: 409, error: '稼働中のLINEアカウントがありません' },
  needs_individual_quote: { status: 409, error: 'LINEアカウントが11個以上のため、個別見積もりが必要です' },
  changed: { status: 409, error: '稼働中のLINEアカウントが変わりました。下見からやり直してください' },
};

/** 省略時は通常の条件。申込の承認と同じ決まりで、その日の条件をこの統括の契約内容として写す。 */
async function snapshotFor(db: D1Database, conditionId: string | null, tenantId: string): Promise<AppliedMusuboCondition | null> {
  const tenant = await db.prepare(`SELECT name FROM tenants WHERE id=?`).bind(tenantId).first<{ name: string }>();
  if (!tenant) return null;
  const row = conditionId === null
    ? await db.prepare(`SELECT * FROM musubo_pricing_conditions WHERE condition_key='normal' AND status='active'`)
      .first<MusuboPricingConditionRecord>()
    : await getMusuboPricingCondition(db, conditionId);
  const today = jstDate();
  if (!row || row.status !== 'active' || (row.valid_from && today < row.valid_from)
    || (row.valid_until && today > row.valid_until)) return null;
  try {
    return applyMusuboConditionAtApproval(musuboPricingConditionDefinition(row), { companyName: tenant.name, approvedAt: today });
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function publicPlan(plan: MusuboExistingTenantSwitchPlan, snapshot: AppliedMusuboCondition) {
  return {
    tenantId: plan.tenantId, tenantName: plan.tenantName, interval: plan.interval,
    condition: { id: snapshot.sourceConditionId, version: snapshot.sourceVersion, name: snapshot.internalName,
      trialPeriod: snapshot.trialPeriod, lineBasicDiscountPercent: snapshot.lineBasicDiscountPercent },
    lines: plan.lines, friendCountExcludingBlocked: plan.friendCountExcludingBlocked,
    activationDate: plan.activationDate, trialLastFreeDate: plan.trialLastFreeDate,
    firstChargeDate: plan.firstChargeDate, price: plan.price, carriedOver: plan.carriedOver,
  };
}

function interval(value: unknown): 'month' | 'year' | null {
  return value === 'month' || value === 'year' ? value : null;
}

function refuse(c: Context<Env>, reason: MusuboExistingTenantSwitchRefusal) {
  const refusal = REFUSALS[reason];
  return c.json({ success: false, error: refusal.error, reason }, refusal.status);
}

opsMusuboExistingTenant.get(PATH, async (c) => {
  const chosen = interval(c.req.query('interval') ?? 'month');
  if (!chosen) return c.json({ success: false, error: '支払いの周期を確認してください' }, 400);
  const db = dbFor(c.env);
  const tenantId = c.req.param('tenantId');
  const snapshot = await snapshotFor(db, c.req.query('conditionId') || null, tenantId);
  if (!snapshot) return c.json({ success: false, error: '使える利用条件が見つかりません' }, 409);
  const result = await planExistingTenantMusuboSwitch(db, { tenantId, snapshot, interval: chosen });
  if (!result.ok) return refuse(c, result.reason);
  return c.json({ success: true, data: publicPlan(result.plan, snapshot) });
});

opsMusuboExistingTenant.post(PATH, requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const body = await c.req.json<unknown>().catch(() => null);
  const raw = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
  const chosen = interval(raw?.interval);
  const ids = raw?.expectedLineIds;
  const carried = raw?.expectedCarriedOverLineIds ?? [];
  const conditionId = raw?.conditionId ?? null;
  if (!chosen || !Array.isArray(ids) || ids.length === 0 || ids.length > 10
    || !ids.every((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 100)
    || new Set(ids).size !== ids.length
    || !Array.isArray(carried) || !carried.every((id): id is string => typeof id === 'string' && ids.includes(id))
    || new Set(carried).size !== carried.length
    || (conditionId !== null && (typeof conditionId !== 'string' || conditionId.length === 0 || conditionId.length > 100))) {
    return c.json({ success: false, error: '下見の内容を確認してください' }, 400);
  }
  const db = dbFor(c.env);
  const tenantId = c.req.param('tenantId');
  const snapshot = await snapshotFor(db, conditionId as string | null, tenantId);
  if (!snapshot) return c.json({ success: false, error: '使える利用条件が見つかりません' }, 409);
  const result = await switchExistingTenantToMusubo(db, { tenantId, snapshot, interval: chosen, expectedLineIds: ids, expectedCarriedOverLineIds: carried as string[] });
  if (!result.ok) return refuse(c, result.reason);
  const staff = c.get('staff');
  await recordPlatformAudit(db, {
    staffId: staff.id, staffName: staff.name, tenantId: result.plan.tenantId, tenantName: result.plan.tenantName,
    action: 'tenant.musubo_pricing.switch',
    detail: { conditionId: snapshot.sourceConditionId, conditionVersion: snapshot.sourceVersion,
      interval: chosen, lineCount: result.plan.lines.length, firstChargeDate: result.plan.firstChargeDate,
      carriedOverLineCount: result.plan.carriedOver.length },
    ip: clientIp(c), visibleToTenant: true,
  });
  return c.json({ success: true, data: publicPlan(result.plan, snapshot) }, 201);
});
