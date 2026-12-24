import { logger } from '@line-crm/shared/server';
import { loadShops, STATE_KEY, type ExcludedReason, type Shop } from './nen-tag-refresh-shops.js';
import { planFriends, quietStamp, writeQuietly, type Friend, type Written } from './nen-tag-refresh-friend.js';

/*
 * NEN のタグの付け直し。時間がたって変わるタグ（休眠・誕生日が今月など）と、付け忘れたタグをまとめてそろえる。
 *
 * いつもタグをそろえるだけで、タグをきっかけにした案内（シナリオ・自動化・外部連携・スコア・マイル・成果）は動かさない。
 * 案内が動くのは、本人・EC・担当者の操作でタグが変わった時だけ。
 *
 * 残すのは、全店で1つの位置（nen_tag_refresh_state）と、店ごとの「先に見直す友だち・対象外の理由」だけ。
 */

/** 1回に見る人数。半分までを先に見直す友だちに使い、残りは必ずまだ見ていない友だちに使う。 */
const PAGE_SIZE = 20;
const WAITING_SIZE = PAGE_SIZE / 2;
/** 店ごとに、先に見直す友だちを覚えておく数。入りきらない人も、次の周で必ず見る。 */
const WAITING_LIMIT = 200;

export type NenTagScope = Array<string | null> | { allTenants: true };
/** skipped は、本人の操作や EC の処理の途中などで、今回は触らなかった人数。 */
export type NenTagRefreshResult = { friends: number; added: number; removed: number; skipped: number; failed: number; hasMore?: boolean; cursor?: string | null };

type Position = { last_friend_id: string; cycle_started_at: string; updated_at: string };
/** 先に見直す友だち。at は最後に試した日時で、古い人から順に見る。 */
type Waiting = { id: string; at: string };

const TARGET_SQL = `is_following = 1 AND user_id IS NOT NULL AND user_id <> ''`;

/** 渡した友だちをそろえ、1人ずつの結果を返す。1人の失敗で、ほかの人を止めない。 */
async function alignFriends(db: D1Database, shops: ReadonlyMap<string, Shop>, friends: readonly Friend[], now: Date): Promise<Array<{ friend: Friend; written: Written }>> {
  const plans = await planFriends(db, shops, friends, now);
  const results = [];
  for (const friend of friends) {
    const plan = plans.get(friend.id);
    let written: Written = { added: 0, removed: 0, outcome: plan === null ? 'skipped' : 'failed' };
    if (plan) {
      try { written = await writeQuietly(db, shops.get(friend.line_account_id)!, friend, plan, now); } catch { /* 失敗として数える */ }
    }
    results.push({ friend, written });
  }
  const failedCount = results.filter(({ written }) => written.outcome === 'failed').length;
  if (failedCount > 0) logger.error('nen_tag_refresh.friend_failed', { failedCount });
  return results;
}

function tally(results: ReadonlyArray<{ written: Written }>) {
  const total = (pick: (written: Written) => number) => results.reduce((sum, { written }) => sum + pick(written), 0);
  return {
    added: total((written) => written.added), removed: total((written) => written.removed),
    skipped: total((written) => Number(written.outcome === 'skipped')), failed: total((written) => Number(written.outcome === 'failed')),
  };
}

const activeShops = (shops: readonly Shop[]) => new Map(shops.filter((shop) => shop.excluded === null).map((shop) => [shop.id, shop]));

function readWaiting(stored: string | null): Waiting[] {
  try {
    const { waiting } = JSON.parse(stored ?? '{}') as { waiting?: Waiting[] };
    return Array.isArray(waiting) ? waiting.filter((item) => typeof item?.id === 'string' && typeof item.at === 'string') : [];
  } catch { return []; }
}

async function readPosition(db: D1Database, now: string): Promise<Position> {
  await db.prepare(
    `INSERT OR IGNORE INTO nen_tag_refresh_state (id, last_friend_id, cycle_started_at, updated_at) VALUES (1, '', ?, ?)`,
  ).bind(now, now).run();
  const row = await db.prepare(`SELECT last_friend_id, cycle_started_at, updated_at FROM nen_tag_refresh_state WHERE id = 1`).first<Position>();
  if (!row) throw new Error('NEN tag refresh state is unavailable');
  return row;
}

/**
 * 店の控えと位置を、1つの batch で残す。片方だけ進むことは無い。
 * 読んだ時から位置が変わっていたら（後から始まった処理が先に残していたら）、どちらも残さずに false を返す。
 */
async function saveProgress(db: D1Database, from: Position, to: Position, shops: ReadonlyArray<{ id: string; value: string }>): Promise<boolean> {
  const same = 'last_friend_id = ? AND cycle_started_at = ? AND updated_at = ?';
  const binds = [from.last_friend_id, from.cycle_started_at, from.updated_at];
  const results = await db.batch([
    db.prepare(
      `INSERT INTO account_settings (id, line_account_id, key, value)
       SELECT lower(hex(randomblob(16))), json_extract(item.value, '$.id'), '${STATE_KEY}', json_extract(item.value, '$.value') FROM json_each(?) AS item
        WHERE EXISTS (SELECT 1 FROM nen_tag_refresh_state WHERE id = 1 AND ${same})
       ON CONFLICT (line_account_id, key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours')`,
    ).bind(JSON.stringify(shops), ...binds),
    db.prepare(`UPDATE nen_tag_refresh_state SET last_friend_id = ?, cycle_started_at = ?, updated_at = ? WHERE id = 1 AND ${same}`)
      .bind(to.last_friend_id, to.cycle_started_at, to.updated_at, ...binds),
  ]);
  return results[1].meta.changes === 1;
}

