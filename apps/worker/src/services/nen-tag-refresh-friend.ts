import { toJstString } from '@line-crm/db';
import { SHOP_BASIS_SQL, type Shop } from './nen-tag-refresh-shops.js';
import {
  ALL_REFRESH_TAGS, DELIVERY_ELIGIBILITY_TAGS, deriveEcTagIds, deriveHealthTagIds, derivePetTagIds, derivePhotoTagIds, EC_STATE_TAGS, HEALTH_STATE_TAGS,
  NEN_TAG, PET_STATE_TAGS, PHOTO_STATE_TAGS, RANK_TAGS, type HealthLog, type Pet, type Snapshot,
} from './nen-tag-rules.js';

/*
 * NEN のタグの付け直しの、1人分。計画を立て、友だちのタグ（friend_tags）だけを書く。
 *
 * シナリオ・自動化・外部連携・マイルの工程には何も書かない。後から知らせるための印も残さない。
 * 計画の後で何かが変わっていれば、何も書かずに見送る。1人分は、全部書くか、何も書かないかのどちらか。
 */

export type Friend = { id: string; line_account_id: string };
/** info・tags・usable は計画の元にした文字。書く時に同じ式でもう一度読み、文字が同じ時だけ書く。 */
export type Plan = { add: string[]; remove: string[]; info: string; tags: string; candidates: string; usable: string };
/** written：そろえた（変えるタグが無かった人も含む）。skipped：今は触らず、見送った。failed：読めないか、書けなかった。 */
export type Written = { added: number; removed: number; outcome: 'written' | 'skipped' | 'failed' };

type Info = {
  friend: [isFollowing: number, userId: string | null, shopId: string | null];
  snapshot: Snapshot | null;
  pets: Pet[];
  logs: HealthLog[];
  flags: Array<{ flag_type: string }>;
  photos: { total: number; pending: number; adopted: number };
};

/** タグの規則が見る情報の全部。f は friends。更新日時では比べない（日時を変えずに中身だけ変わる書き込みがあるため）。規則に情報を足す時は、ここにも足す。 */
const INFO_SQL = `json_object(
  'friend', json_array(f.is_following, f.user_id, f.line_account_id),
  'snapshot', json((SELECT json_object('customer_id', customer_id, 'orders_json', orders_json, 'subscription_json', subscription_json, 'purchase_count', purchase_count,
      'purchase_amount', purchase_amount, 'member_rank', member_rank, 'annual_miles_yen', annual_miles_yen, 'member_rank_key', member_rank_key)
    FROM nen_ec_member_snapshots WHERE friend_id = f.id)),
  'pets', json((SELECT json_group_array(json_object('id', id, 'animal_type', animal_type, 'birthday', birthday, 'weight_kg', weight_kg, 'concerns', concerns, 'image_url', image_url))
    FROM (SELECT * FROM nen_pet_profiles WHERE friend_id = f.id AND archived_at IS NULL ORDER BY id))),
  'logs', json((SELECT json_group_array(json_object('pet_id', pet_id, 'logged_on', logged_on, 'weight_kg', weight_kg, 'heart_rate_bpm', heart_rate_bpm, 'respiratory_rate_bpm', respiratory_rate_bpm))
    FROM (SELECT * FROM nen_health_logs WHERE friend_id = f.id ORDER BY logged_on DESC, id LIMIT 200))),
  'flags', json((SELECT json_group_array(json_object('flag_type', flag_type))
    FROM (SELECT * FROM nen_care_flags WHERE friend_id = f.id AND status = 'active' ORDER BY id))),
  'photos', json((SELECT json_object('total', COUNT(*), 'pending', COALESCE(SUM(status = 'pending'), 0), 'adopted', COALESCE(SUM(status = 'adopted'), 0))
    FROM nen_photo_submissions WHERE friend_id = f.id)))`;

/** 今付いているタグと、付いた日時。 */
const TAGS_SQL = `(SELECT json_group_array(json_array(tag_id, assigned_at)) FROM (SELECT tag_id, assigned_at FROM friend_tags WHERE friend_id = f.id ORDER BY tag_id))`;

/** 規則が使うタグのうち、その店で使える物。全店で共通のタグ（持ち主の店なし）か、その店のタグだけ。束縛は、候補・店の順。 */
const USABLE_SQL = `(SELECT json_group_array(id) FROM (SELECT id FROM tags WHERE id IN (SELECT value FROM json_each(?)) AND (line_account_id IS NULL OR line_account_id = ?) ORDER BY id))`;

