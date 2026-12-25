import { APPROVAL_NOTICE_PREFIX, APPROVAL_NOTICE_WAITING_CODE } from './affiliate-offers.js';
import { UNSYNCED_REWARD_OF_EVENT_SQL, UNSYNCED_REWARDS_SQL } from './affiliate-settlements.js';

/** 判断と報酬の記録が食い違う成果の1行。別の店の物は、店・案件・友だちの名前を持たない。 */
export interface UnsyncedRewardItem {
  eventId: string;
  /** この店の紹介者の名前。外れている時は null。 */
  affiliateName: string | null;
  amount: number;
  occurredAt: string;
  /** reversal は取り消しの反映待ち、approval は承認の反映待ち。 */
  kind: 'reversal' | 'approval';
  /** 成果地点と友だちの両方がこの店の時だけ入る。 */
  friendName: string | null;
  place: 'here' | 'other' | 'none';
  /** 残りの処理をやり直して直せるか。紹介者が外れた成果は直せない。 */
  fixable: boolean;
}

export const UNSYNCED_REWARD_LIST_LIMIT = 20;

/** 報酬を付けた紹介者が、今もその成果とこの店に付いているか。 */
const FIXABLE = `COALESCE(ce.affiliate_id = credit.affiliate_id AND a.id IS NOT NULL, 0)`;
const PLACE = `(SELECT CASE WHEN cp.line_account_id = credit.line_account_id THEN 'here' WHEN cp.line_account_id IS NOT NULL THEN 'other' END
           FROM conversion_points cp WHERE cp.id = ce.conversion_point_id)`;
const JOINED = UNSYNCED_REWARDS_SQL.replace('WHERE credit.organization_id',
  `LEFT JOIN affiliates a ON a.id = credit.affiliate_id AND a.tenant_id = credit.organization_id AND a.line_account_id = credit.line_account_id
       WHERE credit.organization_id`);

type Scope = { tenantId: string; lineAccountId: string };

/** 件数が減って、開いていたページが無くなった時は、最後のページを返す。0件と取り違えないため。 */
async function withinPages<T extends { count: number; items: unknown[] }>(page: number, read: (page: number) => Promise<T>): Promise<T & { page: number }> {
  const asked = Number.isSafeInteger(page) && page > 0 ? page : 1;
  const found = await read(asked);
  if (found.items.length > 0 || asked === 1) return { ...found, page: asked };
  const last = Math.max(1, Math.ceil((await read(1)).count / UNSYNCED_REWARD_LIST_LIMIT));
  return { ...await read(last), page: last };
}

/** 店の食い違いを、直せる物・新しい物から1ページずつ返す。数は全ページの件数。 */
export function listUnsyncedRewards(db: D1Database, scope: Scope, page = 1): Promise<{ count: number; unfixableCount: number; items: UnsyncedRewardItem[]; page: number }> {
  return withinPages(page, (at) => readUnsyncedRewards(db, scope, at));
}

async function readUnsyncedRewards(db: D1Database, scope: Scope, page: number): Promise<{ count: number; unfixableCount: number; items: UnsyncedRewardItem[] }> {
  const { results } = await db.prepare(
    `SELECT v.*, COUNT(*) OVER () AS total, SUM(v.fixable) OVER () AS fixable_total,
            CASE WHEN v.place = 'here' THEN (SELECT f.display_name FROM friends f WHERE f.id = v.friend_id AND f.line_account_id = v.line_account_id) END AS friend_name
       FROM (SELECT ce.id, ce.created_at, ce.friend_id, ce.approval_status, credit.line_account_id, credit.amount_minor,
                    a.name AS affiliate_name, ${FIXABLE} AS fixable, COALESCE(${PLACE}, 'none') AS place
               ${JOINED}) v
      ORDER BY v.fixable DESC, v.created_at DESC, v.id LIMIT ? OFFSET ?`,
  ).bind(scope.tenantId, scope.lineAccountId, UNSYNCED_REWARD_LIST_LIMIT, (page - 1) * UNSYNCED_REWARD_LIST_LIMIT).all<{
    id: string; created_at: string; approval_status: string; amount_minor: number; affiliate_name: string | null;
    fixable: number; place: UnsyncedRewardItem['place']; friend_name: string | null; total: number; fixable_total: number;
  }>();
  const count = Number(results[0]?.total ?? 0);
  return {
    count,
    unfixableCount: count - Number(results[0]?.fixable_total ?? 0),
    items: results.map((row) => ({
      eventId: row.id, affiliateName: row.affiliate_name, amount: Number(row.amount_minor), occurredAt: row.created_at,
      kind: row.approval_status === 'rejected' ? 'reversal' : 'approval',
      friendName: row.friend_name, place: row.place, fixable: Number(row.fixable) === 1,
    })),
  };
}

