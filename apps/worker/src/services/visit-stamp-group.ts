import type { VisitStampGroupCard, VisitStampGroupCardInput, VisitStampGroupStore, VisitStampSettings, VisitStampStoreGroupCard, VisitStampStoreRules, VisitStampTransferMode } from '@line-crm/shared';
import { rulesWithinPolicy, storeRulesFrom, validateGroupPolicy, validateStoreRules } from './visit-stamp-group-rules.js';
import { stampCardChain } from './visit-stamp-transfer.js';
import { StampError, stampCard, stampId, validateStampSettings, type CardRow } from './visit-stamps.js';

export type GroupCardInput = VisitStampGroupCardInput;
export type GroupCard = VisitStampGroupCard;
type StoreRow = { line_account_id: string; card_id: string; rules_json: string; previous_card_id: string | null; previous_links_json: string; transfer_mode: VisitStampTransferMode; version: number; joined_at: string };

/** 種類のカードの先頭（ノーマル）。店のつながりと決まりは先頭のカードが持つ。 */
async function rootId(db: D1Database, tenantId: string, id: string): Promise<string> {
  const seen = new Set<string>();
  for (let current = id; ; ) {
    if (seen.has(current)) return current;
    seen.add(current);
    const parent = await db.prepare(`SELECT id FROM visit_stamp_cards WHERE tenant_id=? AND group_policy_json IS NOT NULL AND json_extract(settings_json,'$.tier') IS NOT NULL
      AND json_extract(settings_json,'$.completion')='next_card' AND json_extract(settings_json,'$.nextCardId')=? LIMIT 1`).bind(tenantId, current).first<{ id: string }>();
    if (!parent) return current;
    current = parent.id;
  }
}
const storeRows = async (db: D1Database, cardId: string) =>
  (await db.prepare('SELECT * FROM visit_stamp_group_stores WHERE card_id=? ORDER BY line_account_id').bind(cardId).all<StoreRow>()).results;

export async function readGroupCard(db: D1Database, tenantId: string, id: string): Promise<GroupCard> {
  const row = await stampCard(db, id, tenantId);
  if (!row.group_policy_json) throw new StampError('共通カードが見つかりません', 404);
  const stores = await storeRows(db, await rootId(db, tenantId, id));
  return { id: row.id, name: row.name, settings: JSON.parse(row.settings_json), policy: JSON.parse(row.group_policy_json), active: !!row.active, version: row.version,
    stores: stores.map(store => ({ accountId: store.line_account_id, rules: JSON.parse(store.rules_json), transferMode: store.transfer_mode, version: store.version, joinedAt: store.joined_at })) };
}

export async function listGroupCards(db: D1Database, tenantId: string): Promise<GroupCard[]> {
  const rows = (await db.prepare('SELECT id FROM visit_stamp_cards WHERE tenant_id=? AND group_policy_json IS NOT NULL ORDER BY created_at,id').bind(tenantId).all<{ id: string }>()).results;
  const cards: GroupCard[] = [];
  for (const row of rows) cards.push(await readGroupCard(db, tenantId, row.id));
  return cards;
}

/** 店が今使っている、店だけのカード。次の種類として指定されたカードは先頭にしない。 */
async function storeCardOf(db: D1Database, accountId: string) {
  const links = (await db.prepare(`SELECT c.id,c.active,c.settings_json,(SELECT COUNT(*) FROM visit_stamp_card_accounts o WHERE o.card_id=c.id) AS stores
    FROM visit_stamp_card_accounts a JOIN visit_stamp_cards c ON c.id=a.card_id WHERE a.line_account_id=? AND c.group_policy_json IS NULL ORDER BY c.active DESC,c.created_at,c.id`)
    .bind(accountId).all<{ id: string; active: number; settings_json: string; stores: number }>()).results;
  const next = new Set(links.map(link => (JSON.parse(link.settings_json) as VisitStampSettings)).filter(settings => settings.completion === 'next_card').map(settings => settings.nextCardId));
  return { links, root: links.find(link => !next.has(link.id)) ?? links[0] ?? null };
}

