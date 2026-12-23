import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { getStaffById, jstNow } from '@line-crm/db';
import { readAuthenticatedStaffRecord } from '../lib/authenticated-staff-record.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';

/*
 * 複製を1回の batch で確定する共通の手順。
 *
 * - 元の行・参照の検査は batch の前に済ませ、読んだ時の版を batch の先頭の文で照合する。
 *   版・店・スタッフの権限が変わっていれば batch 全体が失敗し、何も残らない。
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
  /** 控えの分類。店まで含めた名前にして、別の店の控えと混ざらないようにする。 */
  action: string;
  key: string;
  /** 同じ鍵が別の内容に使い回されたことを見分けるための中身。 */
  content: unknown;
  staff: AuthenticatedStaff;
  lineAccountId: string | null;
};

export type DuplicatePlan = { resourceId: string; statements: D1PreparedStatement[] };

const CONFLICT_MARK = 'DUPLICATE_CONFLICT';
const conflict = () => new DuplicateRefused(409, 'duplicate_source_changed',
  '複製の途中で、元の内容か権限が変わったため、何も作りませんでした。画面を読み直してから、もう一度複製してください。');

/** 条件を満たさないと batch 全体を失敗させる文。 */
export function duplicateGuard(db: D1Database, condition: string, binds: unknown[]): D1PreparedStatement {
  return db.prepare(`SELECT json(CASE WHEN ${condition} THEN '{}' ELSE '${CONFLICT_MARK}' END)`).bind(...binds);
}

/** 認証した時のスタッフの役割・権限・担当の店が、書き込む瞬間もそのままであることを照合する。 */
async function staffGuard(db: D1Database, staff: AuthenticatedStaff, lineAccountId: string | null): Promise<D1PreparedStatement[]> {
  // 環境変数の鍵で入るオーナーには、スタッフの行が無い。
  if (staff.id === 'env-owner') return [];
  const member = readAuthenticatedStaffRecord(db, staff) ?? await getStaffById(db, staff.id);
  if (!member) throw new DuplicateRefused(403, 'forbidden', 'この機能を操作する権限がありません');
  const conditions = ['m.id = ?', 'm.is_active = 1'];
  const binds: unknown[] = [staff.id];
  for (const column of ['role', 'access_level', 'permission_keys', 'role_bundle', 'tenant_id', 'account_scope'] as const) {
    if (member[column] === undefined) continue;
    conditions.push(`m.${column} IS ?`);
    binds.push(member[column]);
  }
  return [duplicateGuard(db, `EXISTS (SELECT 1 FROM staff_members m WHERE ${conditions.join(' AND ')}
    AND (m.account_scope IS NOT 'accounts' OR EXISTS (
      SELECT 1 FROM staff_account_scopes x WHERE x.staff_id = m.id AND x.line_account_id = ?)))`, [...binds, lineAccountId])];
}

async function contentHash(content: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(content)));
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}

/**
 * 同じ鍵なら1回だけ複製する。prepare は元を読んで検査し、書く文を返す（ここでは書かない）。
 */
export async function runDuplicateOnce(
  db: D1Database,
  request: DuplicateRequest,
  prepare: () => Promise<DuplicatePlan>,
): Promise<{ resourceId: string; replayed: boolean }> {
  const hash = await contentHash(request.content);
  const recorded = async () => {
    const receipt = await db.prepare(
      `SELECT request_hash, resource_id FROM operation_request_receipts WHERE action = ? AND actor_id = ? AND idempotency_key = ?`,
    ).bind(request.action, request.staff.id, request.key).first<{ request_hash: string; resource_id: string }>();
    if (!receipt) return null;
    if (receipt.request_hash !== hash) {
      throw new DuplicateRefused(409, 'idempotency_conflict', '同じ操作の番号で別の複製が送られました。画面を読み直してから、もう一度複製してください。');
    }
    return { resourceId: receipt.resource_id, replayed: true };
  };
  const previous = await recorded();
  if (previous) return previous;
  try {
    const guards = await staffGuard(db, request.staff, request.lineAccountId);
    const plan = await prepare();
    await db.batch([
      ...guards,
      ...plan.statements,
      db.prepare(
        `INSERT INTO operation_request_receipts (action, actor_id, idempotency_key, request_hash, resource_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(request.action, request.staff.id, request.key, hash, plan.resourceId, jstNow()),
    ]);
    return { resourceId: plan.resourceId, replayed: false };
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
