import type { VisitStampGroupCard, VisitStampGroupCardInput, VisitStampGroupPolicy, VisitStampGroupStore, VisitStampSettings, VisitStampStoreGroupCard, VisitStampStoreRules, VisitStampTransferMode } from '@line-crm/shared';
import { latestStampCard, readStampCard, stampProgramCards, stampSeriesId, type CardRow } from './visit-stamp-definition-read.js';
import { checkStampWrite, lengthOf, linkOf, stampWriteGuard, type StampWriteCard } from './visit-stamp-definition-save.js';
import { groupStoreAt, stampCardViewAt, type GroupStoreRow } from './visit-stamp-group-read.js';
import { onlyStoreRules } from './visit-stamp-group-settings.js';
import { firstStoreRules, rulesWithinPolicy, storeRulesFrom, validateGroupPolicy, validateStoreRules } from './visit-stamp-group-rules.js';
import { StampError, stampId, validateStampSettings } from './visit-stamp-rules.js';

const UPDATED = 'カードが更新されました。読み直してください';
const settingsOf = (card: CardRow) => JSON.parse(card.settings_json) as VisitStampSettings;

async function groupCard(db: D1Database, tenantId: string, id: string): Promise<CardRow> {
  const card = await latestStampCard(db, id, tenantId);
  if (!card.group_policy_json) throw new StampError('共通カードが見つかりません', 404);
  return card;
}
/** 種類のカードの先頭（ノーマル）の番号。店の参加と決まりは先頭のカードが持つ。 */
const rootSeries = async (db: D1Database, id: string) => stampSeriesId((await stampProgramCards(db, id))[0]);
const storeRows = async (db: D1Database, series: string) =>
  (await db.prepare('SELECT * FROM visit_stamp_group_stores WHERE card_id=? ORDER BY line_account_id').bind(series).all<GroupStoreRow>()).results;
const storeView = (store: GroupStoreRow): VisitStampGroupStore =>
  ({ accountId: store.line_account_id, rules: JSON.parse(store.rules_json), transferMode: store.transfer_mode, version: store.version, joinedAt: store.joined_at });

export async function readGroupCard(db: D1Database, tenantId: string, id: string): Promise<VisitStampGroupCard> {
  const row = await groupCard(db, tenantId, id), card = await readStampCard(db, row);
  return { id: card.id, name: card.name, settings: card.settings, policy: JSON.parse(row.group_policy_json!), active: card.active, version: row.version,
    stores: (await storeRows(db, await rootSeries(db, row.id))).map(storeView) };
}

/** 店が今使っている、店だけのカードの先頭と、その種類のつながり。停止中のカードは移す元にしない。 */
async function storeCardOf(db: D1Database, accountId: string, name: string): Promise<{ root: CardRow; chain: string[] } | null> {
  const cards = (await db.prepare(`SELECT c.*,(SELECT COUNT(*) FROM visit_stamp_card_accounts o WHERE o.card_id=c.id) AS stores FROM visit_stamp_card_accounts a
    JOIN visit_stamp_cards c ON c.id=a.card_id AND c.is_current=1 AND c.group_policy_json IS NULL WHERE a.line_account_id=? AND c.active=1 ORDER BY c.rowid`)
    .bind(accountId).all<CardRow & { stores: number }>()).results;
  if (!cards.length) return null;
  if (cards.some(card => card.stores > 1)) throw new StampError(`「${name}」のカードは、ほかの店でも使っています`, 409, ['stores']);
  const programs = new Map<string, CardRow[]>();
  for (const card of cards) { const program = await stampProgramCards(db, card.id); programs.set(stampSeriesId(program[0]), program); }
  if (programs.size > 1) throw new StampError(`「${name}」で使っているカードを1枚にしてから、もう一度選んでください`, 409, ['stores']);
  const program = [...programs.values()][0];
  if (program.some(card => card.reward_rule !== 'milestone')) throw new StampError(`「${name}」のカードを新しい決まりに切り替えています。少し待ってから、もう一度保存してください`, 409, ['stores']);
  return { root: program[0], chain: program.map(stampSeriesId) };
}

interface JoinPlan { accountId: string; mode: VisitStampTransferMode; rules: VisitStampStoreRules; previous: string | null; chain: string[] }

