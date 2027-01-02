import {unclassifiedCustomerChecks, customerWebhookRedactions} from './customer-deletion-unclassified.js';
import {customerDeletionAccounts,customerDeletionAccountScope} from './customer-deletion-account-scope.js';
import {deletePayoutCsvFiles} from './affiliate-payout-files.js';
import {prepareRedactedStatements,writeRedactedStatements} from './affiliate-statement-redaction.js';
import { anonymizeAffiliates } from './affiliate-anonymization.js';
import { CUSTOMER_REWARD_TABLES, customerRewardConditions, preserveCustomerRewards } from './customer-reward-preservation.js';
import { isDeletedCustomerId, liveCustomerCondition } from '@line-crm/db';
import {stampCustomerDeletion} from './visit-stamp-customer-deletion.js';
import { SHOPPING_FEE_PENDING_SQL } from '../features/shopping/index.js';
import { restaurantPaymentDeletionBlocked, restaurantPaymentDeletionFence } from './restaurant-payment-redaction.js';
import { SALON_VISIT_CHART_CREATE_ACTION, auditEventStatement, RETENTION_R2_KEY_COLUMNS, type FriendIdentityColumn } from '@line-crm/db';
import relations from './customer-data-relations.json';
import protectedRelations from './customer-data-protected-relations.json';
import { financialRedactionStatements } from './customer-data-financial-redaction.js';
import { customerWorkflowCondition, redactedWorkflowInput, stripeAccountingPatch, CUSTOMER_WORKFLOW_WAIT_MS } from './customer-workflow-redaction.js';
import { customerDestinationDigest, customerDeletionIdentityColumn } from './customer-deletion-destination.js';

export type DeletionKind = 'form_response' | 'friend_data';
export type DeletionTarget = {
  kind: DeletionKind; id: string; accountId: string | null; friendId: string | null;
  formId?: string; lineUserId?: string;
};
type Journal = { id: string; action: string; detail_json: string; actor_id: string; accepted_at_ms: number | null };
type Detail = { accountId: string | null; formId?: string; recipientDigest?:string; recipientDigests?:string[]; acceptedAt?:number; token: string; leaseUntil: number; completedAt?: string; rows?: number; workflowPendingIds?:number[]; workflowPendingAtDeletion?:number; anonymizedRows?:number; preservedRows?:number; unlinkedCandidates?: { legacyDestinationMatchingLineId: number; accountReservationsWithoutLineId: number; reservationsWithRawEmail: number; malformedJsonRows: number } };
type Relation = { friendColumns: string[]; lineUserColumn: boolean; references: Array<{ parent: string; columns: Array<{ column: string; parentColumn: string }> }> };
const graph: Record<string, Relation> = relations;
type ProtectedReference = {parent:string;mode?:'restrict';columns:Array<{column:string;parentColumn:string}>};
const protectedGraph = protectedRelations as Record<string,ProtectedReference[]>;
export const deletionJournalId = (kind: DeletionKind, id: string) => `customer-delete:${kind}:${id}`;
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
export class DeletionFailure extends Error {
  constructor(public status: 409 | 503, public code: string) { super(code); }
}
export async function deletionJournal(db: D1Database, kind: DeletionKind, id: string): Promise<(Journal & { detail: Detail }) | null> {
  const row = await db.prepare("SELECT id, action, detail_json, actor_id, CAST(strftime('%s',created_at) AS INTEGER)*1000 AS accepted_at_ms FROM operation_audit WHERE id = ?")
    .bind(deletionJournalId(kind, id)).first<Journal>();
  return row ? { ...row, detail: JSON.parse(row.detail_json) as Detail } : null;
}
/** R2 失敗・DB の巻戻し・HTTP 応答喪失でも、削除の意図を永続的に保持する。 */
export async function customerDeletionPending(db: D1Database, friendId: string | null, submissionId?: string | null): Promise<boolean> {
  return !!await db.prepare(`SELECT 1 FROM operation_audit WHERE target_kind = 'customer_deletion'
    AND action <> 'deleted' AND ((target_id = ? AND id = ?) OR (friend_id = ? AND id = ?)) LIMIT 1`)
    .bind(submissionId ?? '', deletionJournalId('form_response', submissionId ?? ''), friendId ?? '', deletionJournalId('friend_data', friendId ?? '')).first();
}

