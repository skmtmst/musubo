import {
  DEFAULT_TENANT_ID, musuboPrice, musuboTrialDates,
  type AppliedMusuboCondition, type MusuboPriceBreakdown,
} from '@line-crm/shared';
import { jstNow } from './utils.js';
import { liveCustomerCondition } from './deleted-customer.js';

/** Up to this many LINE accounts can be priced by the ordinary schedule. More needs an individual quote. */
const ORDINARY_LINE_LIMIT = 10;

export interface MusuboExistingTenantLine {
  id: string;
  name: string;
  /** Followers that have not blocked the account (friends.is_following = 1). */
  friendCountExcludingBlocked: number;
}

export interface MusuboExistingTenantSwitchPlan {
  tenantId: string;
  tenantName: string;
  interval: 'month' | 'year';
  /** Active LINE accounts that will each receive a usage row. */
  lines: MusuboExistingTenantLine[];
  friendCountExcludingBlocked: number;
  /** JST calendar date on which the free period starts (the day the switch is applied). */
  activationDate: string;
  trialLastFreeDate: string;
  firstChargeDate: string;
  price: MusuboPriceBreakdown;
  /**
   * LINE usage rows left over from an earlier contract (usually another tenant the LINE
   * belonged to before it moved here). The switch replaces them with this tenant's rows.
   */
  carriedOver: MusuboExistingTenantCarriedOverUsage[];
}

export interface MusuboExistingTenantCarriedOverUsage {
  lineId: string;
  lineName: string;
  fromTenantId: string;
  status: string;
}

export type MusuboExistingTenantSwitchRefusal =
  /** The tenant row does not exist. */
  | 'tenant_missing'
  /** The tenant already has a new-pricing contract row. Nothing is written twice. */
  | 'already_switched'
  /** A legacy Stripe subscription is still attached. It must be ended first. */
  | 'legacy_subscription'
  /** There is no active LINE account to start the free period with. */
  | 'no_active_line'
  /** More than ten LINE accounts need an individual quote. */
  | 'needs_individual_quote'
  /** The active LINE accounts changed between the preview and the apply. */
  | 'changed';

export type MusuboExistingTenantSwitchResult =
  | { ok: true; plan: MusuboExistingTenantSwitchPlan }
  | { ok: false; reason: MusuboExistingTenantSwitchRefusal };

interface SwitchInput {
  tenantId: string;
  snapshot: AppliedMusuboCondition;
  interval: 'month' | 'year';
  now?: string;
}

function validSnapshot(snapshot: AppliedMusuboCondition): void {
  if (!snapshot.trialPeriod || !Number.isSafeInteger(snapshot.trialPeriod.value)
    || snapshot.trialPeriod.value < 1 || !snapshot.schedule) {
    throw new RangeError('Invalid pricing snapshot');
  }
}

/**
 * Read-only preview of moving an existing tenant onto the new pricing.
 * It reports exactly what `switchExistingTenantToMusubo` would write.
 */