/** 本人の操作（ペット・日記・写真）は、記録してからタグを合わせるまでに間がある。その間に先にそろえると本人の案内が動かないので、これより新しい記録がある人は見送る。 */
const RECENT_MS = 10 * 60 * 1000;
/** タグの計算に入らない記録（保管したペット・審査の済んだ写真・閉じた体調の印）も見る。束縛は、境の日時1つ。 */
const RECENT_SQL = `EXISTS (SELECT 1 FROM (SELECT julianday(?) AS since) WHERE
  EXISTS (SELECT 1 FROM nen_pet_profiles WHERE friend_id = f.id AND julianday(updated_at) > since)
  OR EXISTS (SELECT 1 FROM nen_health_logs WHERE friend_id = f.id AND julianday(created_at) > since)
  OR EXISTS (SELECT 1 FROM nen_photo_submissions WHERE friend_id = f.id AND julianday(updated_at) > since)
  OR EXISTS (SELECT 1 FROM nen_care_flags WHERE friend_id = f.id AND julianday(updated_at) > since))`;

/** 始まった処理が、まだ動いているか、自動で再開し得ると見る時間。 */
const RESTART_MS = 60 * 60 * 1000;

/**
 * その友だちの EC の出来事が、処理の途中か、これから再開される。
 * 誰の出来事かは EC の処理（processEcEvent）と同じ決め方にする：接続元・ショップ・店が合う結び付きがあればその友だち、無ければ LINE の番号。
 * EC の処理は始めに決めた友だちのまま進むので、途中で結び付きが変わっても、その会員番号の情報を持つ友だちは待つ。
 * 出来事は溜まり続けるので、途中の状態の物だけを索引で引く（+ は、店ごとの索引で全件を読ませないため。tenants は、結び付きを索引で引くためで、絞ってはいない）。
 * 待つのは次の2つだけ。終わった物・上限まで失敗した物・次の時刻が無い昔の失敗まで待つと、その人のタグがずっと変わらない。
 * - いま処理している物。EC が同じ出来事をもう一度送る時は、上限まで失敗した記録のまま処理が進むので、記録の状態や回数は見ない。
 *   途中で落ちて処理中のまま残った物を待ち続けないよう、始めてから1時間まで。束縛は、その境の日時1つ。
 * - 回収（claimEcRetryExecution）がまだ取り得る物。
 */
const EC_WAITING_SQL = `EXISTS (SELECT 1 FROM ec_events event
  WHERE event.status IN ('received', 'processing', 'failed') AND +event.line_account_id = f.line_account_id
    AND ((event.status = 'processing' AND julianday(event.updated_at) > julianday(?))
      OR EXISTS (SELECT 1 FROM ec_action_executions waiting WHERE waiting.event_id = event.id AND waiting.line_account_id = event.line_account_id
        AND waiting.attempt_count < waiting.max_attempts
        AND (waiting.status IN ('pending', 'processing') OR (waiting.status = 'retryable_failed' AND julianday(waiting.next_retry_at) IS NOT NULL))))
    AND (EXISTS (SELECT 1 FROM nen_ec_member_snapshots s WHERE s.friend_id = f.id AND s.customer_id = event.customer_id) OR f.id = COALESCE(
      (SELECT linked.id FROM ec_connectors c CROSS JOIN ec_identity_links l CROSS JOIN friends linked
        WHERE c.line_account_id = event.line_account_id
          AND l.tenant_id IN (SELECT id FROM tenants) AND l.source_key = event.source AND l.shop_key = c.shop_domain AND l.external_customer_id = event.customer_id
          AND l.unlinked_at IS NULL AND l.line_account_id = c.line_account_id AND linked.id = l.friend_id AND linked.line_account_id = l.line_account_id),
      CASE WHEN event.line_user_id IN (f.line_user_id, f.line_platform_user_id) THEN f.id END)))`;

/**
 * 付けようとしているタグの、前の付与の後処理（シナリオ・自動化など）が、まだ動いているかもしれない。
 * 後処理は1つずつ「予約してから動かす」ので、途中で外れたタグをここで付けると、残りの分が新しいタグのきっかけとして動く。
 * 途中で落ちた処理が自動で再開し得る間は待つ。いちばん長いのは計測リンクのタップで、目安は約45分（5回まで。落ちるたびに、
 * 持ち主の期限5分と次の定期5分を待つ：4回×10分＋最後の実行5分。回収が混むと延びる）。担当者やお客さまの操作で再開する物には期限が無く、全部は待てない。
 * 昔のやり残しまで待つと、その人にはずっとタグが付かない。束縛は、付けるタグの一覧・境の日時。
 */