/** 値はバインドし、SQL の識別子は確認済みスキーマの関係一覧だけから取る。 */
export function friendDeletionCondition(table: string, seen = new Set<string>(), preserveRewards = true): string {
  if (preserveRewards && CUSTOMER_REWARD_TABLES.has(table)) return '0';
  if (table === 'friends') return '"friends".id = ?1';
  if (seen.has(table) || !graph[table]) return '0';
  const next = new Set(seen).add(table);
  const rel = graph[table];
  const conditions = rel.friendColumns.map(col => `${q(table)}.${q(col)} = ?1`);
  if (rel.lineUserColumn) conditions.push(`(${q(table)}.line_user_id = ?2 AND ${q(table)}.line_account_id IS ?3)`);
  for (const ref of rel.references) {
    // 顧客自身の成果・帰属は紹介者のデータと区別し、参照だけを最後の原子的 batch で外す。
    if (ref.parent === 'affiliates' && ['conversion_events', 'affiliate_attribution_decisions'].includes(table)) continue;
    const inner = friendDeletionCondition(ref.parent, next, preserveRewards);
    if (inner !== '0') conditions.push(`EXISTS (SELECT 1 FROM ${q(ref.parent)} WHERE ${inner} AND ${ref.columns.map(col => `${q(ref.parent)}.${q(col.parentColumn)} = ${q(table)}.${q(col.column)}`).join(' AND ')})`);
  }
  return conditions.length ? `(${conditions.join(' OR ')})${preserveRewards && table === 'engagement_events' ? " AND source <> 'affiliate_conversion'" : ''}` : '0';
}
const responseConditions: Record<string, string> = {
  form_submissions: 'id = ?1',
  form_submission_files: 'submission_id = ?1',
  media_file_scans: 'id IN (SELECT scan_id FROM form_submission_files WHERE submission_id = ?1)',
  form_submit_claims: 'submission_id = ?1',
  form_submit_outbox: `EXISTS (SELECT 1 FROM form_submit_claims c WHERE c.submission_id = ?1
    AND c.tenant_id = form_submit_outbox.tenant_id AND c.line_account_id = form_submit_outbox.line_account_id
    AND c.form_id = form_submit_outbox.form_id AND c.friend_id = form_submit_outbox.friend_id
    AND c.idempotency_key = form_submit_outbox.idempotency_key)`,
  form_capacity_claims: 'submission_id = ?1',
};
function conditionsFor(target: DeletionTarget, identityColumn: FriendIdentityColumn, preserveRewards: boolean): Record<string, string> {
  if (target.kind === 'form_response') return responseConditions;
  const result = Object.fromEntries(Object.keys(graph).map(table => [table, friendDeletionCondition(table, new Set(), preserveRewards)]).filter(([,condition])=>condition!=='0'));
  if (preserveRewards) {
    Object.assign(result, customerRewardConditions());
    for (const table of ['ad_conversion_event_accounts', 'ad_event_mapping_dispatches']) result[table] = 'conversion_event_id IN (SELECT id FROM conversion_events WHERE friend_id=?1)';
  }
  // 本人の別名は消し、押印・使用の監査は保持する。他店に残る同じ会員の別名は巻き込まない。
  result.visit_stamp_holder_aliases = `tenant_id=(SELECT tenant_id FROM line_accounts WHERE id=?3) AND alias_kind='friend' AND alias_id=?1`;
  result.event_booking_transition_runs = `line_account_id IS ?3 AND (EXISTS (SELECT 1 FROM event_bookings booking WHERE booking.friend_id=?1 AND booking.line_account_id IS ?3 AND booking.id IN (event_booking_transition_runs.booking_id,event_booking_transition_runs.booking_id_history)) OR json_extract(CASE WHEN json_valid(input_snapshot) THEN input_snapshot ELSE '{}' END,'$.friendId')=?1 OR json_extract(CASE WHEN json_valid(input_snapshot) THEN input_snapshot ELSE '{}' END,'$.recipient')=?2)`;
  result.style_analytics_results = `line_account_id IS ?3 AND EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(style_analytics_results.selection_json) THEN style_analytics_results.selection_json ELSE '{}' END,'$.ids') p WHERE json_extract(p.value,'$.friendId')=?1)`;
  result.media_file_scans = 'id IN (SELECT scan_id FROM form_submission_files WHERE friend_id = ?1 UNION SELECT scan_id FROM salon_visit_chart_photos WHERE friend_id = ?1)';
  // 同名・同電話は本人照合に使わない。LINE ID とアカウントが友だちの現在値と一致する場合だけ扱う。
  const identity = `?2 <> '' AND ?3 IS NOT NULL AND EXISTS (SELECT 1 FROM friends f WHERE f.id = ?1 AND f.line_account_id = ?3 AND f.${identityColumn} = ?2)`;
  result.line_message_unsends = `${identity} AND source_user_id = ?2 AND line_message_account_key = 'account:' || ?3`;
  result.rt_reservations = `${identity} AND rt_reservations.line_uid = ?2 AND EXISTS (SELECT 1 FROM rt_stores s WHERE s.id = rt_reservations.store_id AND s.line_account_id = ?3)`;
  result.rt_customer_notice_outbox = `EXISTS (SELECT 1 FROM rt_reservations WHERE ${result.rt_reservations} AND rt_reservations.id = rt_customer_notice_outbox.reservation_id)`;
  result.rt_seat_waitlist = `${identity} AND rt_seat_waitlist.line_uid = ?2 AND EXISTS (SELECT 1 FROM rt_stores s WHERE s.id = rt_seat_waitlist.store_id AND s.line_account_id = ?3)`;
  return result;
}
function childFirst(tables: string[]): string[] {
  const result: string[] = [], visited = new Set<string>();
  const visit = (table: string) => {
    if (visited.has(table)) return;
    visited.add(table);
    for (const child of tables) if (graph[child]?.references.some(ref => ref.parent === table)) visit(child);
    // 外部キーでない親子関係も、子を消すまで親を保持する。
    if (table === 'form_submissions') for (const child of ['form_submission_files', 'form_submit_outbox', 'form_submit_claims', 'form_capacity_claims', 'media_file_scans']) if (tables.includes(child)) visit(child);
    if (table === 'media_file_scans') for (const child of ['form_submission_files', 'salon_visit_chart_photos']) if (tables.includes(child)) visit(child);
    if (table === 'form_submit_claims' && tables.includes('form_submit_outbox')) visit('form_submit_outbox');
    result.push(table);
  };
  for (const table of tables) visit(table);
  return result;
}
type Snapshot = { table: string; condition: string; rows: Array<Record<string, unknown> & { _delete_rowid: number }>; keys: string[] };

