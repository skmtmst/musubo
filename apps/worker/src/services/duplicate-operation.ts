import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { getStaffById, jstNow } from '@line-crm/db';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { readAuthenticatedStaffRecord } from '../lib/authenticated-staff-record.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { recordReads } from './recorded-reads.js';

/*
 * 複製を1回の batch で確定する共通の手順。
 *
 * - 権限を確かめた店を1つに固定し、元の読み直しと書き込みの両方で、元がその店にあることを照合する。
 * - 参照の検査は batch の前に済ませ、読んだ時の版と、検査が読んだ行の全部を batch の先頭の文で照合する。
 *   版・店・スタッフの権限・参照先のどれかが変わっていれば batch 全体が失敗し、何も残らない。
 * - 操作の鍵と作った物の ID を同じ batch で控える。返事が届かず送り直された時は、
 *   控えの ID を返し、もう1つ作らない。
 */

/** 複製を断る理由。画面へそのまま返す。 */
export class DuplicateRefused extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 410 | 422,
    readonly code: string,
    message: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export type DuplicateRequest = {
  kind: 'scenario' | 'scenario_step' | 'reminder';
  key: string;
  /** 同じ鍵が別の内容に使い回されたことを見分けるための中身。 */
  content: unknown;
  staff: AuthenticatedStaff;
  /** 権限を確かめた店。null は全店共通。 */
  lineAccountId: string | null;
};

/** origin は、元のどちらの版を写したか。控えに残し、送り直しにも同じ値を返す。 */
export type DuplicateOrigin = 'draft' | 'published';
export type DuplicatePlan = { resourceId: string; statements: D1PreparedStatement[]; origin?: DuplicateOrigin };
export type DuplicateResult = { resourceId: string; origin: DuplicateOrigin; replayed: boolean };

/** 控えは「人＋鍵」で1つに決める。口・店・元・名前の違いを中身として比べ、違えば断る。 */
const RECEIPT_ACTION = 'duplicate';
const CONFLICT_MARK = 'DUPLICATE_CONFLICT';
const conflict = () => new DuplicateRefused(409, 'duplicate_source_changed',
  '複製の途中で、元の内容か権限が変わったため、何も作りませんでした。画面を読み直してから、もう一度複製してください。');

const MAX_BINDS = 100;
const MAX_SQL_BYTES = 100_000;
const MAX_ROW_BYTES = 2_000_000;
/** 1回の batch にまとめて流す文の数。分けて流すと、途中までの物が残りうる。 */
const MAX_BATCH_STATEMENTS = 2_000;
const bytesOf = (value: unknown) => typeof value === 'string' ? new TextEncoder().encode(value).length : 8;

const tooLarge = () => new DuplicateRefused(422, 'duplicate_too_large',
  '1回で写せる量を超えているため、複製できません。元の内容を短くするか、分けてから複製してください。');

/** D1 の上限（束縛100・1文100KB・1行2MB）を超える文は、書く前に断る。 */
export function boundStatement(db: D1Database, sql: string, binds: unknown[]): D1PreparedStatement {
  if (binds.length > MAX_BINDS || bytesOf(sql) > MAX_SQL_BYTES || binds.reduce<number>((sum, value) => sum + bytesOf(value), 0) > MAX_ROW_BYTES) {
    throw tooLarge();
  }
  return db.prepare(sql).bind(...binds);
}

/** 条件を満たさないと batch 全体を失敗させる文。source は条件の中で seen と呼べる問い合わせ。 */
export function duplicateGuard(db: D1Database, condition: string, binds: unknown[], source?: string): D1PreparedStatement {
  return boundStatement(db, `${source ? `WITH seen AS (${source}) ` : ''}SELECT json(CASE WHEN ${condition} THEN '{}' ELSE '${CONFLICT_MARK}' END)`, binds);
}