/** この店で今も食い違っている成果の、保存済みの判断。食い違いが無い・別の店の物なら null。 */
export async function getUnsyncedReward(
  db: D1Database,
  input: Scope & { eventId: string },
): Promise<{ status: 'approved' | 'rejected'; fixable: boolean; place: UnsyncedRewardItem['place'] } | null> {
  const row = await db.prepare(
    `SELECT ce.approval_status, ${FIXABLE} AS fixable, COALESCE(${PLACE}, 'none') AS place ${JOINED} AND ce.id = ?`,
  ).bind(input.tenantId, input.lineAccountId, input.eventId).first<{ approval_status: 'approved' | 'rejected'; fixable: number; place: UnsyncedRewardItem['place'] }>();
  return row ? { status: row.approval_status, fixable: Number(row.fixable) === 1, place: row.place } : null;
}

/** この成果の判断と報酬の記録が、今も食い違っているか。どの店の記録でも見る。 */
export async function rewardOutOfSync(db: D1Database, eventId: string): Promise<boolean> {
  return await db.prepare(UNSYNCED_REWARD_OF_EVENT_SQL).bind(eventId).first() !== null;
}

/** 承認は済み、LINE の知らせだけが済んでいない成果の1行。締めは止めない。 */
export interface ApprovalNoticeItem extends Pick<UnsyncedRewardItem, 'eventId' | 'affiliateName' | 'occurredAt' | 'friendName' | 'place'> {
  amount: number | null;
  /** refused は LINE に断られ、もう一度送れる。unknown は届いたか分からず、送り直さない。 */
  kind: 'refused' | 'unknown';
}

const NOTICE_REST = `substr(o.resource_id, ${APPROVAL_NOTICE_PREFIX.length + 1})`;
/** 今の承認の、済んでいない知らせだけ。後の処理が済むのを待っている物は、まだ送ろうとしていないので入れない。 */
const OPEN_NOTICES_SQL = `FROM outbound_send_requests o
        JOIN conversion_events ce ON ce.id = substr(${NOTICE_REST}, 1, instr(${NOTICE_REST}, ':') - 1)
         AND ce.approval_status = 'approved' AND o.resource_id = '${APPROVAL_NOTICE_PREFIX}' || ce.id || ':' || ce.approved_at
        JOIN affiliates a ON a.id = ce.affiliate_id AND a.tenant_id = ? AND a.line_account_id = o.line_account_id
       WHERE o.line_account_id = ? AND o.status IN ('failed', 'unknown', 'in_progress')
         AND substr(o.resource_id, 1, ${APPROVAL_NOTICE_PREFIX.length}) = '${APPROVAL_NOTICE_PREFIX}'
         AND (o.status <> 'failed' OR a.notify_on_conversion = 1)
         AND (o.failure_code IS NULL OR o.failure_code <> '${APPROVAL_NOTICE_WAITING_CODE}')`;