export async function deleteCustomerData(env: { DB: D1Database; IMAGES?: Pick<R2Bucket, 'delete'> & Partial<Pick<R2Bucket,'put'|'list'>> }, target: DeletionTarget, actorId: string): Promise<{ deleted: true; replayed: boolean }> {
  if (target.kind === 'friend_data' && isDeletedCustomerId(target.id)) throw new DeletionFailure(409, 'deletion_internal_customer');
  const db = env.DB, id = deletionJournalId(target.kind, target.id);
  const prior = await deletionJournal(db, target.kind, target.id);
  if (prior?.action === 'deleted') return { deleted: true, replayed: true };
  const identityColumn = target.kind === 'friend_data' ? await customerDeletionIdentityColumn(db) : 'line_user_id';
  // 本人の移動実績があり、現在と同じ会社に属する店だけを削除範囲に含める。
  const bookingAccounts = await customerDeletionAccounts(db,target);
  if(!bookingAccounts) throw new DeletionFailure(409,'deletion_account_scope_conflict');
  const {scopeJson,acrossAccounts} = customerDeletionAccountScope(bookingAccounts);
  const unclassifiedChecks = target.kind==='friend_data' ? unclassifiedCustomerChecks(scopeJson) : [];
  for(const check of unclassifiedChecks) if(await db.prepare(check).bind(target.id,target.lineUserId ?? '').first()) throw new DeletionFailure(409,'deletion_unclassified_personal_data');
  const workflowCondition = acrossAccounts(customerWorkflowCondition(identityColumn).replace('owner.line_account_id=?3', 'owner.line_account_id IS CURRENT_ACCOUNT').replace('FROM friends WHERE id=?1 AND line_account_id=?3', 'FROM friends WHERE id=?1 AND line_account_id IS CURRENT_ACCOUNT')).replace(/CURRENT_ACCOUNT/g, '?3');
  if (target.kind === 'friend_data' && !await db.prepare(`SELECT id FROM friends
    WHERE id=? AND ${identityColumn} IS ? AND line_account_id IS ?`)
    .bind(target.id,target.lineUserId ?? null,target.accountId).first()) {
    throw new DeletionFailure(409, 'deletion_identity_conflict');
  }
  // 紹介者本人も金融上の参照を匿名化して残す。
  const deletingAffiliate = target.kind === 'friend_data' && !!await db.prepare('SELECT 1 FROM affiliates WHERE friend_id=? LIMIT 1').bind(target.id).first();
  const preserveRewards = target.kind === 'friend_data';
  const conditions = conditionsFor(target, identityColumn, preserveRewards);
  if (target.kind === 'friend_data') {
    for (const table of Object.keys(conditions)) {
      conditions[table] = acrossAccounts(conditions[table].replace(`f.line_account_id = ?3 AND f.${identityColumn} = ?2`, `f.line_account_id IS CURRENT_ACCOUNT AND f.${identityColumn} = ?2`)).replace(/CURRENT_ACCOUNT/g, '?3');
    }
    const ambiguous = await db.prepare(`SELECT 1 FROM friends WHERE id<>?1 AND ${identityColumn}=?2 AND line_account_id IN (SELECT value FROM json_each(${scopeJson})) LIMIT 1`).bind(target.id,target.lineUserId ?? '').first();
    if (ambiguous) throw new DeletionFailure(409,'deletion_previous_account_customer');
  }
  const params = target.kind === 'friend_data' ? [target.id, target.lineUserId ?? '', target.accountId] : [target.id];
  if (target.kind === 'friend_data') {
    const columns = (await db.prepare('PRAGMA table_info(rt_reservations)').all<{ name: string }>()).results;
    if (!columns.some(column => column.name === 'customer_anonymized')) throw new DeletionFailure(409, 'deletion_schema_approval_required');
    const notices = conditions.rt_customer_notice_outbox;
    const conflict = await db.prepare(`SELECT 1 FROM rt_customer_notice_outbox WHERE ${notices} AND line_uid <> ?2 LIMIT 1`).bind(...params).first();
    const ambiguousWaitlist = await db.prepare(`SELECT 1 FROM rt_reservations JOIN rt_seat_waitlist w ON w.id=rt_reservations.waitlist_entry_id WHERE ${conditions.rt_reservations} AND (w.store_id <> rt_reservations.store_id OR w.line_uid IS NOT ?2) LIMIT 1`).bind(...params).first();
    const waitlistOtherReservation = await db.prepare(`SELECT 1 FROM rt_seat_waitlist WHERE ${conditions.rt_seat_waitlist} AND EXISTS (SELECT 1 FROM rt_reservations r WHERE r.waitlist_entry_id=rt_seat_waitlist.id AND (r.store_id <> rt_seat_waitlist.store_id OR r.line_uid IS NOT ?2)) LIMIT 1`).bind(...params).first();
    if (conflict || ambiguousWaitlist || waitlistOtherReservation) throw new DeletionFailure(409, 'deletion_identity_conflict');
    const sending = await db.prepare(`SELECT 1 FROM rt_customer_notice_outbox WHERE ${notices} AND sent_at IS NULL AND julianday(lease_until) > julianday('now') LIMIT 1`).bind(...params).first();
    const activeWaitlist = await db.prepare(`SELECT 1 FROM rt_seat_waitlist WHERE ${conditions.rt_seat_waitlist} AND (status IN ('waiting','invited') OR julianday(notification_claim_until) > julianday('now')) LIMIT 1`).bind(...params).first();
    if (activeWaitlist) throw new DeletionFailure(409, 'deletion_waitlist_active');
    if (sending) throw new DeletionFailure(409, 'deletion_in_progress');
  }
  // 未適用・途中の移行では削除意図や R2 を変更する前に止める。SQL 識別子は承認済みの保持参照だけを使う。
  if (target.kind === 'friend_data') {
    for(const table of ['booking_payments','booking_audit_logs','restaurant_reservation_payments']) {
      const columns=(await db.prepare(`PRAGMA table_info(${q(table)})`).all<{name:string}>()).results;
      if(!columns.some(column=>column.name==='customer_redacted_at')) throw new DeletionFailure(409,'deletion_schema_approval_required');
    }
    for (const accountId of bookingAccounts) if(await db.prepare(restaurantPaymentDeletionBlocked).bind(accountId,target.id).first()) throw new DeletionFailure(409,'deletion_restaurant_payment_pending');
    if (await db.prepare(SHOPPING_FEE_PENDING_SQL).bind(target.id).first()) throw new DeletionFailure(409, 'deletion_shopping_fee_pending');
    for (const [table, refs] of Object.entries(protectedGraph)) {
      const columns = (await db.prepare(`PRAGMA table_info(${q(table)})`).all<{ name: string; notnull: number }>()).results;
      const foreignKeys = (await db.prepare(`PRAGMA foreign_key_list(${q(table)})`).all<{ from: string; table: string; on_delete: string }>()).results;
      for (const ref of refs) for (const col of ref.columns) {
        // 月謝の固定契約は切り離さず、該当本人の削除だけを下の保持検査で止める。
        if(ref.mode==='restrict') {
          if(!foreignKeys.some(f=>f.from===col.column && f.table===ref.parent && f.on_delete==='RESTRICT')) throw new DeletionFailure(409,'deletion_schema_approval_required');
          continue;
        }
        if (!columns.some(c => c.name === `${col.column}_history`)
          || !columns.some(c => c.name === col.column && c.notnull === 0)
          || !foreignKeys.some(f => f.from === col.column && f.table === ref.parent && f.on_delete === 'SET NULL')) {
          throw new DeletionFailure(409, 'deletion_schema_approval_required');
        }
      }
    }
  }
  const protectedChecks = Object.entries(protectedGraph).flatMap(([table, refs]) => refs.flatMap(ref => {
    if (target.kind === 'friend_data' && ref.mode !== 'restrict') return [];
    const condition = target.kind === 'friend_data' ? acrossAccounts(friendDeletionCondition(ref.parent, new Set(), preserveRewards)) : conditions[ref.parent];
    if (!condition) return [];
    return [{ table, condition: `EXISTS (SELECT 1 FROM ${q(ref.parent)} WHERE ${condition} AND ${ref.columns.map(col => `${q(ref.parent)}.${q(col.parentColumn)} = ${q(table)}.${q(col.column)}`).join(' AND ')})` }];
  }));
  // 他の顧客の成果から参照される参加者を消す場合も、関係をたどって別顧客の記録まで消さない。
  if (target.kind === 'friend_data') {
    for (const [table, relation] of Object.entries(graph)) {
      if ((!preserveRewards || !CUSTOMER_REWARD_TABLES.has(table)) && relation.friendColumns.includes('friend_id')) protectedChecks.push({ table,
        condition: `(${conditions[table]}) AND ${q(table)}.friend_id IS NOT NULL AND ${q(table)}.friend_id <> ?1` });
    }
  }
  const preserved = protectedChecks.length ? await db.batch(protectedChecks.map(check => db.prepare(`SELECT 1 AS present FROM ${q(check.table)} WHERE ${check.condition} LIMIT 1`).bind(...(check.condition.includes('?3') ? params : [params[0]])))) : [];
  if (preserved.some((result, index) => result.results.length && protectedGraph[protectedChecks[index]!.table]?.some(ref => ref.mode === 'restrict'))) throw new DeletionFailure(409, 'deletion_monthly_contract_retained');
  if (preserved.some(result => result.results.length)) throw new DeletionFailure(409, 'deletion_schema_approval_required');
  const token = crypto.randomUUID();
  const acceptedAt=prior ? (prior.detail.acceptedAt ?? prior.accepted_at_ms) : Date.now();
  if(typeof acceptedAt!=='number'||!Number.isFinite(acceptedAt))throw new DeletionFailure(503,'deletion_retry_required');
  let recipientDigest:string|undefined;
  const recipientDigests:string[]=[];
  if(Date.now()<acceptedAt+CUSTOMER_WORKFLOW_WAIT_MS && target.kind==='friend_data' && target.accountId && target.lineUserId) {
    try { recipientDigest=await customerDestinationDigest(target.accountId,target.lineUserId); for (const accountId of bookingAccounts) if(accountId) recipientDigests.push(await customerDestinationDigest(accountId,target.lineUserId)); }
    catch(error) {
      if(error instanceof Error && error.message==='customer_deletion_hmac_secret_missing')throw new DeletionFailure(503,error.message);
      throw error;
    }
  }
  const detail: Detail = { accountId: target.accountId, acceptedAt, ...(target.formId ? { formId: target.formId } : {}),
    ...(recipientDigest ? {recipientDigest,recipientDigests}:{}), token, leaseUntil: Date.now() + 300_000 };
  // 同じ友だちに対する別の対象指定や二重押下を直列化する。
  await db.prepare(`INSERT OR IGNORE INTO operation_audit (id,target_kind,target_id,action,actor_id,friend_id,detail_json,created_at)
    SELECT ?, 'customer_deletion', ?, 'deleting', ?, ?, ?, ? WHERE NOT EXISTS (
      SELECT 1 FROM operation_audit WHERE target_kind = 'customer_deletion' AND action = 'deleting'
      AND friend_id = ? AND json_extract(detail_json,'$.leaseUntil') > ?)`)
    .bind(id, target.id, actorId, target.friendId, JSON.stringify(detail), new Date().toISOString(), target.friendId, Date.now()).run();
  const owned = await db.prepare(`UPDATE operation_audit SET action = 'deleting', actor_id = ?, detail_json = ?
    WHERE id = ? AND action <> 'deleted'
      AND (json_extract(detail_json,'$.token') = ? OR action = 'retryable' OR json_extract(detail_json,'$.leaseUntil') <= ?)
      AND NOT EXISTS (SELECT 1 FROM operation_audit other WHERE other.id <> ? AND other.target_kind = 'customer_deletion'
        AND other.friend_id = ? AND other.action = 'deleting' AND json_extract(other.detail_json,'$.leaseUntil') > ?)`)
    .bind(actorId, JSON.stringify(detail), id, token, Date.now(), id, target.friendId, Date.now()).run();
  if (owned.meta.changes !== 1) {
    if ((await deletionJournal(db, target.kind, target.id))?.action === 'deleted') return { deleted: true, replayed: true };
    throw new DeletionFailure(409, 'deletion_in_progress');
  }
  try {
    const snapshots: Snapshot[] = [];
    if (target.kind === 'friend_data' && await db.prepare("SELECT 1 FROM salon_visit_chart_photos WHERE friend_id=? AND purge_status='uploading' AND julianday(upload_expires_at)>julianday('now') LIMIT 1").bind(target.id).first()) throw new DeletionFailure(503, 'upload_lease_running');
    // R2待機/再試行中も受付から7日で消せるよう、本人の工程へ先に期限を付ける。
    if(target.kind==='friend_data')await db.prepare(`UPDATE workflow_steps
      SET customer_redaction_requested_at=COALESCE(customer_redaction_requested_at,?4) WHERE ${workflowCondition}`)
      .bind(target.id,target.lineUserId ?? null,target.accountId,acceptedAt).run();
    const workflowRows = target.kind === 'friend_data'
      ? (await db.prepare(`SELECT rowid AS rowid,status,input_json,result_json,customer_redaction_requested_at FROM workflow_steps WHERE ${workflowCondition}`)
        .bind(target.id, target.lineUserId ?? null, target.accountId).all<{rowid:number;status:string;input_json:string|null;result_json:string|null;customer_redaction_requested_at:number|null}>()).results
      : [];
    // DB 往復数が増え過ぎないよう、読取をまとめる。
    const entries = Object.entries(conditions);
    const results = await db.batch(entries.map(([table, condition]) => db.prepare(`SELECT rowid AS _delete_rowid, * FROM ${q(table)} WHERE ${condition}`).bind(...(condition.includes('?3') ? params : [params[0]]))));
    for (let i = 0; i < entries.length; i++) {
      const [table, condition] = entries[i];
      const rows = results[i].results as Snapshot['rows'];
      const columns = RETENTION_R2_KEY_COLUMNS.filter(entry => entry.table === table).map(entry => entry.column);
      snapshots.push({ table, condition, rows, keys: rows.flatMap(row => columns.flatMap(col => typeof row[col] === 'string' && row[col] ? [row[col] as string] : [])) });
    }
      if ((snapshots.find(snapshot=>snapshot.table==='bookings')?.rows ?? []).some(row=>typeof row.line_account_id!=='string' || !bookingAccounts.has(row.line_account_id)))
        throw new DeletionFailure(409,'deletion_account_scope_conflict');
    const stampDeletion=target.kind==='friend_data'?await stampCustomerDeletion(db,target.id,target.accountId!):null;
    const receiptState=target.kind==='friend_data' ? (await db.prepare(`SELECT b.id,EXISTS(SELECT 1 FROM audit_events e WHERE e.target_id=b.id AND e.action='affiliate.payout.received' AND e.result='success') AS received FROM affiliate_payout_batches b WHERE b.settlement_id IN(SELECT sl.settlement_id FROM affiliate_settlement_lines sl JOIN affiliates a ON a.id=sl.affiliate_id WHERE a.friend_id=?)`).bind(target.id).all<{id:string;received:number}>()).results : [];
    if(target.kind==='friend_data') {
      const batches=(await db.prepare(`SELECT DISTINCT b.id,b.line_account_id FROM affiliate_payout_batches b JOIN affiliate_settlement_lines sl ON sl.settlement_id=b.settlement_id JOIN affiliates a ON a.id=sl.affiliate_id WHERE a.friend_id=?`).bind(target.id).all<{id:string;line_account_id:string}>()).results;
      for(const batch of batches) {
        if(!env.IMAGES) throw new DeletionFailure(503,'deletion_retry_required');
        await deletePayoutCsvFiles(env.IMAGES,batch.line_account_id,batch.id);
      }
    }
    const paidStatements=target.kind==='friend_data'?await prepareRedactedStatements(db,target.id):[];
    if(paidStatements.length && !env.IMAGES?.put)throw new DeletionFailure(503,'deletion_retry_required');
    const keys = [...new Set(snapshots.flatMap(snapshot => snapshot.keys))];
    if (keys.length && !env.IMAGES) throw new DeletionFailure(503, 'deletion_retry_required');
    // R2 の削除は冪等なので、全削除が成功するまで DB のキーを残して再試行可能にする。
    for (let offset = 0; offset < keys.length; offset += 100) await env.IMAGES!.delete(keys.slice(offset, offset + 100));
    const redactedFiles=paidStatements.length?await writeRedactedStatements(db,env.IMAGES!.put!.bind(env.IMAGES),paidStatements):[];
    const guard = (condition: string, values: unknown[]) => {
      let cursor = 0;
      const bindings: unknown[] = [];
      const normalized = condition.replace(/\?(\d+)?/g, (_, n: string | undefined) => {
        bindings.push(values[n ? Number(n) - 1 : cursor++]); return '?';
      });
      return db.prepare(`UPDATE operation_audit SET target_kind = CASE WHEN (${normalized}) THEN 'customer_deletion' ELSE NULL END WHERE id = ?`).bind(...bindings, id);
    };
    const statements = [db.prepare('PRAGMA defer_foreign_keys = ON'), guard("action = 'deleting' AND json_extract(detail_json, '$.token') = ?", [token])];
    if (target.kind === 'friend_data') {
      for(const check of unclassifiedChecks) statements.push(guard(`NOT EXISTS (${check})`,[target.id,target.lineUserId ?? '']));
      for (const sql of customerWebhookRedactions(scopeJson)) statements.push(db.prepare(sql).bind(target.id,target.lineUserId ?? ''));
      for (const accountId of bookingAccounts) statements.push(restaurantPaymentDeletionFence(db,accountId,target.id));
      statements.push(guard(`NOT EXISTS (${SHOPPING_FEE_PENDING_SQL})`, [target.id]));
      statements.push(guard('EXISTS(SELECT 1 FROM affiliates WHERE friend_id=?) = ?', [target.id, deletingAffiliate ? 1 : 0]));
      statements.push(guard(`NOT EXISTS (SELECT 1 FROM friends WHERE id<>?1 AND ${identityColumn}=?2 AND line_account_id IN (SELECT value FROM json_each(${scopeJson})))`, [target.id,target.lineUserId ?? '']));
      statements.push(guard(`NOT EXISTS (SELECT 1 FROM account_handover_moves m JOIN line_accounts src ON src.id=m.from_account_id JOIN line_accounts dst ON dst.id=m.to_account_id JOIN line_accounts current ON current.id=?3
        WHERE m.friend_id=?1 AND m.tenant_id=COALESCE(current.tenant_id,'00000000-0000-4000-8000-000000000001')
          AND COALESCE(src.tenant_id,'00000000-0000-4000-8000-000000000001')=m.tenant_id AND COALESCE(dst.tenant_id,'00000000-0000-4000-8000-000000000001')=m.tenant_id
          AND (m.from_account_id NOT IN (SELECT value FROM json_each(${scopeJson})) OR m.to_account_id NOT IN (SELECT value FROM json_each(${scopeJson}))))`,params));
      statements.push(guard(`NOT EXISTS (SELECT 1 FROM json_each(${scopeJson}) expected LEFT JOIN line_accounts a ON a.id=expected.value
        JOIN line_accounts current ON current.id=?3 WHERE a.id IS NULL OR COALESCE(a.tenant_id,'00000000-0000-4000-8000-000000000001')<>COALESCE(current.tenant_id,'00000000-0000-4000-8000-000000000001')
        OR (a.id<>current.id AND NOT EXISTS(SELECT 1 FROM account_handover_moves m WHERE m.friend_id=?1
          AND (m.from_account_id=a.id OR m.to_account_id=a.id) AND m.tenant_id=COALESCE(current.tenant_id,'00000000-0000-4000-8000-000000000001'))))`,params));
      statements.push(guard("NOT EXISTS (SELECT 1 FROM salon_visit_chart_photos WHERE friend_id=? AND purge_status='uploading' AND julianday(upload_expires_at)>julianday('now'))", [target.id]));
      const workflowParams = [target.id, target.lineUserId ?? null, target.accountId];
      statements.push(guard(`EXISTS (SELECT 1 FROM friends WHERE id=?1 AND ${identityColumn} IS ?2 AND line_account_id IS ?3)`, workflowParams));
      const workflowIds = JSON.stringify(workflowRows.map(row => row.rowid));
      statements.push(guard(`(SELECT COUNT(*) FROM workflow_steps WHERE ${workflowCondition})=json_array_length(?4)
        AND NOT EXISTS (SELECT 1 FROM workflow_steps WHERE ${workflowCondition} AND rowid NOT IN (SELECT value FROM json_each(?4)))`, [...workflowParams,workflowIds]));
      statements.push(guard(`NOT EXISTS (SELECT 1 FROM json_each(?) expected LEFT JOIN workflow_steps actual ON actual.rowid=json_extract(expected.value,'$.rowid')
        WHERE actual.rowid IS NULL OR actual.status IS NOT json_extract(expected.value,'$.status')
          OR actual.input_json IS NOT json_extract(expected.value,'$.input_json') OR actual.result_json IS NOT json_extract(expected.value,'$.result_json')
          OR actual.customer_redaction_requested_at IS NOT json_extract(expected.value,'$.customer_redaction_requested_at'))`, [JSON.stringify(workflowRows)]));
      if (workflowRows.length) statements.push(db.prepare(`UPDATE workflow_steps SET customer_redaction_requested_at=COALESCE(customer_redaction_requested_at,?),
        status=CASE WHEN status IN ('running','unknown') THEN status ELSE 'canceled' END,
        input_json=CASE WHEN status IN ('running','unknown') THEN input_json ELSE ${redactedWorkflowInput} END,
        result_json=CASE WHEN status IN ('running','unknown') THEN result_json ELSE json_patch(json_object('redacted',json('true'),'previousStatus',status,
          'requestId',CASE WHEN json_valid(result_json) THEN CASE WHEN json_type(result_json,'$.requestId')='text'
            AND length(json_extract(result_json,'$.requestId')) BETWEEN 1 AND 128
            AND json_extract(result_json,'$.requestId') NOT GLOB '*[^A-Za-z0-9_-]*'
            THEN json_extract(result_json,'$.requestId') ELSE NULL END ELSE NULL END),${stripeAccountingPatch}) END,
        error_code=CASE WHEN status IN ('running','unknown') THEN error_code ELSE 'customer_deleted' END,
        next_attempt_at=CASE WHEN status IN ('running','unknown') THEN next_attempt_at ELSE NULL END,
        updated_at=? WHERE rowid IN (SELECT value FROM json_each(?))`).bind(acceptedAt,Date.now(),workflowIds));
    }
    // R2 待機中に追加された保持対象を、連動削除で失わないようにする。
    for (const check of protectedChecks) statements.push(guard(`NOT EXISTS (SELECT 1 FROM ${q(check.table)} WHERE ${check.condition})`, check.condition.includes('?3') ? params : [params[0]]));
    // R2 待機中に増えたファイルや子行も、再試行で到達できる形を保つ。
    for (const snapshot of snapshots) {
      const rowids = JSON.stringify(snapshot.rows.map(row => row._delete_rowid));
      const bound = snapshot.condition.includes('?3') ? params : [params[0]];
      const condition = snapshot.condition.replace(/\?([123])/g, (_, n: string) => `?${Number(n)}`);
      const slot = bound.length + 1;
      statements.push(guard(`(SELECT COUNT(*) FROM ${q(snapshot.table)} WHERE ${condition}) = json_array_length(?${slot})
        AND NOT EXISTS (SELECT 1 FROM ${q(snapshot.table)} WHERE ${condition} AND rowid NOT IN (SELECT value FROM json_each(?${slot})))`, [...bound, rowids]));
      // キー交換に加え回答・友だちの付替も検出する。照合のスナップショット値は一時バインドだけとし、台帳へ保存しない。
      const first = snapshot.rows[0];
      const candidates = ['id', 'line_user_id', 'line_account_id', 'form_id', 'submission_id',
        ...(snapshot.table === 'line_message_unsends' ? ['source_user_id', 'line_message_account_key'] : []),
        ...(snapshot.table === 'salon_visit_chart_photos' ? ['purge_status','upload_expires_at','chart_id','scan_id'] : []),
        ...(snapshot.table === 'rt_reservations' ? ['line_uid', 'store_id', 'customer_version', 'updated_at', 'waitlist_entry_id', 'inbound_email_id', 'customer_anonymized'] : []),
        ...(snapshot.table === 'rt_customer_notice_outbox' ? ['reservation_id', 'line_uid', 'valid', 'sent_at', 'lease_until', 'lease_token'] : []),
        ...(snapshot.table === 'rt_seat_waitlist' ? ['store_id', 'line_uid', 'status', 'identity_key', 'updated_at', 'notification_claim_until'] : []),
        ...(graph[snapshot.table]?.friendColumns ?? []),
        ...(graph[snapshot.table]?.references.flatMap(ref => ref.columns.map(col => col.column)) ?? []),
        ...RETENTION_R2_KEY_COLUMNS.filter(entry => entry.table === snapshot.table).map(entry => entry.column)];
      const columns = [...new Set(preserveRewards && CUSTOMER_REWARD_TABLES.has(snapshot.table) ? Object.keys(first ?? {}).filter(col => col !== '_delete_rowid') : candidates)].filter(col => first && Object.hasOwn(first, col));
      if(columns.length){
        let chunk: unknown[]=[];let bytes=2;
        const flush=()=>{if(!chunk.length)return;statements.push(guard(`NOT EXISTS (SELECT 1 FROM json_each(?) expected LEFT JOIN ${q(snapshot.table)} actual
          ON actual.rowid = json_extract(expected.value,'$.rowid') WHERE ${columns.map(col => `actual.${q(col)} IS NOT json_extract(expected.value,'$.values.${col}')`).join(' OR ')})`,[JSON.stringify(chunk)]));chunk=[];bytes=2;};
        for(const row of snapshot.rows){
          const expected={rowid:row._delete_rowid,values:Object.fromEntries(columns.map(col=>[col,row[col] ?? null]))};
          const size=new TextEncoder().encode(JSON.stringify(expected)).length+1;
          if(bytes+size>512_000)flush();
          chunk.push(expected);bytes+=size;
        }
        flush();
      }
    }
    if (target.kind === 'friend_data') {
      statements.push(db.prepare(`DELETE FROM operation_request_receipts WHERE action=?2 AND (resource_id IN (SELECT id FROM salon_visit_charts WHERE friend_id=?1) OR resource_id=?1)`).bind(target.id,SALON_VISIT_CHART_CREATE_ACTION));
      statements.push(db.prepare(`UPDATE audit_events SET source_id=NULL,target_id=NULL,
        before_json=CASE WHEN before_json IS NULL THEN NULL ELSE json_remove(CASE WHEN json_valid(before_json) THEN before_json ELSE '{}' END,'$.friendId','$.chartId','$.photoId','$.bookingId','$.staffId') END,
        after_json=CASE WHEN after_json IS NULL THEN NULL ELSE json_patch(json_remove(CASE WHEN json_valid(after_json) THEN after_json ELSE '{}' END,'$.friendId','$.chartId','$.photoId','$.bookingId','$.staffId'),'{"customerRedacted":true}') END
        WHERE line_account_id IN (SELECT ?1 UNION SELECT line_account_id FROM salon_visit_charts WHERE friend_id=?2 UNION SELECT line_account_id FROM salon_friend_chart_notes WHERE friend_id=?2 UNION SELECT line_account_id FROM salon_visit_chart_photos WHERE friend_id=?2 UNION SELECT account_id FROM (SELECT from_account_id AS account_id FROM account_handover_moves WHERE friend_id=?2 UNION SELECT to_account_id AS account_id FROM account_handover_moves WHERE friend_id=?2))
          AND action GLOB 'salon_chart*' AND (target_id=?2
          OR json_extract(CASE WHEN json_valid(after_json) THEN after_json ELSE '{}' END,'$.friendId')=?2 OR json_extract(CASE WHEN json_valid(before_json) THEN before_json ELSE '{}' END,'$.friendId')=?2
          OR target_id IN (SELECT id FROM salon_visit_charts WHERE friend_id=?2)
          OR target_id IN (SELECT id FROM salon_visit_chart_photos WHERE friend_id=?2))`).bind(target.accountId,target.id));
    }
    if(stampDeletion)statements.push(...stampDeletion.statements);
    for(const receipt of receiptState)statements.push(guard(`EXISTS(SELECT 1 FROM audit_events WHERE target_id=?1 AND action='affiliate.payout.received' AND result='success')=?2`,[receipt.id,receipt.received]));
    const byTable = new Map(snapshots.map(snapshot => [snapshot.table, snapshot]));
    if (target.kind === 'friend_data') {
      const reservations = JSON.stringify(byTable.get('rt_reservations')!.rows.map(row => row._delete_rowid));
      const reservationVersions = JSON.stringify(byTable.get('rt_reservations')!.rows.map(row => ({ rowid: row._delete_rowid, version: row.customer_version })));
      const notices = JSON.stringify(byTable.get('rt_customer_notice_outbox')!.rows.map(row => row._delete_rowid));
      const waitlist = JSON.stringify(byTable.get('rt_seat_waitlist')!.rows.map(row => row._delete_rowid));
      // 送信が処理中なら確定しない。送信処理の claim と同じ lease を原子的に確認する。
      statements.push(guard(`NOT EXISTS (SELECT 1 FROM rt_customer_notice_outbox WHERE rowid IN (SELECT value FROM json_each(?1)) AND (line_uid <> ?2 OR (sent_at IS NULL AND julianday(lease_until) > julianday('now'))))`, [notices, target.lineUserId ?? '']));
      statements.push(guard(`NOT EXISTS (SELECT 1 FROM rt_reservations r JOIN rt_seat_waitlist w ON w.id=r.waitlist_entry_id WHERE r.rowid IN (SELECT value FROM json_each(?1)) AND (w.store_id <> r.store_id OR w.line_uid IS NOT ?2 OR w.status IN ('waiting','invited') OR julianday(w.notification_claim_until) > julianday('now')))`, [reservations, target.lineUserId ?? '']));
      statements.push(guard(`NOT EXISTS (SELECT 1 FROM rt_seat_waitlist WHERE rowid IN (SELECT value FROM json_each(?)) AND (status IN ('waiting','invited') OR julianday(notification_claim_until) > julianday('now')))`, [waitlist]));
      statements.push(guard(`NOT EXISTS (SELECT 1 FROM rt_seat_waitlist w JOIN rt_reservations r ON r.waitlist_entry_id=w.id WHERE w.rowid IN (SELECT value FROM json_each(?1)) AND (r.store_id <> w.store_id OR r.line_uid IS NOT ?2))`, [waitlist, target.lineUserId ?? '']));
      // 匿名化で自動生成される changed イベント以外を誤って消さない。
      statements.push(guard(`NOT EXISTS (SELECT 1 FROM json_each(?) j JOIN rt_reservations r ON r.rowid=json_extract(j.value,'$.rowid') JOIN rt_reservation_events e ON e.reservation_id=r.id AND e.reservation_version=json_extract(j.value,'$.version')+1 AND e.event_type='restaurant.reservation.changed')`, [reservationVersions]));
      statements.push(db.prepare(`UPDATE line_message_unsends SET source_user_id = NULL WHERE rowid IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(byTable.get('line_message_unsends')!.rows.map(row => row._delete_rowid))));
      statements.push(db.prepare(`UPDATE rt_customer_notice_outbox SET line_uid = '', message = '', valid = 0, lease_until = NULL, lease_token = NULL WHERE rowid IN (SELECT value FROM json_each(?))`).bind(notices));
      statements.push(db.prepare(`UPDATE rt_seat_waitlist SET customer_name = '削除済みのお客さま', customer_phone = NULL, line_uid = NULL, identity_key = 'deleted:' || id WHERE rowid IN (SELECT value FROM json_each(?))`).bind(waitlist));
      statements.push(db.prepare(`UPDATE rt_reservations SET customer_anonymized = 1, customer_name = '削除済みのお客さま', customer_phone = NULL, line_uid = NULL, allergy_note = NULL, note = NULL, staff_memo = NULL, cancel_reason = NULL,
        dining_snapshot_json = CASE WHEN dining_snapshot_json IS NULL THEN NULL ELSE json_object('courseId',json_extract(CASE WHEN json_valid(dining_snapshot_json) THEN dining_snapshot_json ELSE '{}' END,'$.courseId'),'courseAllergens',json_extract(CASE WHEN json_valid(dining_snapshot_json) THEN dining_snapshot_json ELSE '{}' END,'$.courseAllergens')) END
        WHERE rowid IN (SELECT value FROM json_each(?))`).bind(reservations));
      const generatedEvents = `SELECT e.id FROM json_each(?) j JOIN rt_reservations r ON r.rowid=json_extract(j.value,'$.rowid') AND r.customer_version=json_extract(j.value,'$.version')+1 JOIN rt_reservation_events e ON e.reservation_id=r.id AND e.reservation_version=r.customer_version AND e.event_type='restaurant.reservation.changed'`;
      statements.push(db.prepare(`DELETE FROM rt_reservation_event_receipts WHERE event_id IN (${generatedEvents})`).bind(reservationVersions));
      statements.push(db.prepare(`DELETE FROM rt_reservation_events WHERE id IN (${generatedEvents})`).bind(reservationVersions));
      for (const accountId of bookingAccounts) {
        statements.push(...financialRedactionStatements(db,accountId,target.id,(byTable.get('bookings')?.rows ?? []).filter(row=>row.line_account_id===accountId).map(row=>String(row.id))));
      }
      if (preserveRewards) statements.push(db.prepare("UPDATE engagement_events SET subject_user_id=CASE WHEN subject_friend_id=?1 THEN NULL ELSE subject_user_id END, actor_user_id=CASE WHEN actor_friend_id=?1 THEN NULL ELSE actor_user_id END, subject_friend_id=CASE WHEN subject_friend_id=?1 THEN NULL ELSE subject_friend_id END, actor_friend_id=CASE WHEN actor_friend_id=?1 THEN NULL ELSE actor_friend_id END WHERE source='affiliate_conversion' AND (subject_friend_id=?1 OR actor_friend_id=?1)").bind(target.id));
      if (preserveRewards) statements.push(...await preserveCustomerRewards(db,target.accountId,target.id,byTable.get('conversion_events')?.rows ?? [],guard));
      statements.push(...anonymizeAffiliates(db,byTable.get('affiliates')?.rows ?? [],actorId));
      statements.push(...redactedFiles);
    }
    for (const table of childFirst(Object.keys(conditions))) {
      if (preserveRewards && (CUSTOMER_REWARD_TABLES.has(table) || table === 'affiliates')) continue;
      if (target.kind === 'friend_data' && ['line_message_unsends', 'rt_reservations', 'rt_customer_notice_outbox', 'rt_seat_waitlist'].includes(table)) continue;
      const snapshot = byTable.get(table)!;
      if (snapshot.rows.length) statements.push(db.prepare(`DELETE FROM ${q(table)} WHERE rowid IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(snapshot.rows.filter(row=>table!=='visit_stamp_wallets'||!stampDeletion?.preservedWalletRows.has(row._delete_rowid)).map(row => row._delete_rowid))));
    }
    const formIds = [...new Set(byTable.get('form_submissions')!.rows.map(row => row.form_id as string))];
    for (const formId of formIds) statements.push(db.prepare(`UPDATE forms SET submit_count = (SELECT COUNT(*) FROM form_submissions WHERE form_id = ? AND is_test = 0) WHERE id = ?`).bind(formId, formId));
    // 本人とは断定できない候補の件数だけを残す。名前・電話や LINE ID は監査に書かない。
    let unlinkedCandidates: Detail['unlinkedCandidates'];
    if (target.kind === 'friend_data') {
      const counts = await db.batch([
        db.prepare("SELECT COUNT(*) AS n FROM line_message_unsends WHERE ? IS NOT NULL AND ? <> '' AND source_user_id = ? AND line_message_account_key LIKE 'destination:%'").bind(target.accountId, target.lineUserId ?? '', target.lineUserId ?? ''),
        db.prepare("SELECT COUNT(*) AS n FROM rt_reservations r JOIN rt_stores s ON s.id=r.store_id WHERE ? IS NOT NULL AND s.line_account_id = ? AND (r.line_uid IS NULL OR trim(r.line_uid)='') AND r.customer_name <> '削除済みのお客さま'").bind(target.accountId, target.accountId),
      ]);
      const malformed = await db.prepare(`SELECT (SELECT COUNT(*) FROM outgoing_webhook_deliveries WHERE line_account_id IN (SELECT value FROM json_each(${scopeJson})) AND NOT json_valid(body_json)) + (SELECT COUNT(*) FROM webhook_interaction_logs WHERE line_account_id IN (SELECT value FROM json_each(${scopeJson})) AND request_body_json IS NOT NULL AND NOT json_valid(request_body_json)) + (SELECT COUNT(*) FROM event_booking_transition_runs r WHERE r.line_account_id IN (SELECT value FROM json_each(${scopeJson})) AND NOT json_valid(r.input_snapshot) AND NOT EXISTS (SELECT 1 FROM event_bookings b WHERE b.friend_id=?1 AND b.line_account_id=r.line_account_id AND b.id IN (r.booking_id,r.booking_id_history))) + (SELECT COUNT(*) FROM style_analytics_results WHERE line_account_id IN (SELECT value FROM json_each(${scopeJson})) AND NOT json_valid(selection_json)) AS n`).bind(target.id).first<{n:number}>();
      unlinkedCandidates = { malformedJsonRows: malformed?.n ?? 0, legacyDestinationMatchingLineId: Number((counts[0].results[0] as {n:number}).n), accountReservationsWithoutLineId: Number((counts[1].results[0] as {n:number}).n), reservationsWithRawEmail: byTable.get('rt_reservations')!.rows.filter(row => row.inbound_email_id != null).length };
    }
    const anonymousTables = target.kind === 'friend_data' ? new Set(['line_message_unsends', 'rt_reservations', 'rt_customer_notice_outbox', 'rt_seat_waitlist']) : new Set<string>();
    const completed: Detail = { ...detail, completedAt: new Date().toISOString(), rows: snapshots.reduce((sum, s) => sum + (anonymousTables.has(s.table) || (preserveRewards && CUSTOMER_REWARD_TABLES.has(s.table)) ? 0 : s.rows.length), 0), anonymizedRows: snapshots.reduce((sum, s) => sum + (anonymousTables.has(s.table) ? s.rows.length : 0), 0), ...(unlinkedCandidates ? { unlinkedCandidates } : {}),
      preservedRows: preserveRewards ? snapshots.reduce((sum,s)=>sum+(CUSTOMER_REWARD_TABLES.has(s.table)?s.rows.length:0),0) : 0,
      workflowPendingIds:workflowRows.filter(row=>row.status==='running'||row.status==='unknown').map(row=>row.rowid),
      workflowPendingAtDeletion:workflowRows.filter(row=>row.status==='running'||row.status==='unknown').length };
    statements.push(db.prepare("UPDATE operation_audit SET action = 'deleted', detail_json = ? WHERE id = ? AND json_extract(detail_json,'$.token') = ?").bind(JSON.stringify(completed), id, token));
    const account = target.accountId ? await db.prepare('SELECT tenant_id FROM line_accounts WHERE id = ?').bind(target.accountId).first<{ tenant_id: string | null }>() : null;
    statements.push(auditEventStatement(db, { id, sourceKind: 'operation_audit', sourceId: id,
      tenantId: account?.tenant_id, lineAccountId: target.accountId, category: 'business', actorPrincipalId: actorId,
      action: `customer.${target.kind}.deleted`, targetKind: target.kind, targetId: target.id, result: 'success',
      after: { deletedRows: completed.rows }, createdAt: completed.completedAt, retentionClass: 'general' }));
    await db.batch(statements);
    return { deleted: true, replayed: false };
  } catch (error) {
    // 記録は固定コードに限り、顧客本文・ファイル名・キー・外部エラーをログへ出さない。
    await db.prepare("UPDATE operation_audit SET action = 'retryable' WHERE id = ? AND action = 'deleting' AND json_extract(detail_json,'$.token') = ?").bind(id, token).run().catch(() => {});
    if(/restaurant_payment_(operation_required|deletion_pending)/.test(String(error))) throw new DeletionFailure(409,'deletion_restaurant_payment_pending');
    if(error instanceof DeletionFailure && error.status===409) throw error;
    if(target.kind==='friend_data'&&await db.prepare(restaurantPaymentDeletionBlocked).bind(target.accountId,target.id).first().catch(()=>null))throw new DeletionFailure(409,'deletion_restaurant_payment_pending');
    if(target.kind==='friend_data'&&await db.prepare(SHOPPING_FEE_PENDING_SQL).bind(target.id).first().catch(()=>null))throw new DeletionFailure(409,'deletion_shopping_fee_pending');
    throw new DeletionFailure(503, 'deletion_retry_required');
  }
}
