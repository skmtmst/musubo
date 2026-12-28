import { jstNow } from './utils.js';
import {
  addMonths, buildRewardMonths, jstMonthOf, latestEffective, lineAdditionPrepaid, monthEnd, openRewardMonth, paymentReward, refundedShare, rewardTermFor,
  type PrepaidPart, type RewardBase, type RewardEntry, type RewardMonth, type RewardPayout, type RewardTerm, type RewardTermRow,
} from './agency-reward-rules.js';

export interface Agency {
  id: string; name: string; contact_name: string; email: string; status: 'active' | 'stopped'; link_code: string;
  staff_id: string | null; invite_token_hash: string | null; invite_expires_at: string | null; invite_accepted_at: string | null;
  created_by: string; created_at: string; updated_at: string;
}
/** 二段階認証まで終わって初めて「利用中」。それまでは招待中のまま。 */
export type AgencyState = 'invited' | 'active' | 'stopped';
export type AgencyWithState = Agency & { state: AgencyState };

const SELECT_AGENCY = `SELECT a.*, CASE WHEN a.status = 'stopped' THEN 'stopped'
  WHEN a.invite_accepted_at IS NOT NULL AND s.is_active = 1 AND s.totp_enabled_at IS NOT NULL THEN 'active' ELSE 'invited' END AS state
  FROM agencies a LEFT JOIN staff_members s ON s.id = a.staff_id`;

export async function listAgencies(db: D1Database): Promise<AgencyWithState[]> {
  return (await db.prepare(`${SELECT_AGENCY} ORDER BY a.created_at ASC, a.id ASC`).all<AgencyWithState>()).results ?? [];
}
export const getAgency = (db: D1Database, id: string) => db.prepare(`${SELECT_AGENCY} WHERE a.id = ?`).bind(id).first<AgencyWithState>();
export const getAgencyByStaffId = (db: D1Database, staffId: string) =>
  db.prepare(`${SELECT_AGENCY} WHERE a.staff_id = ?`).bind(staffId).first<AgencyWithState>();
export const getAgencyByInvite = (db: D1Database, tokenHash: string) =>
  db.prepare(`${SELECT_AGENCY} WHERE a.invite_token_hash = ?`).bind(tokenHash).first<AgencyWithState>();
export const getAgencyByEmail = (db: D1Database, email: string) =>
  db.prepare(`${SELECT_AGENCY} WHERE lower(a.email) = lower(?)`).bind(email).first<AgencyWithState>();
/** 申し込みの画面が使う。停止中・作り直す前のリンクは見つからない。 */
export const getAgencyByLinkCode = (db: D1Database, code: string) =>
  db.prepare(`SELECT id, name FROM agencies WHERE link_code = ? AND status = 'active'`).bind(code).first<{ id: string; name: string }>();

/** 偏りの無い、ランダムな数字10けた。 */
export function newAgencyLinkCode(): string {
  let code = '';
  while (code.length < 10) {
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
      if (byte < 250 && code.length < 10) code += String(byte % 10);
    }
  }
  return code;
}