/** 認証した時のスタッフの役割・権限・担当の店が、書き込む瞬間もそのままであることを照合する。 */
async function staffGuard(db: D1Database, staff: AuthenticatedStaff, lineAccountId: string | null): Promise<D1PreparedStatement[]> {
  const guards = lineAccountId === null ? [] : [duplicateGuard(db,
    'EXISTS (SELECT 1 FROM line_accounts WHERE id = ? AND COALESCE(tenant_id, ?) = ?)',
    [lineAccountId, DEFAULT_TENANT_ID, staff.tenantId ?? DEFAULT_TENANT_ID])];
  // 環境変数の鍵で入るオーナーには、スタッフの行が無い。
  if (staff.id === 'env-owner') return guards;
  const member = readAuthenticatedStaffRecord(db, staff) ?? await getStaffById(db, staff.id);
  if (!member) throw new DuplicateRefused(403, 'forbidden', 'この機能を操作する権限がありません');
  const conditions = ['m.id = ?', 'm.is_active = 1'];
  const binds: unknown[] = [staff.id];
  for (const column of ['role', 'access_level', 'permission_keys', 'role_bundle', 'tenant_id', 'account_scope'] as const) {
    if (member[column] === undefined) continue;
    conditions.push(`m.${column} IS ?`);
    binds.push(member[column]);
  }
  return [...guards, duplicateGuard(db, `EXISTS (SELECT 1 FROM staff_members m WHERE ${conditions.join(' AND ')}
    AND (m.account_scope IS NOT 'accounts' OR EXISTS (
      SELECT 1 FROM staff_account_scopes x WHERE x.staff_id = m.id AND x.line_account_id = ?)))`, [...binds, lineAccountId])];
}

async function contentHash(content: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(content)));
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}

/**
 * 同じ鍵なら1回だけ複製する。prepare は元を読んで検査し、書く文を返す（ここでは書かない）。
 * 参照の検査には checks を渡す。そこで読んだ行は、書き込みの時にも同じであることを照合する。
 */
export async function runDuplicateOnce(
  db: D1Database,
  request: DuplicateRequest,
  prepare: (checks: D1Database) => Promise<DuplicatePlan>,
): Promise<DuplicateResult> {
  const hash = await contentHash([request.kind, request.lineAccountId, request.content]);
  const recorded = async () => {
    const receipt = await db.prepare(
      `SELECT request_hash, resource_id FROM operation_request_receipts WHERE action = ? AND actor_id = ? AND idempotency_key = ?`,
    ).bind(RECEIPT_ACTION, request.staff.id, request.key).first<{ request_hash: string; resource_id: string }>();
    if (!receipt) return null;
    if (receipt.request_hash !== hash) {
      throw new DuplicateRefused(409, 'idempotency_conflict', '同じ操作の番号で別の複製が送られました。画面を読み直してから、もう一度複製してください。');
    }
    const [resourceId, origin] = receipt.resource_id.split('#');
    return { resourceId, origin: origin === 'published' ? 'published' as const : 'draft' as const, replayed: true };
  };
  const previous = await recorded();
  if (previous) return previous;
  try {
    const guards = await staffGuard(db, request.staff, request.lineAccountId);
    const reads = recordReads(db);
    const plan = await prepare(reads.db);
    const statements = [
      ...guards,
      ...reads.unchanged((condition, binds, source) => duplicateGuard(db, condition, binds, source)),
      ...plan.statements,
      db.prepare(
        `INSERT INTO operation_request_receipts (action, actor_id, idempotency_key, request_hash, resource_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(RECEIPT_ACTION, request.staff.id, request.key, hash, plan.origin === 'published' ? `${plan.resourceId}#published` : plan.resourceId, jstNow()),
    ];
    if (statements.length > MAX_BATCH_STATEMENTS) throw tooLarge();
    await db.batch(statements);
    return { resourceId: plan.resourceId, origin: plan.origin ?? 'draft', replayed: false };
  } catch (cause) {
    // 同じ鍵の別の送信が先に書き終えていたら、その結果を返す。
    const raced = await recorded();
    if (raced) return raced;
    // 使っていたタグ・テンプレートなどが検査の後に消された時は、外部キーが止める。
    if (cause instanceof Error && !(cause instanceof DuplicateRefused)
      && /malformed JSON|FOREIGN KEY|UNIQUE constraint failed: scenario_steps/i.test(cause.message)) throw conflict();
    throw cause;
  }
}

export const duplicateSourceChanged = conflict;