export async function planExistingTenantMusuboSwitch(
  db: D1Database,
  input: SwitchInput,
): Promise<MusuboExistingTenantSwitchResult> {
  validSnapshot(input.snapshot);
  if (input.interval !== 'month' && input.interval !== 'year') throw new RangeError('Invalid interval');
  const tenant = await db.prepare(`SELECT id,name,stripe_subscription_id FROM tenants WHERE id=?`)
    .bind(input.tenantId).first<{ id: string; name: string; stripe_subscription_id: string | null }>();
  if (!tenant) return { ok: false, reason: 'tenant_missing' };
  const existing = await db.prepare(`SELECT tenant_id FROM musubo_tenant_billing WHERE tenant_id=?`)
    .bind(input.tenantId).first<{ tenant_id: string }>();
  if (existing) return { ok: false, reason: 'already_switched' };
  if (tenant.stripe_subscription_id) return { ok: false, reason: 'legacy_subscription' };
  const rows = await db.prepare(`SELECT a.id,a.name,
      (SELECT COUNT(*) FROM friends f WHERE f.line_account_id=a.id AND f.is_following=1 AND ${liveCustomerCondition('f')}) AS friends
    FROM line_accounts a
    WHERE COALESCE(a.tenant_id,?)=? AND a.is_active=1 AND a.archived_at IS NULL
    ORDER BY a.created_at,a.id`)
    .bind(DEFAULT_TENANT_ID, input.tenantId).all<{ id: string; name: string; friends: number }>();
  const lines = (rows.results ?? []).map((row): MusuboExistingTenantLine => ({
    id: row.id, name: row.name, friendCountExcludingBlocked: Number(row.friends ?? 0),
  }));
  if (lines.length === 0) return { ok: false, reason: 'no_active_line' };
  if (lines.length > ORDINARY_LINE_LIMIT) return { ok: false, reason: 'needs_individual_quote' };
  const leftover = await db.prepare(`SELECT u.line_account_id,u.tenant_id,u.status
      FROM musubo_line_usage u
      WHERE u.line_account_id IN (SELECT j.value FROM json_each(?) j)
      ORDER BY u.line_account_id`)
    .bind(JSON.stringify(lines.map((line) => line.id)))
    .all<{ line_account_id: string; tenant_id: string; status: string }>();
  const names = new Map(lines.map((line) => [line.id, line.name]));
  const carriedOver = (leftover.results ?? []).map((row): MusuboExistingTenantCarriedOverUsage => ({
    lineId: row.line_account_id, lineName: names.get(row.line_account_id) ?? row.line_account_id,
    fromTenantId: row.tenant_id, status: row.status,
  }));
  const now = input.now ?? jstNow();
  const dates = musuboTrialDates(now.slice(0, 10), input.snapshot.trialPeriod);
  const friendCountExcludingBlocked = lines.reduce((sum, line) => sum + line.friendCountExcludingBlocked, 0);
  const price = musuboPrice({
    lineCount: lines.length,
    friendCountExcludingBlocked,
    // One Google Business + Instagram set per LINE is included, the same as the signup flow.
    linkedAccountsByLine: lines.map(() => ({ googleBusiness: 1, instagram: 1 })),
    interval: input.interval,
    lineBasicDiscountPercent: input.snapshot.lineBasicDiscountPercent,
    schedule: input.snapshot.schedule,
  });
  return { ok: true, plan: {
    tenantId: tenant.id, tenantName: tenant.name, interval: input.interval, lines,
    friendCountExcludingBlocked, activationDate: dates.activationDate,
    trialLastFreeDate: dates.lastFreeDate, firstChargeDate: dates.firstChargeDate, price, carriedOver,
  } };
}

/**
 * Move an existing tenant onto the new pricing in one batch:
 * one contract row that starts the free period now, and one usage row per active LINE.
 * Stripe is not touched here. The ordinary card and contract flows create the subscription.
 *
 * `expectedLineIds` must be the LINE ids shown in the preview, and `expectedCarriedOverLineIds`
 * the LINE ids whose leftover usage rows it showed. If the active accounts
 * changed in between, nothing is written.
 */