/** 共通カードを作る・変える。店の出入り・店頭のQRの付け替えまで、版の競合に勝った時だけまとめて反映する。お客さまの数は後で1人ずつ移す。 */
export async function saveGroupCard(db: D1Database, tenantId: string, input: VisitStampGroupCardInput, id?: string): Promise<VisitStampGroupCard> {
  if (!input || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100 || typeof input.active !== 'boolean' || !Number.isSafeInteger(input.expectedVersion)
    || !Array.isArray(input.stores) || input.stores.length > 100 || new Set(input.stores.map(store => store?.accountId)).size !== input.stores.length
    || input.stores.some(store => !['move', 'zero'].includes(store?.transferMode))) throw new StampError('カードと店舗の設定を確認してください', 400, ['name', 'active', 'expectedVersion', 'stores']);
  validateStampSettings(input.settings); validateGroupPolicy(input.policy);
  if (!Number.isSafeInteger(input.settings.slotCount) || input.settings.slotCount! < 1 || input.settings.rewards.some(reward => reward.stamps > input.settings.slotCount!))
    throw new StampError('マスの数と特典の場所を確認してください', 400, ['settings']);
  const accountIds = input.stores.map(store => stampId(store.accountId));
  if (input.settings.rewards.some(reward => reward.accountIds && (!reward.accountIds.length || reward.accountIds.some(account => !accountIds.includes(account)))))
    throw new StampError('特典を使える店を選んでください', 400, ['settings']);
  const names = new Map<string, string>();
  for (const account of accountIds) {
    // すでに使っている店は、保管した後もそのまま残せる。新しく足せるのは、使っている店だけ。
    const row = await db.prepare('SELECT name FROM line_accounts a WHERE id=? AND tenant_id=? AND (archived_at IS NULL OR EXISTS(SELECT 1 FROM visit_stamp_group_stores s WHERE s.line_account_id=a.id))').bind(account, tenantId).first<{ name: string }>();
    if (!row) throw new StampError('指定した店舗は使えません', 403);
    names.set(account, row.name);
  }
  const old = id ? await groupCard(db, tenantId, stampId(id)) : null;
  if (!old && input.expectedVersion !== 0) throw new StampError('新しいカードの版は0です', 400, ['expectedVersion']);
  const edition = crypto.randomUUID(), series = old ? stampSeriesId(old) : edition, settings = { ...input.settings };
  const above = old ? await stampProgramCards(db, old.id) : [], root = above.length ? stampSeriesId(above[0]) : series;
  let below: CardRow[] = [];
  if (settings.completion === 'next_card') {
    const next = await latestStampCard(db, stampId(settings.nextCardId), tenantId);
    if (!next.group_policy_json || !next.active) throw new StampError('次のカードには別の有効なカードを選んでください');
    settings.nextCardId = stampSeriesId(next);
    if ((await storeRows(db, settings.nextCardId)).length) throw new StampError('店で使っているカードは、次のカードに選べません');
    const program = await stampProgramCards(db, next.id);
    below = program.slice(program.findIndex(card => card.id === next.id));
  }
  // 保存した後のつながりで、同じ店と範囲にそろえるほかの種類のカード。
  const tiers = [...above.slice(0, above.findIndex(card => card.id === old?.id)), ...below].filter(card => stampSeriesId(card) !== series), others = tiers.map(card => card.id);

  const current = await storeRows(db, root), leaving = current.filter(store => !accountIds.includes(store.line_account_id));
  const plans: JoinPlan[] = [];
  for (const store of input.stores.filter(item => !current.some(row => row.line_account_id === item.accountId))) {
    const name = names.get(store.accountId)!;
    if (await groupStoreAt(db, store.accountId)) throw new StampError(`「${name}」は、ほかの共通カードを使っています`, 409, ['stores']);
    if (await db.prepare("SELECT 1 FROM visit_stamp_paper_requests WHERE line_account_id=? AND status='pending' LIMIT 1").bind(store.accountId).first())
      throw new StampError(`「${name}」に、確認待ちの紙のカードの申請が残っています`, 409, ['stores']);
    const before = await storeCardOf(db, store.accountId, name);
    plans.push({ accountId: store.accountId, mode: store.transferMode, rules: before ? storeRulesFrom(settingsOf(before.root)) : firstStoreRules(settings, input.policy), previous: before ? stampSeriesId(before.root) : null, chain: before?.chain ?? [] });
  }
  const outside = [...current.filter(store => accountIds.includes(store.line_account_id)).map(store => ({ accountId: store.line_account_id, rules: JSON.parse(store.rules_json) as VisitStampStoreRules })), ...plans]
    .filter(store => !rulesWithinPolicy(store.rules, input.policy));
  const goal = Math.min(input.settings.slotCount!, ...tiers.map(card => settingsOf(card).slotCount!));
  const late = current.filter(store => accountIds.includes(store.line_account_id) && (JSON.parse(store.rules_json) as VisitStampStoreRules).rewards.some(reward => reward.stamps >= goal));
  if (late.length) throw new StampError(`店だけの特典が、ゴールより後ろになる店があります：${late.map(store => names.get(store.line_account_id)).join('・')}。店の特典を先に変えてください`, 422, ['settings']);
  if (outside.length) throw new StampError(`範囲の外になる店があります：${outside.map(store => names.get(store.accountId)).join('・')}`, 422, ['policy']);

  // 種類どうしの店は、下の取引でまとめて同じにする。ここでは版・循環・枚数を、店のカードと同じ確かめで見る。
  const write: StampWriteCard = { own: old ? { id: old.id, version: input.expectedVersion } : null, series, accountIds, link: linkOf(settings, [series], true), length: lengthOf(settings), alignsStores: true };
  await checkStampWrite(db, tenantId, [write], UPDATED);
  const token = crypto.randomUUID(), joinedAt = new Date().toISOString(), policy = JSON.stringify(input.policy);
  // 店が同時にたまり方を変えた時は、古い決まりで範囲を確かめたことになるので保存しない。
  const cas = stampWriteGuard(tenantId, [write]), read = JSON.stringify(current.map(store => [store.line_account_id, store.version]));
  const guard = { sql: `${cas.sql} AND NOT EXISTS(SELECT 1 FROM json_each(?) seen WHERE NOT EXISTS(SELECT 1 FROM visit_stamp_group_stores s
    WHERE s.line_account_id=json_extract(seen.value,'$[0]') AND s.version=json_extract(seen.value,'$[1]')))`, binds: [...cas.binds, read] };
  const won = 'EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?)', win = [edition, token], statements: D1PreparedStatement[] = [];
  if (old) statements.push(db.prepare(`UPDATE visit_stamp_cards SET is_current=0,write_token=? WHERE id=?${guard.sql}`).bind(token, old.id, ...guard.binds));
  statements.push(db.prepare(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,write_token,version,reward_rule,series_id,is_current,group_policy_json)
    SELECT ?,?,?,?,?,?,?,'milestone',?,1,? WHERE (? IS NULL OR EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?))${old ? '' : guard.sql}`)
    .bind(edition, tenantId, input.name.trim(), JSON.stringify(settings), input.active ? 1 : 0, token, (old?.version ?? 0) + 1, old ? series : null, policy, old?.id ?? null, old?.id ?? null, token, ...(old ? [] : guard.binds)));
  for (const card of [edition, ...others]) statements.push(
    ...(card === edition ? [] : [db.prepare(`UPDATE visit_stamp_cards SET group_policy_json=? WHERE id=? AND is_current=1 AND ${won}`).bind(policy, card, ...win)]),
    db.prepare(`DELETE FROM visit_stamp_card_accounts WHERE card_id=? AND ${won}`).bind(card, ...win),
    db.prepare(`INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) SELECT ?,value FROM json_each(?) WHERE ${won}`).bind(card, JSON.stringify(accountIds), ...win));
  // 貼ってある店頭のQRは、店が加わった後も外れた後も、そのまま使えるように付け替える。
  const moveQr = (from: string, to: string, account: string) => db.prepare(`UPDATE OR IGNORE visit_stamp_qr_codes SET card_id=? WHERE line_account_id=? AND kind='storefront' AND status='active'
    AND card_id IN(SELECT id FROM visit_stamp_cards WHERE COALESCE(series_id,id)=?) AND ${won}`).bind(to, account, from, ...win);
  for (const store of leaving) statements.push(
    db.prepare(`DELETE FROM visit_stamp_group_stores WHERE line_account_id=? AND card_id=? AND ${won}`).bind(store.line_account_id, root, ...win),
    store.previous_card_id ? moveQr(root, store.previous_card_id, store.line_account_id)
      : db.prepare(`UPDATE visit_stamp_qr_codes SET status='revoked' WHERE card_id=? AND line_account_id=? AND status='active' AND ${won}`).bind(root, store.line_account_id, ...win));
  for (const plan of plans) statements.push(
    db.prepare(`INSERT INTO visit_stamp_group_stores(line_account_id,card_id,rules_json,previous_card_id,previous_chain_json,transfer_mode,joined_at) SELECT ?,?,?,?,?,?,? WHERE ${won}`)
      .bind(plan.accountId, root, JSON.stringify(plan.rules), plan.previous, JSON.stringify(plan.chain), plan.mode, joinedAt, ...win),
    ...(plan.previous ? [moveQr(plan.previous, root, plan.accountId)] : []),
    // 店が外れている間に変わった来店は、その店だけのお客さまのカードへ反映できていない。戻った時に、もう一度反映の列へ入れる。
    db.prepare(`INSERT INTO visit_stamp_visit_queue(kind,visit_id) SELECT DISTINCT substr(e.visit_key,1,instr(e.visit_key,':')-1),substr(e.visit_key,instr(e.visit_key,':')+1)
      FROM visit_stamp_entries e JOIN visit_stamp_cards c ON c.id=e.card_id WHERE e.line_account_id=? AND e.kind='visit' AND COALESCE(c.series_id,c.id) IN(SELECT value FROM json_each(?))
      AND ((substr(e.visit_key,1,11)='restaurant:' AND EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=substr(e.visit_key,12) AND (r.status NOT IN('visited','seated') OR EXISTS(SELECT 1 FROM visit_stamp_entries x WHERE x.original_id=e.id))))
        OR (substr(e.visit_key,1,8)='booking:' AND EXISTS(SELECT 1 FROM bookings b WHERE b.id=substr(e.visit_key,9) AND (b.status<>'completed' OR EXISTS(SELECT 1 FROM visit_stamp_entries x WHERE x.original_id=e.id)))))
      AND ${won} ON CONFLICT(kind,visit_id) DO UPDATE SET generation=generation+1`).bind(plan.accountId, JSON.stringify([series, ...tiers.map(stampSeriesId)]), ...win));
  try {
    if (!(await db.batch(statements))[0].meta.changes) throw new StampError(UPDATED, 409);
  } catch (error) {
    if (error instanceof StampError) throw error;
    if (/UNIQUE constraint failed/.test(String(error))) throw new StampError(UPDATED, 409);
    throw error;
  }
  return readGroupCard(db, tenantId, series);
}

/** 店の画面で見る共通カード。使っていない店は null。ほかの店だけの特典と、ほかの店の決まりは渡さない。 */
export async function readStoreGroupCard(db: D1Database, tenantId: string, accountId: string): Promise<VisitStampStoreGroupCard | null> {
  const store = await groupStoreAt(db, stampId(accountId));
  if (!store) return null;
  const row = await groupCard(db, tenantId, store.card_id), card = await readStampCard(db, row), seen = await stampCardViewAt(db, card, accountId);
  const own = new Set((JSON.parse(store.rules_json) as VisitStampStoreRules).rewards.map(reward => reward.id));
  return { id: card.id, name: card.name, settings: { ...seen.settings, rewards: seen.settings.rewards.filter(reward => !own.has(reward.id)) }, policy: JSON.parse(row.group_policy_json!), active: card.active, version: row.version, store: storeView(store) };
}

/** 店が、自分の店のたまり方・ボーナス・店だけの特典を変える。 */
export async function saveStoreRules(db: D1Database, tenantId: string, accountId: string, rules: VisitStampStoreRules, expectedVersion: number): Promise<VisitStampGroupStore> {
  const store = await groupStoreAt(db, stampId(accountId));
  if (!store) throw new StampError('この店は共通カードを使っていません', 404);
  const card = await groupCard(db, tenantId, store.card_id), settings = settingsOf(card);
  const tiers = await stampProgramCards(db, card.id), policy = JSON.parse(card.group_policy_json!) as VisitStampGroupPolicy;
  validateStoreRules(settings, rules, policy);
  rules = onlyStoreRules(rules);
  validateStoreRules(settings, rules, policy);
  // ゴールの特典は統括が決める。店だけの特典は、どのランクでもゴールより前のマスだけ。
  if (rules.rewards.some(reward => tiers.some(tier => reward.stamps >= settingsOf(tier).slotCount!)))
    throw new StampError(`店だけの特典は、${tiers.length > 1 ? 'どのランクでも' : ''}ゴールより前のマスに付けてください`, 400, ['settings']);
  const json = JSON.stringify(rules);
  // 統括が同時に範囲や店やランクを変えている時は、古い範囲のまま保存しない。
  const [saved] = await db.batch([
    db.prepare(`UPDATE visit_stamp_group_stores SET rules_json=?,version=version+1,updated_at=datetime('now') WHERE line_account_id=? AND version=? AND card_id=?
      AND NOT EXISTS(SELECT 1 FROM json_each(?) seen WHERE NOT EXISTS(SELECT 1 FROM visit_stamp_cards c WHERE c.id=json_extract(seen.value,'$[0]') AND c.is_current=1 AND c.group_policy_json=json_extract(seen.value,'$[1]')))`)
      .bind(json, accountId, expectedVersion, store.card_id, JSON.stringify(tiers.map(tier => [tier.id, tier.group_policy_json]))),
    // 店員のQRは、出した時の決まりのままの時だけ使える。決まりを変えたら期限切れにして、次のQRへ替えてもらう。
    db.prepare(`UPDATE visit_stamp_qr_codes SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE line_account_id=? AND kind='staff' AND status='active'
      AND EXISTS(SELECT 1 FROM visit_stamp_group_stores WHERE line_account_id=? AND version=? AND rules_json=?)`).bind(accountId, accountId, expectedVersion + 1, json),
  ]);
  if (!saved.meta.changes) throw new StampError(UPDATED, 409);
  return { ...storeView(store), rules, version: store.version + 1 };
}