const SIDE_EFFECTS_SQL = `EXISTS (SELECT 1 FROM friend_tag_side_effect_runs effect
  WHERE effect.friend_id = f.id AND effect.tag_id IN (SELECT value FROM json_each(?)) AND julianday(effect.updated_at) > julianday(?))`;

/**
 * 計画どおりに書いてよいかの、ただ1つの条件。変えるタグが無い人を「見終えた」と数える時も、同じ条件を使う。
 * 店・友だちの情報・今のタグ・使えるタグが計画の時と同じで、本人の操作・EC の処理・前の付与の後処理が途中でないこと。
 */
const VALID_SQL = `EXISTS (SELECT 1 FROM line_accounts a WHERE a.id = ? AND ${SHOP_BASIS_SQL} = ?)
  AND ${USABLE_SQL} = ?
  AND EXISTS (SELECT 1 FROM friends f WHERE f.id = ? AND ${INFO_SQL} = ? AND ${TAGS_SQL} = ? AND NOT ${RECENT_SQL} AND NOT ${EC_WAITING_SQL}
    AND NOT ${SIDE_EFFECTS_SQL})`;

/** 計画を立てる。計画に入らない人は、情報を読めなかった人。null は、もうその店の対象でない人。 */
async function planTogether(db: D1Database, shops: ReadonlyMap<string, Shop>, friends: readonly Friend[], now: Date): Promise<Map<string, Plan | null>> {
  const rows = new Map((await db.prepare(
    `SELECT f.id, ${INFO_SQL} AS info, ${TAGS_SQL} AS tags FROM friends f WHERE f.id IN (SELECT value FROM json_each(?))`,
  ).bind(JSON.stringify(friends.map((friend) => friend.id))).all<{ id: string; info: string; tags: string }>()).results.map((row) => [row.id, row]));
  const known = new Map<string, Pick<Plan, 'candidates' | 'usable'>>();
  for (const shopId of new Set(friends.map((friend) => friend.line_account_id))) {
    const candidates = JSON.stringify([...new Set([...ALL_REFRESH_TAGS, ...rankTags(shops.get(shopId)!)])]);
    const row = await db.prepare(`SELECT ${USABLE_SQL} AS usable`).bind(candidates, shopId).first<{ usable: string }>();
    known.set(shopId, { candidates, usable: row!.usable });
  }
  return new Map(friends.map(({ id, line_account_id: shopId }) => {
    const row = rows.get(id);
    return [id, row ? planFriend(shops.get(shopId)!, { ...known.get(shopId)!, info: row.info, tags: row.tags }, now) : null];
  }));
}

const rankTags = (shop: Shop): string[] => [...RANK_TAGS, ...shop.basis.ranks.flatMap((rank) => rank.tag_id ?? [])];

function planFriend(shop: Shop, read: Omit<Plan, 'add' | 'remove'>, now: Date): Plan | null {
  const { friend: [isFollowing, userId, currentShop], snapshot, pets, logs, flags, photos } = JSON.parse(read.info) as Info;
  if (currentShop !== shop.id || isFollowing !== 1 || !userId) return null;
  const held = new Set((JSON.parse(read.tags) as Array<[string, string]>).map(([tagId]) => tagId));
  const managed = [EC_STATE_TAGS, PET_STATE_TAGS, HEALTH_STATE_TAGS, PHOTO_STATE_TAGS, DELIVERY_ELIGIBILITY_TAGS].flat() as string[];
  const wanted = deriveEcTagIds(snapshot, now).add(NEN_TAG.ecLinked);
  // ランクは、EC がランクを知らせていて、店の設定がある時だけ付け替える。
  const rankKey = snapshot?.member_rank_key?.trim();
  if (rankKey && shop.basis.ranks.length > 0) {
    managed.push(...rankTags(shop));
    const rankTag = shop.basis.ranks.find((rank) => rank.rank_key === rankKey)?.tag_id;
    if (rankTag) wanted.add(rankTag);
  }
  for (const group of [derivePetTagIds(pets, now), deriveHealthTagIds(logs, flags, now), derivePhotoTagIds(photos), held.has(NEN_TAG.deliveryOptout) ? [] : DELIVERY_ELIGIBILITY_TAGS]) {
    for (const tagId of group) wanted.add(tagId);
  }
  // 店が削除したタグ・別の店のタグには触らない。1つ使えないだけで、その友だちが毎回失敗しないようにする。
  const usable = new Set(JSON.parse(read.usable) as string[]);
  const mine = [...new Set(managed)].filter((tagId) => usable.has(tagId));
  return {
    ...read,
    add: mine.filter((tagId) => wanted.has(tagId) && !held.has(tagId)),
    remove: mine.filter((tagId) => !wanted.has(tagId) && held.has(tagId)),
  };
}