export async function switchExistingTenantToMusubo(
  db: D1Database,
  input: SwitchInput & {
    expectedLineIds: readonly string[];
    /** LINE ids whose leftover usage rows the preview showed. Anything else found now is refused as changed. */
    expectedCarriedOverLineIds?: readonly string[];
  },
): Promise<MusuboExistingTenantSwitchResult> {
  const now = input.now ?? jstNow();
  const planned = await planExistingTenantMusuboSwitch(db, { ...input, now });
  if (!planned.ok) return planned;
  const { plan } = planned;
  const expected = [...input.expectedLineIds].sort();
  const actual = plan.lines.map((line) => line.id).sort();
  if (expected.length !== actual.length || expected.some((id, index) => id !== actual[index])) {
    return { ok: false, reason: 'changed' };
  }
  const expectedCarried = [...(input.expectedCarriedOverLineIds ?? [])].sort();
  const actualCarried = plan.carriedOver.map((row) => row.lineId).sort();
  if (expectedCarried.length !== actualCarried.length || expectedCarried.some((id, index) => id !== actualCarried[index])) {
    return { ok: false, reason: 'changed' };
  }
  const measuredOn = now.slice(0, 10);
  const selectionJson = JSON.stringify({
    selection: {
      lineCount: plan.lines.length,
      friendCountExcludingBlocked: plan.friendCountExcludingBlocked,
      googleBusinessCount: 1, instagramCount: 1, interval: plan.interval,
    },
    price: plan.price,
    conditionId: input.snapshot.sourceConditionId,
    conditionVersion: input.snapshot.sourceVersion,
    source: 'existing_tenant_switch',
  });
  const linesJson = JSON.stringify(plan.lines.map((line) => ({
    id: line.id, friends: line.friendCountExcludingBlocked,
  })));
  const results = await db.batch([
    // The contract row is written only while the tenant has no contract, no legacy
    // subscription, and exactly the previewed set of active LINE accounts.
    db.prepare(`INSERT INTO musubo_tenant_billing
      (tenant_id,pricing_snapshot_json,pricing_selection_json,pricing_consented_at,billing_interval,
       status,first_line_activated_at,trial_last_free_date,first_charge_date,created_at,updated_at)
      SELECT t.id,?,?,?,?,'trialing',?,?,?,?,?
      FROM tenants t
      WHERE t.id=? AND t.stripe_subscription_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing b WHERE b.tenant_id=t.id)
        AND (SELECT COUNT(*) FROM line_accounts a
          WHERE COALESCE(a.tenant_id,?)=t.id AND a.is_active=1 AND a.archived_at IS NULL)=?
        AND NOT EXISTS (SELECT 1 FROM line_accounts a
          WHERE COALESCE(a.tenant_id,?)=t.id AND a.is_active=1 AND a.archived_at IS NULL
            AND a.id NOT IN (SELECT json_extract(j.value,'$.id') FROM json_each(?) j))`)
      .bind(JSON.stringify(input.snapshot), selectionJson, now, plan.interval,
        now, plan.trialLastFreeDate, plan.firstChargeDate, now, now,
        plan.tenantId, DEFAULT_TENANT_ID, plan.lines.length, DEFAULT_TENANT_ID, linesJson),
    db.prepare(`INSERT INTO musubo_line_usage
      (line_account_id,tenant_id,status,activated_at,friend_count_excluding_blocked,friend_count_measured_on,updated_at)
      SELECT json_extract(j.value,'$.id'),?,'active',?,json_extract(j.value,'$.friends'),?,?
      FROM json_each(?) j WHERE changes()=1
      -- A row left from an earlier contract is replaced by this tenant's row (shown as carriedOver in the preview).
      ON CONFLICT(line_account_id) DO UPDATE SET
        tenant_id=excluded.tenant_id,status='active',activated_at=excluded.activated_at,ended_at=NULL,
        google_business_count=0,instagram_count=0,
        friend_count_excluding_blocked=excluded.friend_count_excluding_blocked,
        friend_count_measured_on=excluded.friend_count_measured_on,
        billed_linked_slots=0,linked_slots_reduction_at=NULL,contracted_linked_slots=1,
        updated_at=excluded.updated_at`)
      .bind(plan.tenantId, now, measuredOn, now, linesJson),
    // Same marker the signup flow uses: the legacy plan columns no longer decide the state.
    // A tenant whose data was purged comes back as a live contract: clear the purge schedule and the purged mark,
    // or the purge of a tenant sharing rows with it treats it as gone and removes those rows.
    db.prepare(`UPDATE tenants SET plan_key='musubo',plan_status='exempt',trial_ends_at=NULL,
        retention_anchor_at=NULL,purge_requested_at=NULL,data_purged_at=NULL,
        plan_updated_at=?,updated_at=?
      WHERE id=? AND EXISTS (SELECT 1 FROM musubo_tenant_billing b
        WHERE b.tenant_id=tenants.id AND b.created_at=? AND b.first_line_activated_at=?)`)
      .bind(now, now, plan.tenantId, now, now),
  ]);
  if ((results[0]?.meta?.changes ?? 0) !== 1) return { ok: false, reason: 'changed' };
  if ((results[1]?.meta?.changes ?? 0) !== plan.lines.length) {
    throw new Error('LINE usage rows were not written with the contract');
  }
  return { ok: true, plan };
}