/** 送っている最中の物は除く。途中で止まって時間が過ぎた記録は、届いたか分からない物として並べる。 */
const NOTICES_SQL = `${OPEN_NOTICES_SQL}
         AND (o.status <> 'in_progress' OR o.lease_expires_at <= ?)`;
const NOTICE_KIND = `CASE WHEN o.status = 'failed' THEN 'refused' ELSE 'unknown' END`;

/** 店の紹介者へ、まだ送れていない・届いたか分からない承認の知らせ。もう一度送れる物から並べる。 */
export function listApprovalNotices(db: D1Database, scope: Scope, page = 1, now = new Date().toISOString()): Promise<{ count: number; items: ApprovalNoticeItem[]; page: number }> {
  return withinPages(page, (at) => readApprovalNotices(db, scope, at, now));
}

async function readApprovalNotices(db: D1Database, scope: Scope, page: number, now: string): Promise<{ count: number; items: ApprovalNoticeItem[] }> {
  const { results } = await db.prepare(
    `SELECT v.*, COUNT(*) OVER () AS total,
            CASE WHEN v.place = 'here' THEN (SELECT f.display_name FROM friends f WHERE f.id = v.friend_id AND f.line_account_id = v.line_account_id) END AS friend_name
       FROM (SELECT ce.id, ce.created_at, ce.friend_id, ce.approval_amount_minor, o.line_account_id, a.name AS affiliate_name,
                    ${NOTICE_KIND} AS kind, COALESCE(${PLACE.replaceAll('credit.', 'o.')}, 'none') AS place
               ${NOTICES_SQL}) v
      ORDER BY v.kind, v.created_at DESC, v.id LIMIT ? OFFSET ?`,
  ).bind(scope.tenantId, scope.lineAccountId, now, UNSYNCED_REWARD_LIST_LIMIT, (page - 1) * UNSYNCED_REWARD_LIST_LIMIT).all<{
    id: string; created_at: string; approval_amount_minor: number | null; affiliate_name: string;
    kind: ApprovalNoticeItem['kind']; place: ApprovalNoticeItem['place']; friend_name: string | null; total: number;
  }>();
  return {
    count: Number(results[0]?.total ?? 0),
    items: results.map((row) => ({
      eventId: row.id, affiliateName: row.affiliate_name, occurredAt: row.created_at, kind: row.kind,
      amount: row.approval_amount_minor === null ? null : Number(row.approval_amount_minor), friendName: row.friend_name, place: row.place,
    })),
  };
}

/**
 * 済んでいない知らせの件数を、種類ごとに返す。
 * refused はもう一度送れる物、unknown は届いたか分からず送り直さない物。unknown は確かめた後も残るので、警告の数には入れない。
 */
export async function countApprovalNotices(db: D1Database, scope: Scope, now = new Date().toISOString()): Promise<{ refused: number; unknown: number }> {
  const row = await db.prepare(
    `SELECT COALESCE(SUM(o.status = 'failed'), 0) AS refused, COALESCE(SUM(o.status <> 'failed'), 0) AS unknown ${NOTICES_SQL}`,
  ).bind(scope.tenantId, scope.lineAccountId, now).first<{ refused: number; unknown: number }>();
  return { refused: Number(row?.refused ?? 0), unknown: Number(row?.unknown ?? 0) };
}

/** この店で今も済んでいない、1件の知らせ。送っている最中なら sending。 */
export async function getApprovalNotice(
  db: D1Database, input: Scope & { eventId: string }, now = new Date().toISOString(),
): Promise<{ kind: ApprovalNoticeItem['kind'] | 'sending'; approvedAt: string } | null> {
  return db.prepare(`SELECT CASE WHEN o.status = 'in_progress' AND o.lease_expires_at > ? THEN 'sending' ELSE ${NOTICE_KIND} END AS kind, ce.approved_at AS approvedAt ${OPEN_NOTICES_SQL} AND ce.id = ?`)
    .bind(now, input.tenantId, input.lineAccountId, input.eventId).first();
}