export async function createAgency(db: D1Database, input: {
  name: string; contactName: string; email: string; staffId: string; inviteTokenHash: string; inviteExpiresAt: string; createdBy: string;
}): Promise<string> {
  const id = crypto.randomUUID();
  const now = jstNow();
  await db.prepare(`INSERT INTO agencies (id, name, contact_name, email, link_code, staff_id, invite_token_hash, invite_expires_at, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, input.name, input.contactName, input.email, newAgencyLinkCode(), input.staffId, input.inviteTokenHash, input.inviteExpiresAt, input.createdBy, now, now).run();
  return id;
}

export async function updateAgencyInfo(db: D1Database, id: string, input: { name: string; contactName: string }): Promise<void> {
  await db.prepare('UPDATE agencies SET name = ?, contact_name = ?, updated_at = ? WHERE id = ?').bind(input.name, input.contactName, jstNow(), id).run();
}
export async function setAgencyStatus(db: D1Database, id: string, status: Agency['status']): Promise<void> {
  await db.prepare('UPDATE agencies SET status = ?, updated_at = ? WHERE id = ?').bind(status, jstNow(), id).run();
}
export async function renewAgencyLink(db: D1Database, id: string): Promise<string> {
  const code = newAgencyLinkCode();
  await db.prepare('UPDATE agencies SET link_code = ?, updated_at = ? WHERE id = ?').bind(code, jstNow(), id).run();
  return code;
}
/** 招待を出し直す。前の招待のリンクは使えなくなる。 */
export async function setAgencyInvite(db: D1Database, id: string, input: { tokenHash: string; expiresAt: string; email: string; staffId: string }): Promise<void> {
  await db.prepare(`UPDATE agencies SET invite_token_hash = ?, invite_expires_at = ?, invite_accepted_at = NULL, email = ?, staff_id = ?, updated_at = ? WHERE id = ?`)
    .bind(input.tokenHash, input.expiresAt, input.email, input.staffId, jstNow(), id).run();
}
/** 同時に2回押されても、進めるのは1回だけ。 */
export async function acceptAgencyInvite(db: D1Database, id: string, tokenHash: string): Promise<boolean> {
  const result = await db.prepare(`UPDATE agencies SET invite_accepted_at = ?, updated_at = ?
    WHERE id = ? AND invite_token_hash = ? AND invite_accepted_at IS NULL`).bind(jstNow(), jstNow(), id, tokenHash).run();
  return (result.meta?.changes ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// 報酬の条件
// ---------------------------------------------------------------------------

export type AgencyRewardTermRecord = RewardTermRow & { id: string; reason: string; created_by_name: string };

export async function listAgencyRewardTerms(db: D1Database): Promise<AgencyRewardTermRecord[]> {
  return (await db.prepare('SELECT * FROM agency_reward_terms ORDER BY created_at ASC, rowid ASC').all<AgencyRewardTermRecord>()).results ?? [];
}

/** 条件は次の月から変わる。まだ割合が決まっていない時だけ、今月から使う。 */
export async function addAgencyRewardTerm(db: D1Database, input: {
  agencyId: string | null; term: RewardTerm | null; reason: string; staffId: string; staffName: string; now: Date;
}): Promise<string> {
  const month = jstMonthOf(input.now);
  const rows = await listAgencyRewardTerms(db);
  const undecided = input.agencyId === null ? !latestEffective(rows.filter((row) => row.agency_id === null), month)
    : rewardTermFor(rows, input.agencyId, month) === null;
  const effective = undecided ? month : addMonths(month, 1);
  await db.prepare(`INSERT INTO agency_reward_terms
    (id, agency_id, uses_standard, rate_permille, base, months, effective_month, reason, created_by, created_by_name, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), input.agencyId, input.term ? 0 : 1, input.term?.ratePermille ?? null, input.term?.base ?? 'basic',
      input.term?.months ?? null, effective, input.reason, input.staffId, input.staffName, jstNow()).run();
  return effective;
}

// ---------------------------------------------------------------------------
// 契約先と代理店のつながり
// ---------------------------------------------------------------------------

type TenantAgencyRow = { tenant_id: string; agency_id: string | null; effective_month: string; created_at: string };

/** 申込の時の代理店を最初の行、運営の付け替えをその後の行として読む。 */
async function tenantAgencyRows(db: D1Database, tenantId?: string): Promise<TenantAgencyRow[]> {
  const only = tenantId ? ' AND tenant_id = ?' : '';
  const statement = db.prepare(`SELECT tenant_id, agency_id, '0000-01' AS effective_month, created_at FROM registration_applications
      WHERE tenant_id IS NOT NULL AND agency_id IS NOT NULL${only}
    UNION ALL SELECT tenant_id, agency_id, effective_month, created_at FROM tenant_agency_assignments WHERE 1 = 1${only}`);
  return (await (tenantId ? statement.bind(tenantId, tenantId) : statement).all<TenantAgencyRow>()).results ?? [];
}

/** 契約先の詳細に出す代理店。次の月からの付け替えも、もう反映して見せる。 */
export async function getTenantAgency(db: D1Database, tenantId: string): Promise<{ id: string; name: string } | null> {
  const row = latestEffective(await tenantAgencyRows(db, tenantId), '9999-12');
  return row?.agency_id ? db.prepare('SELECT id, name FROM agencies WHERE id = ?').bind(row.agency_id).first<{ id: string; name: string }>() : null;
}