/** 付け外しが要るタグを、友だちごとに決める。まとめて読めない時は1人ずつ読み、読めない人だけを計画に入れない。 */
export async function planFriends(db: D1Database, shops: ReadonlyMap<string, Shop>, friends: readonly Friend[], now: Date): Promise<Map<string, Plan | null>> {
  if (friends.length === 0) return new Map();
  try { return await planTogether(db, shops, friends, now); } catch { /* 下で1人ずつ読む */ }
  const plans = new Map<string, Plan | null>();
  for (const friend of friends) {
    try { for (const [id, plan] of await planTogether(db, shops, [friend], now)) plans.set(id, plan); } catch { /* 読めなかった人は計画に入らない */ }
  }
  return plans;
}

/**
 * 付け直しが書く日時。ミリ秒の下に、でたらめな6桁を足す。
 * 普段の付与（ミリ秒まで）と同じ文字にならないので、前の付与のやり残しが「今のタグの分」と取り違えられない。
 */
export function quietStamp(now: Date): string {
  const digits = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
  return toJstString(now).replace(/(\.\d{3})/, `$1${digits}`);
}

/** 1人分をそろえる。取り除く文と付ける文を1つの batch に入れ、取り除く文が計画どおり動いた時だけ付ける文も動く。 */
export async function writeQuietly(db: D1Database, shop: Shop, friend: Friend, plan: Plan, now: Date): Promise<Written> {
  const { add, remove } = plan;
  const held = JSON.parse(plan.tags) as Array<[string, string]>;
  const leftRows = held.filter(([tagId]) => !remove.includes(tagId));
  // DB と JS で文字の書き方が違う時や、計画の取り除く数が合わない時は、片方だけ書かないよう先に止める。
  if (JSON.stringify(held) !== plan.tags || held.length - leftRows.length !== remove.length) {
    return { added: 0, removed: 0, outcome: 'failed' };
  }
  const before = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const since = before(RECENT_MS);
  const restartable = before(RESTART_MS);
  const binds = (tags: string): unknown[] => [shop.id, shop.basisText, plan.candidates, shop.id, plan.usable, friend.id, plan.info, tags, since, restartable, JSON.stringify(add), restartable];
  if (add.length + remove.length === 0) {
    const same = await db.prepare(`SELECT 1 AS same WHERE ${VALID_SQL}`).bind(...binds(plan.tags)).first();
    return { added: 0, removed: 0, outcome: same ? 'written' : 'skipped' };
  }
  const statements: D1PreparedStatement[] = [];
  const expected: number[] = [];
  if (remove.length > 0) {
    statements.push(db.prepare(`DELETE FROM friend_tags WHERE friend_id = ? AND tag_id IN (SELECT value FROM json_each(?)) AND ${VALID_SQL}`)
      .bind(friend.id, JSON.stringify(remove), ...binds(plan.tags)));
    expected.push(remove.length);
  }
  if (add.length > 0) {
    const left = JSON.stringify(leftRows);
    const afterRemove = remove.length > 0 ? 'changes() = ? AND ' : '';
    const whereBinds = remove.length > 0 ? [remove.length, ...binds(left)] : binds(left);
    statements.push(db.prepare(`INSERT INTO friend_tags (friend_id, tag_id, assigned_at) SELECT ?, value, ? FROM json_each(?) WHERE ${afterRemove}${VALID_SQL}`)
      .bind(friend.id, quietStamp(now), JSON.stringify(add), ...whereBinds));
    expected.push(add.length);
  }
  const changed = (await db.batch(statements)).map((result) => result.meta.changes ?? 0);
  return changed.every((count, index) => count === expected[index])
    ? { added: add.length, removed: remove.length, outcome: 'written' } : { added: 0, removed: 0, outcome: 'skipped' };
}
