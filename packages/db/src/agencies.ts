import { jstNow } from './utils.js';
import {
  addMonths, agencyRewardFor, buildRewardMonths, jstMonthOf, latestEffective, lineAdditionPrepaid, monthEnd, openRewardMonth, patternTermFor, paymentReward,
  refundedShare, rewardRateFor,
  type AgencyReward, type PrepaidPart, type RewardBase, type RewardBook, type RewardChoiceRow, type RewardEntry, type RewardMonth, type RewardPatternTermRow,
  type RewardPayout, type RewardTerm, type RewardTier,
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
  patternId: string | null; createdByName: string; now: Date;
}): Promise<string> {
  const id = crypto.randomUUID();
  const now = jstNow();
  await db.batch([
    db.prepare(`INSERT INTO agencies (id, name, contact_name, email, link_code, staff_id, invite_token_hash, invite_expires_at, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, input.name, input.contactName, input.email, newAgencyLinkCode(), input.staffId, input.inviteTokenHash, input.inviteExpiresAt, input.createdBy, now, now),
    ...(input.patternId ? [choiceInsert(db, { agencyId: id, patternId: input.patternId, effective: jstMonthOf(input.now), reason: '代理店を追加', staffId: input.createdBy, staffName: input.createdByName })] : []),
  ]);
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

type RewardPatternRow = { id: string; name: string; standard: number; deleted_at: string | null };
export type RewardPattern = { id: string; name: string; standard: boolean; term: RewardTerm; agencies: number; updatedAt: string; updatedBy: string };
export type RewardPatternInput = { name: string; standard: boolean; term: RewardTerm };
type Editor = { staffId: string; staffName: string; now: Date };

const FOREVER = '9999-12';

async function rewardBook(db: D1Database): Promise<{ terms: Array<RewardPatternTermRow & { created_by_name: string }>; choices: RewardChoiceRow[] }> {
  const [terms, choices] = await Promise.all([
    db.prepare('SELECT * FROM agency_reward_pattern_terms ORDER BY created_at ASC, rowid ASC').all<RewardPatternTermRow & { created_by_name: string }>(),
    db.prepare('SELECT * FROM agency_reward_choices ORDER BY created_at ASC, rowid ASC').all<RewardChoiceRow>(),
  ]);
  return { terms: terms.results ?? [], choices: choices.results ?? [] };
}

/** 今月か、次の月から使う代理店の数。今月まで使う代理店も入れる。 */
function agenciesUsing(book: RewardBook, patternId: string, month: string): number {
  const agencies = [...new Set(book.choices.map((row) => row.agency_id))];
  return agencies.filter((id) => [month, FOREVER].some((at) => latestEffective(book.choices.filter((row) => row.agency_id === id), at)?.pattern_id === patternId)).length;
}

/** 一覧には、次の月からの変更も反映した中身を出す。 */
export async function listRewardPatterns(db: D1Database, now: Date): Promise<RewardPattern[]> {
  const [rows, book] = await Promise.all([
    db.prepare('SELECT * FROM agency_reward_patterns WHERE deleted_at IS NULL ORDER BY standard DESC, created_at ASC, rowid ASC').all<RewardPatternRow>(),
    rewardBook(db),
  ]);
  const month = jstMonthOf(now);
  return (rows.results ?? []).map((row) => {
    const latest = latestEffective(book.terms.filter((term) => term.pattern_id === row.id), FOREVER)!;
    return { id: row.id, name: row.name, standard: row.standard === 1, term: patternTermFor(book.terms, row.id, FOREVER)!,
      agencies: agenciesUsing(book, row.id, month), updatedAt: latest.created_at, updatedBy: latest.created_by_name };
  });
}

/** choices は、確かめた時の選択の数。その間に選ばれていたら足さない（いつから効くかが変わるため）。 */
const termInsert = (db: D1Database, input: { patternId: string; term: RewardTerm; effective: string; reason: string; choices: number } & Omit<Editor, 'now'>) =>
  db.prepare(`INSERT INTO agency_reward_pattern_terms
    (id, pattern_id, rate_permille, base, months, tiers_json, effective_month, reason, created_by, created_by_name, created_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM agency_reward_choices WHERE pattern_id = ?) = ?`)
    .bind(crypto.randomUUID(), input.patternId, input.term.ratePermille, input.term.base, input.term.months, JSON.stringify(input.term.tiers),
      input.effective, input.reason, input.staffId, input.staffName, jstNow(), input.patternId, input.choices);
/** 選んでいる間に消された物は、付けない（外部キーではなく、この条件で止める）。 */
const choiceInsert = (db: D1Database, input: { agencyId: string; patternId: string; effective: string; reason: string } & Omit<Editor, 'now'>) =>
  db.prepare(`INSERT INTO agency_reward_choices (id, agency_id, pattern_id, effective_month, reason, created_by, created_by_name, created_at)
    SELECT ?, ?, id, ?, ?, ?, ?, ? FROM agency_reward_patterns WHERE id = ? AND deleted_at IS NULL`)
    .bind(crypto.randomUUID(), input.agencyId, input.effective, input.reason, input.staffId, input.staffName, jstNow(), input.patternId);

/** 同じ名前がある時は null。最初の1つは、必ず標準になる。 */
export async function createRewardPattern(db: D1Database, input: RewardPatternInput & Editor): Promise<string | null> {
  const id = crypto.randomUUID();
  const now = jstNow();
  try {
    await db.batch([
      ...(input.standard ? [db.prepare('UPDATE agency_reward_patterns SET standard = 0 WHERE standard = 1')] : []),
      db.prepare(`INSERT INTO agency_reward_patterns (id, name, standard, created_by, created_at)
        SELECT ?, ?, CASE WHEN EXISTS (SELECT 1 FROM agency_reward_patterns WHERE standard = 1 AND deleted_at IS NULL) THEN 0 ELSE 1 END, ?, ?`)
        .bind(id, input.name, input.staffId, now),
      termInsert(db, { ...input, patternId: id, effective: jstMonthOf(input.now), reason: '新しく作った', choices: 0 }),
    ]);
  } catch (error) {
    if (isNameTaken(error)) return null;
    throw error;
  }
  return id;
}
const isNameTaken = (error: unknown) => /UNIQUE constraint failed: agency_reward_patterns\.name/.test(error instanceof Error ? `${error.message} ${String(error.cause ?? '')}` : '');

/** 使っている代理店がある時は、次の月から変わる。まだ誰も使っていない時は、すぐ変わる。 */
export async function updateRewardPattern(db: D1Database, id: string, input: Omit<RewardPatternInput, 'standard'> & Editor & { reason: string }): Promise<
  { result: 'ok'; effectiveMonth: string } | { result: 'missing' } | { result: 'name_taken' }> {
  const row = await db.prepare('SELECT id FROM agency_reward_patterns WHERE id = ? AND deleted_at IS NULL').bind(id).first();
  if (!row) return { result: 'missing' };
  const month = jstMonthOf(input.now);
  let effectiveMonth: string;
  try {
    for (;;) {
      const book = await rewardBook(db);
      const choices = book.choices.filter((row) => row.pattern_id === id).length;
      effectiveMonth = agenciesUsing(book, id, month) > 0 ? addMonths(month, 1) : month;
      // 先の月に決めてあった中身も、同じ物に置きかえる。残すと、その月から前の中身に戻ってしまう。
      const later = [...new Set(book.terms.filter((row) => row.pattern_id === id && row.effective_month > effectiveMonth).map((row) => row.effective_month))];
      const results = await db.batch([
        ...[effectiveMonth, ...later].map((effective) => termInsert(db, { ...input, patternId: id, effective, choices })),
        db.prepare('UPDATE agency_reward_patterns SET name = ? WHERE id = ?').bind(input.name, id),
      ]);
      if ((results[0]!.meta?.changes ?? 0) > 0) break;
    }
  } catch (error) {
    if (isNameTaken(error)) return { result: 'name_taken' };
    throw error;
  }
  return { result: 'ok', effectiveMonth };
}

export async function setStandardRewardPattern(db: D1Database, id: string): Promise<boolean> {
  const exists = 'EXISTS (SELECT 1 FROM agency_reward_patterns WHERE id = ? AND deleted_at IS NULL)';
  const results = await db.batch([
    db.prepare(`UPDATE agency_reward_patterns SET standard = 0 WHERE standard = 1 AND id <> ? AND ${exists}`).bind(id, id),
    db.prepare('UPDATE agency_reward_patterns SET standard = 1 WHERE id = ? AND deleted_at IS NULL').bind(id),
  ]);
  return (results[1]!.meta?.changes ?? 0) > 0;
}

/** 標準と、使っている代理店がある物は消せない。 */
export async function deleteRewardPattern(db: D1Database, id: string, now: Date): Promise<'ok' | 'missing' | 'in_use'> {
  const row = await db.prepare('SELECT standard FROM agency_reward_patterns WHERE id = ? AND deleted_at IS NULL').bind(id).first<{ standard: number }>();
  if (!row) return 'missing';
  const book = await rewardBook(db);
  if (row.standard === 1 || agenciesUsing(book, id, jstMonthOf(now)) > 0) return 'in_use';
  // 確かめた後に選ばれていたら、消さない。
  const chosen = book.choices.filter((choice) => choice.pattern_id === id).length;
  const result = await db.prepare(`UPDATE agency_reward_patterns SET deleted_at = ? WHERE id = ? AND standard = 0 AND deleted_at IS NULL
    AND (SELECT COUNT(*) FROM agency_reward_choices WHERE pattern_id = ?) = ?`).bind(jstNow(), id, id, chosen).run();
  return (result.meta?.changes ?? 0) > 0 ? 'ok' : 'in_use';
}

/** 次の月から変わる。まだ選んでいなかった代理店は、今月から計算する。 */
export async function chooseRewardPattern(db: D1Database, input: { agencyId: string; patternId: string; reason: string } & Editor): Promise<string | null> {
  const month = jstMonthOf(input.now);
  const chosen = await db.prepare('SELECT 1 FROM agency_reward_choices WHERE agency_id = ? LIMIT 1').bind(input.agencyId).first();
  const effective = chosen ? addMonths(month, 1) : month;
  const result = await choiceInsert(db, { ...input, effective }).run();
  return (result.meta?.changes ?? 0) > 0 ? effective : null;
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
  /** 1件にまとめた請求のうち、毎月の追加の料金の額。 */
  options_yen: number | null;
  id: string; tenant_id: string; company_name: string; amount_paid: number; amount_refunded: number;
  interval: 'month' | 'year' | null; paid_at: string;
  is_options_contract: number; headquarters_yen: number | null; addition_kind: 'line' | 'linked_slot' | null; addition_price: string | null;
  entry_agency_id: string | null; entry_gross: number | null; entry_base: number | null; entry_reward: number | null;
  entry_rate: number | null; entry_company: string | null; entry_paid_month: string | null;
  refunded_done: number; refunded_base: number; refunded_reward: number;
};

/** 請求1件の、基本料金と追加料金の見分けに要る列。 */
const INVOICE_KIND = `bi.tenant_id, bi.amount_paid, bi.options_yen, bi.paid_at, bi.interval,
    CASE WHEN (bi.subscription_id = tb.options_subscription_id AND tb.options_subscription_id IS NOT tb.core_subscription_id)
      OR EXISTS (SELECT 1 FROM musubo_past_options_subscriptions o WHERE o.subscription_id = bi.subscription_id) THEN 1 ELSE 0 END AS is_options_contract,
    (SELECT h.headquarters_yen FROM musubo_headquarters_charges h WHERE h.tenant_id = bi.tenant_id AND julianday(h.created_at) <= julianday(bi.created_at)
      ORDER BY julianday(h.created_at) DESC, h.rowid DESC LIMIT 1) AS headquarters_yen,
    pa.kind AS addition_kind, pa.price_snapshot_json AS addition_price`;
const PAID_BY_REFERRALS = `FROM billing_invoices bi
  JOIN tenants t ON t.id = bi.tenant_id
  LEFT JOIN musubo_tenant_billing tb ON tb.tenant_id = bi.tenant_id
  LEFT JOIN musubo_pending_additions pa ON pa.id = (SELECT p.id FROM musubo_pending_additions p WHERE p.tenant_id = bi.tenant_id AND p.stripe_invoice_id = bi.id LIMIT 1)
  LEFT JOIN agency_reward_entries pe ON pe.invoice_id = bi.id AND pe.kind = 'payment'
  WHERE bi.currency = 'jpy' AND bi.paid_at IS NOT NULL AND bi.amount_paid > 0
    -- 1件にまとめた請求は、追加の料金の額が分かるまで待つ。先に付けた明細は後から直せない。
    AND COALESCE(bi.options_yen IS NULL AND tb.core_subscription_id = tb.options_subscription_id AND bi.subscription_id = tb.core_subscription_id, 0) = 0
    AND (EXISTS (SELECT 1 FROM registration_applications ra WHERE ra.tenant_id = bi.tenant_id AND ra.agency_id IS NOT NULL)
      OR EXISTS (SELECT 1 FROM tenant_agency_assignments ta WHERE ta.tenant_id = bi.tenant_id))`;

const INVOICES_WITHOUT_ENTRY = `
  SELECT bi.id, t.name AS company_name, bi.amount_refunded, ${INVOICE_KIND},
    pe.agency_id AS entry_agency_id, pe.gross_yen AS entry_gross, pe.base_yen AS entry_base, pe.reward_yen AS entry_reward,
    pe.rate_permille AS entry_rate, pe.company_name AS entry_company, pe.paid_month AS entry_paid_month,
    COALESCE((SELECT MAX(r.refunded_total_yen) FROM agency_reward_entries r WHERE r.invoice_id = bi.id AND r.kind = 'refund'), 0) AS refunded_done,
    COALESCE((SELECT -SUM(r.base_yen) FROM agency_reward_entries r WHERE r.invoice_id = bi.id AND r.kind = 'refund'), 0) AS refunded_base,
    COALESCE((SELECT -SUM(r.reward_yen) FROM agency_reward_entries r WHERE r.invoice_id = bi.id AND r.kind = 'refund'), 0) AS refunded_reward
  ${PAID_BY_REFERRALS}
    AND (pe.id IS NULL OR bi.amount_refunded > (SELECT COALESCE(MAX(r.refunded_total_yen), 0) FROM agency_reward_entries r
      WHERE r.invoice_id = bi.id AND r.kind = 'refund'))
  ORDER BY julianday(bi.paid_at) ASC, bi.id ASC`;

type InvoiceKind = Pick<InvoiceRow, 'tenant_id' | 'amount_paid' | 'options_yen' | 'paid_at' | 'interval' | 'is_options_contract' | 'headquarters_yen' | 'addition_kind' | 'addition_price'>;

/**
 * 契約先ごとの、続く期間を数え始める月。報酬の対象になる料金が初めて入金された月から数える。
 * 基本料金が100%割引の間に、追加の料金だけを払った月では始めない。
 */
async function firstPaidMonths(db: D1Database): Promise<Map<string, Record<RewardBase, string | null>>> {
  const rows = (await db.prepare(`SELECT ${INVOICE_KIND} ${PAID_BY_REFERRALS} ORDER BY julianday(bi.paid_at) ASC`).all<InvoiceKind>()).results ?? [];
  const first = new Map<string, Record<RewardBase, string | null>>();
  for (const row of rows) {
    const known = first.get(row.tenant_id) ?? { all: null, basic: null };
    known.all ??= jstMonthOf(row.paid_at);
    if (basicYen(row) > 0) known.basic ??= jstMonthOf(row.paid_at);
    first.set(row.tenant_id, known);
  }
  return first;
}

/** 請求のうち、基本料金（LINE と統括の料金）の額。追加料金の契約と連携の追加は、統括の分だけ。 */
function basicYen(invoice: InvoiceKind): number {
  if (invoice.addition_kind === 'linked_slot') return 0;
  if (invoice.is_options_contract) return invoice.headquarters_yen ?? 0;
  // 1件にまとめた請求は、追加の料金のうち統括の分だけを基本料金に残す。
  const extraYen = Math.max(0, (invoice.options_yen ?? 0) - (invoice.headquarters_yen ?? 0));
  return Math.max(0, invoice.amount_paid - extraYen);
}
function prepaidPart(invoice: InvoiceKind, paidMonth: string): PrepaidPart | null {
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
 * 毎月1日0時（日本時間）の、契約中の紹介先の数。後から数える時も、その時の様子で数える。
 * 入れるのは、それまでに1回でも入金があり、その時に契約中だった店。支払いが遅れている店も入れる。
 * 代理店がその月の途中で始まった時は 0 になる。
 */
async function countActiveReferrals(db: D1Database, month: string): Promise<Map<string, number>> {
  const start = `${month}-01T00:00:00+09:00`;
  // 終わった後に再開した店は、数える時がその間なら、契約中ではない。
  const live = (await db.prepare(`SELECT t.id FROM tenants t LEFT JOIN musubo_tenant_billing tb ON tb.tenant_id = t.id
    WHERE EXISTS (SELECT 1 FROM billing_invoices bi WHERE bi.tenant_id = t.id AND bi.amount_paid > 0 AND julianday(bi.paid_at) < julianday(?1))
      AND NOT (tb.ended_at IS NOT NULL AND julianday(tb.ended_at) <= julianday(?1) AND (tb.status = 'ended' OR julianday(tb.resumed_at) > julianday(?1)))
      AND NOT (tb.termination_effective_at IS NOT NULL AND julianday(tb.termination_effective_at) <= julianday(?1))
      AND NOT (tb.tenant_id IS NULL AND t.plan_status = 'canceled' AND julianday(COALESCE(t.plan_updated_at, t.updated_at)) <= julianday(?1))
      AND NOT (t.status = 'archived' AND julianday(t.updated_at) <= julianday(?1))`).bind(start).all<{ id: string }>()).results ?? [];
  const links = await tenantAgencyRows(db);
  const counts = new Map<string, number>();
  for (const { id } of live) {
    const agencyId = latestEffective(links.filter((link) => link.tenant_id === id), month)?.agency_id;
    if (agencyId) counts.set(agencyId, (counts.get(agencyId) ?? 0) + 1);
  }
  return counts;
}

/** 月末の入金と解約の知らせは、遅れて届くことがある。請求の写し（1日1回）が追いつくまで待ってから、数を決める。 */
const COUNT_SETTLE_MS = 48 * 60 * 60 * 1000;
/** 紹介の数を残す。もう残した月は変えない。待っている間は、数で割合が変わる代理店の報酬をまだ付けない。 */
export async function recordAgencyActiveCounts(db: D1Database, month: string, now: Date): Promise<void> {
  if (now.getTime() < Date.parse(`${month}-01T00:00:00+09:00`) + COUNT_SETTLE_MS) return;
  const missing = (await db.prepare('SELECT id FROM agencies a WHERE NOT EXISTS (SELECT 1 FROM agency_active_counts c WHERE c.agency_id = a.id AND c.month = ?)')
    .bind(month).all<{ id: string }>()).results ?? [];
  if (missing.length === 0) return;
  const counts = await countActiveReferrals(db, month);
  for (let index = 0; index < missing.length; index += 50) {
    await db.batch(missing.slice(index, index + 50).map(({ id }) => db.prepare('INSERT OR IGNORE INTO agency_active_counts (agency_id, month, active, created_at) VALUES (?, ?, ?, ?)')
      .bind(id, month, counts.get(id) ?? 0, jstNow())));
  }
}
async function activeCounts(db: D1Database): Promise<(agencyId: string, month: string) => number | null> {
  const rows = (await db.prepare('SELECT agency_id, month, active FROM agency_active_counts').all<{ agency_id: string; month: string; active: number }>()).results ?? [];
  const counts = new Map(rows.map((row) => [`${row.agency_id}:${row.month}`, row.active]));
  return (agencyId, month) => counts.get(`${agencyId}:${month}`) ?? null;
}

/**
 * 入金と返金の記録から、まだ無い明細を足す。何度動かしても同じ結果になる。
 * 返金は、読んだ後に別の処理が先に書いていたら足さない（二重に引かない）。
 * 割合が決まっていない月・代理店が無い月の入金は飛ばす。紹介の数がまだ数えられていない月は、数えてから付ける。
 */
export async function syncAgencyRewards(db: D1Database, now: Date): Promise<{ added: number }> {
  // 月をまたいで止まっていても、前の月の数が抜けないようにする。
  for (const month of [addMonths(jstMonthOf(now), -1), jstMonthOf(now)]) await recordAgencyActiveCounts(db, month, now);
  const invoices = (await db.prepare(INVOICES_WITHOUT_ENTRY).all<InvoiceRow>()).results ?? [];
  if (invoices.length === 0) return { added: 0 };
  const [book, links, countOf, firstPaid] = await Promise.all([rewardBook(db), tenantAgencyRows(db), activeCounts(db), firstPaidMonths(db)]);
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
      const reward = agencyId ? agencyRewardFor(book, agencyId, paidMonth) : null;
      const ratePermille = reward ? rewardRateFor(reward.term, countOf(agencyId!, paidMonth)) : null;
      const firstPaidMonth = reward ? firstPaid.get(invoice.tenant_id)?.[reward.term.base] : null;
      const amount = reward && ratePermille !== null && firstPaidMonth ? paymentReward({
        grossYen: invoice.amount_paid, basicYen: basicYen(invoice), prepaid: prepaidPart(invoice, paidMonth),
        paidMonth, firstPaidMonth, term: { ...reward.term, ratePermille },
      }) : null;
      if (!agencyId || ratePermille === null || !amount) continue;
      paid = { agency_id: agencyId, company_name: invoice.company_name, gross_yen: invoice.amount_paid, base_yen: amount.baseYen,
        reward_yen: amount.rewardYen, rate_permille: ratePermille, paid_month: paidMonth };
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
/** now は今月の条件と割合。upcoming は次の月から変わる条件（変わらない時は null）。 */
export type AgencyOverview = {
  summary: AgencySummary; months: RewardMonth[]; referrals: AgencyReferral[];
  reward: (AgencyReward & { name: string }) | null; now: { ratePermille: number | null; active: number };
  upcoming: (AgencyReward & { name: string; month: string }) | null;
};

type ReferralSource = {
  application_id: string | null; tenant_id: string | null; agency_id: string | null; company_name: string; created_at: string;
  application_status: string | null; plan_status: string | null; tenant_status: string | null; billing_status: string | null;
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
  const month = jstMonthOf(now);
  const [book, countOf, provisional, firstPaid, names, links, entries, payouts, sources] = await Promise.all([
    rewardBook(db), activeCounts(db), countActiveReferrals(db, month), firstPaidMonths(db),
    db.prepare('SELECT id, name FROM agency_reward_patterns').all<{ id: string; name: string }>(),
    tenantAgencyRows(db),
    db.prepare(`SELECT * FROM agency_reward_entries WHERE ${inWanted} ORDER BY created_at ASC, rowid ASC`).bind(wanted).all<RewardEntry & { agency_id: string }>(),
    db.prepare(`SELECT agency_id, month, amount_yen, paid_on FROM agency_payouts WHERE ${inWanted} AND cancelled_at IS NULL`).bind(wanted).all<RewardPayout & { agency_id: string }>(),
    db.prepare(`SELECT ra.id AS application_id, NULL AS tenant_id, ra.agency_id, ra.company_name, ra.created_at, ra.status AS application_status,
        NULL AS plan_status, NULL AS tenant_status, NULL AS billing_status
      FROM registration_applications ra WHERE ra.tenant_id IS NULL AND ra.agency_id IS NOT NULL
      UNION ALL
      SELECT NULL, t.id, NULL, t.name, COALESCE((SELECT ra.created_at FROM registration_applications ra WHERE ra.tenant_id = t.id LIMIT 1), t.created_at),
        NULL, t.plan_status, t.status, tb.status
      FROM tenants t LEFT JOIN musubo_tenant_billing tb ON tb.tenant_id = t.id
      WHERE EXISTS (SELECT 1 FROM registration_applications ra WHERE ra.tenant_id = t.id AND ra.agency_id IS NOT NULL)
        OR EXISTS (SELECT 1 FROM tenant_agency_assignments ta WHERE ta.tenant_id = t.id)`).all<ReferralSource>(),
  ]);
  const nameOf = new Map((names.results ?? []).map((row) => [row.id, row.name]));
  const named = (reward: AgencyReward | null) => reward && { ...reward, name: nameOf.get(reward.patternId) ?? '' };
  const linksByTenant = new Map<string, TenantAgencyRow[]>();
  for (const link of links) linksByTenant.set(link.tenant_id, [...(linksByTenant.get(link.tenant_id) ?? []), link]);
  const owned = (sources.results ?? []).map((row) => ({
    ...row, agency_id: row.tenant_id ? latestEffective(linksByTenant.get(row.tenant_id) ?? [], month)?.agency_id ?? null : row.agency_id,
  }));
  const untilOf = (tenantId: string | null, term: RewardTerm | undefined): string | null => {
    const first = tenantId && term ? firstPaid.get(tenantId)?.[term.base] : null;
    return first && term?.months ? monthEnd(addMonths(first, term.months - 1)) : null;
  };
  for (const id of agencyIds) {
    const reward = named(agencyRewardFor(book, id, month));
    const next = named(agencyRewardFor(book, id, addMonths(month, 1)));
    const term = reward?.term;
    // まだ数が決まっていない月の初めは、いま分かっている数を見せる。
    const active = countOf(id, month) ?? provisional.get(id) ?? 0;
    const paid = (payouts.results ?? []).filter((row) => row.agency_id === id);
    const months = buildRewardMonths((entries.results ?? []).filter((row) => row.agency_id === id), paid, now);
    const referrals = owned.filter((row) => row.agency_id === id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((row): AgencyReferral => ({
        id: (row.tenant_id ?? row.application_id)!, companyName: row.company_name, appliedAt: row.created_at, status: referralStatus(row),
        rewardUntil: untilOf(row.tenant_id, term),
      }));
    const due = months.filter((row) => row.status === 'fixed' && row.reward > 0).at(-1);
    const changes = next !== null && (next.patternId !== reward?.patternId || JSON.stringify(next.term) !== JSON.stringify(reward?.term));
    result.set(id, { reward, now: { ratePermille: term ? rewardRateFor(term, active) : null, active }, upcoming: changes ? { ...next, month: addMonths(month, 1) } : null,
      months, referrals, summary: {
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

export type { RewardBase, RewardMonth, RewardTerm, RewardTier };