export async function assignTenantAgency(db: D1Database, input: {
  tenantId: string; agencyId: string | null; reason: string; staffId: string; now: Date;
}): Promise<string> {
  const effective = addMonths(jstMonthOf(input.now), 1);
  await db.prepare(`INSERT INTO tenant_agency_assignments (id, tenant_id, agency_id, effective_month, reason, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), input.tenantId, input.agencyId, effective, input.reason, input.staffId, jstNow()).run();
  return effective;
}

// ---------------------------------------------------------------------------
// 報酬の明細
// ---------------------------------------------------------------------------

type InvoiceRow = {
  id: string; tenant_id: string; company_name: string; amount_paid: number; amount_refunded: number;
  interval: 'month' | 'year' | null; paid_at: string; first_paid_at: string;
  is_options_contract: number; headquarters_yen: number | null; addition_kind: 'line' | 'linked_slot' | null; addition_price: string | null;
  entry_agency_id: string | null; entry_gross: number | null; entry_base: number | null; entry_reward: number | null;
  entry_rate: number | null; entry_company: string | null; entry_paid_month: string | null;
  refunded_done: number; refunded_base: number; refunded_reward: number;
};

const INVOICES_WITHOUT_ENTRY = `
  SELECT bi.id, bi.tenant_id, t.name AS company_name, bi.amount_paid, bi.amount_refunded, bi.interval, bi.paid_at,
    CASE WHEN tb.options_subscription_id IS NOT NULL AND bi.subscription_id = tb.options_subscription_id THEN 1 ELSE 0 END AS is_options_contract,
    (SELECT h.headquarters_yen FROM musubo_headquarters_charges h WHERE h.tenant_id = bi.tenant_id AND julianday(h.created_at) <= julianday(bi.created_at)
      ORDER BY julianday(h.created_at) DESC, h.rowid DESC LIMIT 1) AS headquarters_yen,
    pa.kind AS addition_kind, pa.price_snapshot_json AS addition_price,
    (SELECT f.paid_at FROM billing_invoices f WHERE f.tenant_id = bi.tenant_id AND f.paid_at IS NOT NULL AND f.amount_paid > 0
      ORDER BY julianday(f.paid_at) ASC LIMIT 1) AS first_paid_at,
    pe.agency_id AS entry_agency_id, pe.gross_yen AS entry_gross, pe.base_yen AS entry_base, pe.reward_yen AS entry_reward,
    pe.rate_permille AS entry_rate, pe.company_name AS entry_company, pe.paid_month AS entry_paid_month,
    COALESCE((SELECT MAX(r.refunded_total_yen) FROM agency_reward_entries r WHERE r.invoice_id = bi.id AND r.kind = 'refund'), 0) AS refunded_done,
    COALESCE((SELECT -SUM(r.base_yen) FROM agency_reward_entries r WHERE r.invoice_id = bi.id AND r.kind = 'refund'), 0) AS refunded_base,
    COALESCE((SELECT -SUM(r.reward_yen) FROM agency_reward_entries r WHERE r.invoice_id = bi.id AND r.kind = 'refund'), 0) AS refunded_reward
  FROM billing_invoices bi
  JOIN tenants t ON t.id = bi.tenant_id
  LEFT JOIN musubo_tenant_billing tb ON tb.tenant_id = bi.tenant_id
  LEFT JOIN musubo_pending_additions pa ON pa.id = (SELECT p.id FROM musubo_pending_additions p WHERE p.tenant_id = bi.tenant_id AND p.stripe_invoice_id = bi.id LIMIT 1)
  LEFT JOIN agency_reward_entries pe ON pe.invoice_id = bi.id AND pe.kind = 'payment'
  WHERE bi.currency = 'jpy' AND bi.paid_at IS NOT NULL AND bi.amount_paid > 0
    AND (EXISTS (SELECT 1 FROM registration_applications ra WHERE ra.tenant_id = bi.tenant_id AND ra.agency_id IS NOT NULL)
      OR EXISTS (SELECT 1 FROM tenant_agency_assignments ta WHERE ta.tenant_id = bi.tenant_id))
    AND (pe.id IS NULL OR bi.amount_refunded > (SELECT COALESCE(MAX(r.refunded_total_yen), 0) FROM agency_reward_entries r
      WHERE r.invoice_id = bi.id AND r.kind = 'refund'))
  ORDER BY julianday(bi.paid_at) ASC, bi.id ASC`;

/** 請求のうち、基本料金（LINE と統括の料金）の額。追加料金の契約と連携の追加は、統括の分だけ。 */
function basicYen(invoice: InvoiceRow): number {
  if (invoice.addition_kind === 'linked_slot') return 0;
  return invoice.is_options_contract ? invoice.headquarters_yen ?? 0 : invoice.amount_paid;
}
function prepaidPart(invoice: InvoiceRow, paidMonth: string): PrepaidPart | null {
  if (invoice.interval === 'year') return { yen: invoice.amount_paid, months: 12 };
  return invoice.addition_kind === 'line' && invoice.addition_price ? lineAdditionPrepaid(invoice.addition_price, invoice.amount_paid, paidMonth) : null;
}

/**
 * 毎月の追加料金のうち、統括の料金を残す。額が変わった時だけ1行増える。
 * 報酬の計算のためだけの記録なので、書けなくても料金の処理は止めない。次の見回りでもう一度書く。
 */
export async function recordHeadquartersCharge(db: D1Database, tenantId: string, headquartersYen: number): Promise<void> {
  await db.prepare(`INSERT INTO musubo_headquarters_charges (id, tenant_id, headquarters_yen, created_at)
    SELECT ?, ?, ?, ? WHERE COALESCE((SELECT h.headquarters_yen FROM musubo_headquarters_charges h WHERE h.tenant_id = ?
      ORDER BY julianday(h.created_at) DESC, h.rowid DESC LIMIT 1), -1) <> ?`)
    .bind(crypto.randomUUID(), tenantId, headquartersYen, new Date().toISOString(), tenantId, headquartersYen).run().catch(() => undefined);
}

/**
 * 入金と返金の記録から、まだ無い明細を足す。何度動かしても同じ結果になる。
 * 返金は、読んだ後に別の処理が先に書いていたら足さない（二重に引かない）。
 * 割合が決まっていない月・代理店が無い月の入金は飛ばす。
 */
export async function syncAgencyRewards(db: D1Database, now: Date): Promise<{ added: number }> {
  const invoices = (await db.prepare(INVOICES_WITHOUT_ENTRY).all<InvoiceRow>()).results ?? [];
  if (invoices.length === 0) return { added: 0 };
  const [terms, links] = await Promise.all([listAgencyRewardTerms(db), tenantAgencyRows(db)]);
  const open = openRewardMonth(now);
  const statements: D1PreparedStatement[] = [];
  const insert = (row: RewardEntry & { agency_id: string; rate_permille: number; refunded_total_yen: number }, refundedBefore = 0) => {
    statements.push(db.prepare(`INSERT OR IGNORE INTO agency_reward_entries
      (id, agency_id, tenant_id, company_name, invoice_id, kind, refunded_total_yen, month, paid_month, gross_yen, base_yen, rate_permille, covered_months, reward_yen, created_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE COALESCE((SELECT MAX(e.refunded_total_yen) FROM agency_reward_entries e WHERE e.invoice_id = ?), 0) = ?`)
      .bind(crypto.randomUUID(), row.agency_id, row.tenant_id, row.company_name, row.invoice_id, row.kind, row.refunded_total_yen,
        row.month, row.paid_month, row.gross_yen, row.base_yen, row.rate_permille, row.covered_months, row.reward_yen, jstNow(),
        row.invoice_id, refundedBefore));
  };
  for (const invoice of invoices) {
    const common = { tenant_id: invoice.tenant_id, invoice_id: invoice.id };
    let paid = invoice.entry_agency_id === null ? null : {
      agency_id: invoice.entry_agency_id, company_name: invoice.entry_company!, gross_yen: invoice.entry_gross!, base_yen: invoice.entry_base!,
      reward_yen: invoice.entry_reward!, rate_permille: invoice.entry_rate!, paid_month: invoice.entry_paid_month!,
    };
    if (!paid) {
      const paidMonth = jstMonthOf(invoice.paid_at);
      const agencyId = latestEffective(links.filter((link) => link.tenant_id === invoice.tenant_id), paidMonth)?.agency_id;
      const term = agencyId ? rewardTermFor(terms, agencyId, paidMonth) : null;
      const amount = agencyId && term ? paymentReward({
        grossYen: invoice.amount_paid, basicYen: basicYen(invoice), prepaid: prepaidPart(invoice, paidMonth),
        paidMonth, firstPaidMonth: jstMonthOf(invoice.first_paid_at), term,
      }) : null;
      if (!agencyId || !term || !amount) continue;
      paid = { agency_id: agencyId, company_name: invoice.company_name, gross_yen: invoice.amount_paid, base_yen: amount.baseYen,
        reward_yen: amount.rewardYen, rate_permille: term.ratePermille, paid_month: paidMonth };
      insert({ ...common, ...paid, kind: 'payment', refunded_total_yen: 0, covered_months: amount.coveredMonths, month: paidMonth < open ? open : paidMonth });
    }
    const refunded = Math.min(invoice.amount_refunded, paid.gross_yen);
    if (refunded > invoice.refunded_done) {
      insert({ ...common, ...paid, kind: 'refund', refunded_total_yen: refunded, covered_months: null, month: jstMonthOf(now),
        gross_yen: invoice.refunded_done - refunded,
        base_yen: invoice.refunded_base - refundedShare(paid.base_yen, paid.gross_yen, refunded),
        reward_yen: invoice.refunded_reward - refundedShare(paid.reward_yen, paid.gross_yen, refunded) }, invoice.refunded_done);
    }
  }
  let added = 0;
  for (let index = 0; index < statements.length; index += 50) {
    for (const result of await db.batch(statements.slice(index, index + 50))) added += result.meta?.changes ?? 0;
  }
  return { added };
}

// ---------------------------------------------------------------------------
// 画面に出すまとめ
// ---------------------------------------------------------------------------

export type AgencyReferral = {
  id: string; companyName: string; appliedAt: string;
  status: 'applied' | 'trial' | 'active' | 'past_due' | 'ended' | 'rejected'; rewardUntil: string | null;
};
export type AgencySummary = { counting: number; next: { amount: number; payOn: string } | null; paidTotal: number; referrals: number; active: number };
export type AgencyOverview = { summary: AgencySummary; months: RewardMonth[]; referrals: AgencyReferral[]; term: RewardTerm | null };

type ReferralSource = {
  application_id: string | null; tenant_id: string | null; agency_id: string | null; company_name: string; created_at: string;
  application_status: string | null; plan_status: string | null; tenant_status: string | null; billing_status: string | null; first_paid_at: string | null;
};

function referralStatus(row: ReferralSource): AgencyReferral['status'] {
  if (!row.tenant_id) return row.application_status === 'rejected' ? 'rejected' : 'applied';
  if (row.tenant_status === 'archived' || row.plan_status === 'canceled' || row.billing_status === 'ended') return 'ended';
  const state = row.billing_status ?? row.plan_status;
  if (state === 'awaiting_first_line') return 'applied';
  if (state === 'trialing') return 'trial';
  return state === 'past_due' ? 'past_due' : 'active';
}

/** 1社でも全社でも、同じ読み方でまとめる。代理店どうしの数字が混ざらないよう、必ず代理店ごとに分ける。 */
export async function agencyOverviews(db: D1Database, agencyIds: readonly string[], now: Date): Promise<Map<string, AgencyOverview>> {
  const result = new Map<string, AgencyOverview>();
  if (agencyIds.length === 0) return result;
  const wanted = JSON.stringify(agencyIds);
  const inWanted = 'agency_id IN (SELECT value FROM json_each(?))';
  const [terms, links, entries, payouts, sources] = await Promise.all([
    listAgencyRewardTerms(db),
    tenantAgencyRows(db),
    db.prepare(`SELECT * FROM agency_reward_entries WHERE ${inWanted} ORDER BY created_at ASC, rowid ASC`).bind(wanted).all<RewardEntry & { agency_id: string }>(),
    db.prepare(`SELECT agency_id, month, amount_yen, paid_on FROM agency_payouts WHERE ${inWanted} AND cancelled_at IS NULL`).bind(wanted).all<RewardPayout & { agency_id: string }>(),
    db.prepare(`SELECT ra.id AS application_id, NULL AS tenant_id, ra.agency_id, ra.company_name, ra.created_at, ra.status AS application_status,
        NULL AS plan_status, NULL AS tenant_status, NULL AS billing_status, NULL AS first_paid_at
      FROM registration_applications ra WHERE ra.tenant_id IS NULL AND ra.agency_id IS NOT NULL
      UNION ALL
      SELECT NULL, t.id, NULL, t.name, COALESCE((SELECT ra.created_at FROM registration_applications ra WHERE ra.tenant_id = t.id LIMIT 1), t.created_at),
        NULL, t.plan_status, t.status, tb.status,
        (SELECT f.paid_at FROM billing_invoices f WHERE f.tenant_id = t.id AND f.paid_at IS NOT NULL AND f.amount_paid > 0 ORDER BY julianday(f.paid_at) ASC LIMIT 1)
      FROM tenants t LEFT JOIN musubo_tenant_billing tb ON tb.tenant_id = t.id
      WHERE EXISTS (SELECT 1 FROM registration_applications ra WHERE ra.tenant_id = t.id AND ra.agency_id IS NOT NULL)
        OR EXISTS (SELECT 1 FROM tenant_agency_assignments ta WHERE ta.tenant_id = t.id)`).all<ReferralSource>(),
  ]);
  const month = jstMonthOf(now);
  const linksByTenant = new Map<string, TenantAgencyRow[]>();
  for (const link of links) linksByTenant.set(link.tenant_id, [...(linksByTenant.get(link.tenant_id) ?? []), link]);
  const owned = (sources.results ?? []).map((row) => ({
    ...row, agency_id: row.tenant_id ? latestEffective(linksByTenant.get(row.tenant_id) ?? [], month)?.agency_id ?? null : row.agency_id,
  }));
  for (const id of agencyIds) {
    const term = rewardTermFor(terms, id, month);
    const paid = (payouts.results ?? []).filter((row) => row.agency_id === id);
    const months = buildRewardMonths((entries.results ?? []).filter((row) => row.agency_id === id), paid, now);
    const referrals = owned.filter((row) => row.agency_id === id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((row): AgencyReferral => ({
        id: (row.tenant_id ?? row.application_id)!, companyName: row.company_name, appliedAt: row.created_at, status: referralStatus(row),
        rewardUntil: row.first_paid_at && term?.months ? monthEnd(addMonths(jstMonthOf(row.first_paid_at), term.months - 1)) : null,
      }));
    const due = months.filter((row) => row.status === 'fixed' && row.reward > 0).at(-1);
    result.set(id, { term, months, referrals, summary: {
      counting: months.find((row) => row.month === month)?.reward ?? 0,
      next: due ? { amount: due.reward, payOn: due.payOn } : null,
      paidTotal: paid.reduce((sum, row) => sum + row.amount_yen, 0),
      referrals: referrals.filter((row) => row.status !== 'rejected').length,
      active: referrals.filter((row) => row.status === 'active' || row.status === 'past_due').length,
    } });
  }
  return result;
}

/** 振り込んだ記録。同じ月に2つは作れない。 */
export async function recordAgencyPayout(db: D1Database, input: { agencyId: string; month: string; amountYen: number; paidOn: string; staffId: string }): Promise<boolean> {
  const result = await db.prepare(`INSERT OR IGNORE INTO agency_payouts (id, agency_id, month, amount_yen, paid_on, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), input.agencyId, input.month, input.amountYen, input.paidOn, input.staffId, jstNow()).run();
  return (result.meta?.changes ?? 0) > 0;
}
export async function cancelAgencyPayout(db: D1Database, input: { agencyId: string; month: string; reason: string; staffId: string }): Promise<boolean> {
  const result = await db.prepare(`UPDATE agency_payouts SET cancelled_at = ?, cancelled_by = ?, cancel_reason = ? WHERE agency_id = ? AND month = ? AND cancelled_at IS NULL`)
    .bind(jstNow(), input.staffId, input.reason, input.agencyId, input.month).run();
  return (result.meta?.changes ?? 0) > 0;
}

export type { RewardBase, RewardMonth, RewardTerm };