/** 6時間ごとの付け直し。先に見直す友だちを見てから、友だちの番号順に続きを進める。 */
async function refreshScheduledNenTags(db: D1Database, now: Date): Promise<NenTagRefreshResult> {
  const nowText = now.toISOString();
  const position = await readPosition(db, nowText);
  const shops = await loadShops(db);
  const active = activeShops(shops);
  const activeIds = JSON.stringify([...active.keys()]);
  const waiting = new Map(shops.map((shop) => [shop.id, readWaiting(shop.stored)]));

  const early = [...active.keys()].flatMap((shopId) => waiting.get(shopId)!.map((item) => ({ ...item, shopId })))
    .sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : 0)).slice(0, WAITING_SIZE);
  const earlyIds = JSON.stringify(early.map((item) => item.id));
  const found = (await db.prepare(`SELECT id, line_account_id FROM friends WHERE id IN (SELECT value FROM json_each(?)) AND ${TARGET_SQL}`)
    .bind(earlyIds).all<Friend>()).results;
  // 店を移った人・対象でなくなった人は、ここで一覧から消える。
  const again = found.filter((friend) => early.some((item) => item.id === friend.id && item.shopId === friend.line_account_id));

  const size = PAGE_SIZE - again.length;
  const page = (await db.prepare(
    `SELECT id, line_account_id FROM friends
      WHERE ${TARGET_SQL} AND line_account_id IN (SELECT value FROM json_each(?)) AND id > ? AND id NOT IN (SELECT value FROM json_each(?))
      ORDER BY id ASC LIMIT ?`,
  ).bind(activeIds, position.last_friend_id, earlyIds, size + 1).all<Friend>()).results;
  const fresh = page.slice(0, size);
  const hasMore = page.length > size;

  const results = await alignFriends(db, active, [...again, ...fresh], now);
  const freshResults = results.slice(again.length);
  const known = new Set([...waiting.values()].flat().map((item) => item.id));
  const everyoneFailed = freshResults.length > 0 && freshResults.every(({ written }) => written.outcome === 'failed');

  for (const { id, shopId } of early) waiting.set(shopId, waiting.get(shopId)!.filter((item) => item.id !== id));
  for (const { friend, written } of results) {
    const list = waiting.get(friend.line_account_id)!.filter((item) => item.id !== friend.id);
    if (written.outcome !== 'written' && list.length < WAITING_LIMIT) list.push({ id: friend.id, at: nowText });
    waiting.set(friend.line_account_id, list);
  }
  // 全員が失敗した時は、DB などの不調かもしれないので、失敗を知らせて同じ所からもう一度試す。
  // 留まるのは、この回で新しく覚えた人がいる時だけ。もう覚えてある人と、一覧が満杯で覚えられない人だけなら、先へ進む（満杯のまま同じ所で止まり続けないため）。
  const remembered = new Set([...waiting.values()].flat().map((item) => item.id));
  const stay = everyoneFailed && fresh.some((friend) => !known.has(friend.id) && remembered.has(friend.id));
  const cursor = stay ? position.last_friend_id : hasMore ? fresh.at(-1)!.id : null;
  // 対象の店が1つも無い間は、位置をそのままにする。
  const finished = cursor === null && active.size > 0;
  const values = shops.map((shop) => ({ id: shop.id, value: JSON.stringify({ waiting: waiting.get(shop.id), excluded: shop.excluded } satisfies { waiting: Waiting[] | undefined; excluded: ExcludedReason | null }), stored: shop.stored }))
    .filter((item) => item.value !== item.stored);
  const saved = await saveProgress(db, position, {
    last_friend_id: finished ? '' : cursor ?? position.last_friend_id,
    cycle_started_at: finished ? nowText : position.cycle_started_at,
    updated_at: quietStamp(now),
  }, values);
  if (everyoneFailed) throw new Error('nen_tag_refresh_all_failed');
  return { friends: results.length, ...tally(results), hasMore: hasMore || !saved, cursor: saved ? cursor : position.last_friend_id };
}

/**
 * 担当者の操作（ランクの設定の保存・タグの再同期）からの付け直し。渡した店だけを、最近動いた友だちから順にそろえる。
 * 位置も控えも変えない。上限で残った人・見送った人・失敗した人は、6時間ごとの付け直しが見る。
 */
async function refreshNenTagsByHand(db: D1Database, accountIds: readonly string[], limit: number, now: Date): Promise<NenTagRefreshResult> {
  const active = activeShops(await loadShops(db, accountIds));
  const friends = (await db.prepare(
    `SELECT id, line_account_id FROM friends WHERE ${TARGET_SQL} AND line_account_id IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC, id LIMIT ?`,
  ).bind(JSON.stringify([...active.keys()]), Math.max(1, Math.min(limit, 1_000))).all<Friend>()).results;
  const results = [];
  for (let at = 0; at < friends.length; at += PAGE_SIZE) results.push(...await alignFriends(db, active, friends.slice(at, at + PAGE_SIZE), now));
  return { friends: friends.length, ...tally(results) };
}

export async function refreshAllNenTags(db: D1Database, scope: NenTagScope, limit = 500, now = new Date()): Promise<NenTagRefreshResult> {
  return Array.isArray(scope)
    ? refreshNenTagsByHand(db, scope.filter((id): id is string => id !== null), limit, now)
    : refreshScheduledNenTags(db, now);
}