/** 共通カードを作る・変える。店の出入り・数を移す準備・店頭のQRの付け替えまで、版の競合に勝った時だけまとめて反映する。 */
export async function saveGroupCard(db: D1Database, tenantId: string, input: GroupCardInput, id?: string): Promise<GroupCard> {
  if (!input || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100 || typeof input.active !== 'boolean' || !Number.isSafeInteger(input.expectedVersion)
    || !Array.isArray(input.stores) || input.stores.length > 100 || new Set(input.stores.map(store => store?.accountId)).size !== input.stores.length
    || input.stores.some(store => !['move', 'zero'].includes(store?.transferMode))) throw new StampError('カードと店舗の設定を確認してください', 400, ['name', 'active', 'expectedVersion', 'stores']);
  validateStampSettings(input.settings); validateGroupPolicy(input.policy);
  const accountIds = input.stores.map(store => stampId(store.accountId));
  if (input.settings.rewards.some(reward => reward.accountIds && (!reward.accountIds.length || reward.accountIds.some(account => !accountIds.includes(account)))))
    throw new StampError('特典を使える店を選んでください', 400, ['settings']);
  const names = new Map<string, string>();
  for (const account of accountIds) {
    const row = await db.prepare('SELECT name FROM line_accounts WHERE id=? AND tenant_id=? AND archived_at IS NULL').bind(account, tenantId).first<{ name: string }>();
    if (!row) throw new StampError('指定した店舗は使えません', 403);
    names.set(account, row.name);
  }
  const cardId = id ? stampId(id) : crypto.randomUUID();
  if (id) { if (!(await stampCard(db, id, tenantId)).group_policy_json) throw new StampError('共通カードが見つかりません', 404); }
  else if (input.expectedVersion !== 0) throw new StampError('新しいカードの版は0です', 400, ['expectedVersion']);
  const root = id ? await rootId(db, tenantId, cardId) : cardId;
  const next = input.settings.completion === 'next_card' ? await stampCard(db, stampId(input.settings.nextCardId), tenantId) : null;
  if (next && (!next.group_policy_json || !next.active)) throw new StampError('次のカードには別の有効なカードを選んでください');
  // 保存した後のつながりで、同じ店・範囲をそろえるカード。
  const chain = [...new Set([...(root === cardId ? [] : (await stampCardChain(db, root)).map(card => card.id)), cardId, ...(next ? (await stampCardChain(db, next.id)).map(card => card.id) : [])])];
  if (next && (next.id === cardId || (await stampCardChain(db, next.id)).some(card => card.id === cardId))) throw new StampError('次のカードが循環しています');

  const current = await storeRows(db, root), staying = current.filter(store => accountIds.includes(store.line_account_id)), leaving = current.filter(store => !accountIds.includes(store.line_account_id));
  const joining = input.stores.filter(store => !current.some(row => row.line_account_id === store.accountId));
  const plans: Array<{ accountId: string; mode: VisitStampTransferMode; rules: VisitStampStoreRules; previous: string | null; links: string[]; chain: string[] }> = [];
  for (const store of joining) {
    const name = names.get(store.accountId)!;
    if (await db.prepare('SELECT 1 FROM visit_stamp_group_stores WHERE line_account_id=?').bind(store.accountId).first()) throw new StampError(`「${name}」は、ほかの共通カードを使っています`, 409, ['stores']);
    if (await db.prepare("SELECT 1 FROM visit_stamp_paper_requests WHERE line_account_id=? AND status='pending' LIMIT 1").bind(store.accountId).first()) throw new StampError(`「${name}」に、確認待ちの紙のカードの申請が残っています`, 409, ['stores']);
    const before = await storeCardOf(db, store.accountId);
    if (before.links.some(link => link.stores > 1)) throw new StampError(`「${name}」のカードは、ほかの店でも使っています`, 409, ['stores']);
    plans.push({ accountId: store.accountId, mode: store.transferMode, rules: storeRulesFrom(before.root ? JSON.parse(before.root.settings_json) : input.settings), previous: before.root?.id ?? null,
      links: before.links.map(link => link.id), chain: before.root ? (await stampCardChain(db, before.root.id)).map(card => card.id) : [] });
  }
  const outside = [...staying.map(store => ({ accountId: store.line_account_id, rules: JSON.parse(store.rules_json) as VisitStampStoreRules })), ...plans].filter(store => !rulesWithinPolicy(store.rules, input.policy));
  if (outside.length) throw new StampError(`範囲の外になる店があります：${outside.map(store => names.get(store.accountId)).join('・')}`, 422, ['policy']);

  const token = crypto.randomUUID(), joinedAt = new Date().toISOString(), policy = JSON.stringify(input.policy);
  const won = 'EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?)', win = [cardId, token];
  const marks = (list: unknown[]) => list.map(() => '?').join(',');
  const statements = [db.prepare(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,write_token,group_policy_json) SELECT ?,?,?,?,?,?,? WHERE ?=0
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,settings_json=excluded.settings_json,active=excluded.active,write_token=excluded.write_token,group_policy_json=excluded.group_policy_json,version=version+1,updated_at=datetime('now') WHERE tenant_id=? AND version=?`)
    .bind(cardId, tenantId, input.name.trim(), JSON.stringify(input.settings), input.active ? 1 : 0, token, policy, id ? 0 : input.expectedVersion, tenantId, input.expectedVersion)];
  for (const card of chain) if (card !== cardId) statements.push(db.prepare(`UPDATE visit_stamp_cards SET group_policy_json=? WHERE id=? AND ${won}`).bind(policy, card, ...win));
  for (const store of leaving) {
    const account = store.line_account_id, before = JSON.parse(store.previous_links_json) as { links: string[] };
    statements.push(
      db.prepare(`DELETE FROM visit_stamp_group_stores WHERE line_account_id=? AND card_id=? AND ${won}`).bind(account, root, ...win),
      db.prepare(`DELETE FROM visit_stamp_card_accounts WHERE line_account_id=? AND card_id IN (${marks(chain)}) AND ${won}`).bind(account, ...chain, ...win),
      ...before.links.map(link => db.prepare(`INSERT OR IGNORE INTO visit_stamp_card_accounts(card_id,line_account_id) SELECT ?,? WHERE ${won}`).bind(link, account, ...win)),
      store.previous_card_id
        ? db.prepare(`UPDATE OR IGNORE visit_stamp_qr_codes SET card_id=? WHERE card_id=? AND line_account_id=? AND kind='storefront' AND status='active' AND ${won}`).bind(store.previous_card_id, root, account, ...win)
        : db.prepare(`UPDATE visit_stamp_qr_codes SET status='revoked' WHERE card_id=? AND line_account_id=? AND kind='storefront' AND status='active' AND ${won}`).bind(root, account, ...win),
    );
  }
  for (const plan of plans) {
    statements.push(
      db.prepare(`INSERT INTO visit_stamp_group_stores(line_account_id,card_id,rules_json,previous_card_id,previous_links_json,transfer_mode,joined_at) SELECT ?,?,?,?,?,?,? WHERE ${won}`)
        .bind(plan.accountId, root, JSON.stringify(plan.rules), plan.previous, JSON.stringify({ links: plan.links, chain: plan.chain }), plan.mode, joinedAt, ...win),
      db.prepare(`DELETE FROM visit_stamp_card_accounts WHERE line_account_id=? AND ${won}`).bind(plan.accountId, ...win),
    );
    // 貼ってある店頭のQRは、そのまま共通カードにたまる。
    if (plan.previous) statements.push(db.prepare(`UPDATE OR IGNORE visit_stamp_qr_codes SET card_id=? WHERE card_id=? AND line_account_id=? AND kind='storefront' AND status='active' AND ${won}`).bind(root, plan.previous, plan.accountId, ...win));
  }
  for (const card of chain) for (const account of accountIds) statements.push(db.prepare(`INSERT OR IGNORE INTO visit_stamp_card_accounts(card_id,line_account_id) SELECT ?,? WHERE ${won}`).bind(card, account, ...win));
  const result = await db.batch(statements);
  if (!result[0].meta.changes) throw new StampError('カードが更新されました。読み直してください', 409);
  return readGroupCard(db, tenantId, cardId);
}

/** 店の画面で見る共通カード。使っていない店は null。ほかの店だけの特典と、ほかの店の決まりは渡さない。 */
export async function readStoreGroupCard(db: D1Database, tenantId: string, accountId: string): Promise<VisitStampStoreGroupCard | null> {
  const row = await db.prepare('SELECT * FROM visit_stamp_group_stores WHERE line_account_id=?').bind(stampId(accountId)).first<StoreRow>();
  if (!row) return null;
  const { stores, ...card } = await readGroupCard(db, tenantId, row.card_id);
  const rewards = card.settings.rewards.filter(reward => !reward.accountIds || reward.accountIds.includes(accountId)).map(({ accountIds, ...reward }) => ({ ...reward, ...(accountIds ? { accountIds: [accountId] } : {}) }));
  return { ...card, settings: { ...card.settings, rewards }, store: stores.find(store => store.accountId === accountId)! };
}

/** 店が、自分の店のたまり方・ボーナス・店だけの特典を変える。 */
export async function saveStoreRules(db: D1Database, tenantId: string, accountId: string, rules: VisitStampStoreRules, expectedVersion: number): Promise<VisitStampGroupStore> {
  const store = await db.prepare('SELECT * FROM visit_stamp_group_stores WHERE line_account_id=?').bind(stampId(accountId)).first<StoreRow>();
  if (!store) throw new StampError('この店は共通カードを使っていません', 404);
  const card: CardRow = await stampCard(db, store.card_id, tenantId);
  validateStoreRules(JSON.parse(card.settings_json), rules, JSON.parse(card.group_policy_json!));
  // 統括が同時に範囲を変えた・店を外した時は、古い範囲のまま保存しない。
  const saved = await db.prepare(`UPDATE visit_stamp_group_stores SET rules_json=?,version=version+1,updated_at=datetime('now') WHERE line_account_id=? AND version=? AND card_id=?
    AND EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND version=?)`).bind(JSON.stringify(rules), accountId, expectedVersion, store.card_id, store.card_id, card.version).run();
  if (!saved.meta.changes) throw new StampError('カードが更新されました。読み直してください', 409);
  return { accountId, rules, transferMode: store.transfer_mode, version: store.version + 1, joinedAt: store.joined_at };
}
