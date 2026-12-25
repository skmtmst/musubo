import type { VisitStampCard, VisitStampCardInput, VisitStampSettings } from '@line-crm/shared';
import { logger } from '@line-crm/shared/server';
import type { Env } from '../worker-env.js';
import { dbFor } from './db-router.js';
import { latestStampCard, readStampCard, stampCard, stampProgramCards, stampSeriesId, type CardRow } from './visit-stamp-definition-read.js';
import { checkStampWrite, lengthOf, linkOf, saveStampCard } from './visit-stamp-definition-save.js';
import { freezeLegacyStampMembers, stampCasGuard } from './visit-stamp-members.js';
import { stampQueryBudgetLeft } from './visit-stamp-query-budget.js';
import { StampError, stampId, validateStampSettings } from './visit-stamp-rules.js';

const PROGRAM_UPGRADE_CURSOR_KEY = 'visit_stamps.program_upgrade_cursor';
/** 1つの組を切り替えるのに残しておく問い合わせ回数（前検査は1枚あたり数回、書き込みは1回）。 */
const PROGRAM_SWITCH_QUERY_RESERVE = 60;

export function ensureMilestoneSlotCount(settings: VisitStampSettings): VisitStampSettings {
  if (!settings || !Array.isArray(settings.rewards) || settings.rewards.length === 0) return settings;
  if (settings.slotCount !== undefined) return settings;
  const maxReward = Math.max(1, ...settings.rewards.map(r => (Number.isSafeInteger(r?.stamps) ? r.stamps : 1)));
  return { ...settings, slotCount: maxReward };
}

function normalizeExistingCardSettings(settings: VisitStampSettings, nextSeriesId?: string): VisitStampSettings {
  const maxReward = Math.max(1, ...settings.rewards.map(r => r.stamps));
  const slotCount = Number.isSafeInteger(settings.slotCount) && settings.slotCount! >= 1
    ? Math.max(settings.slotCount!, maxReward)
    : maxReward;
  return {
    ...settings,
    slotCount,
    ...(settings.completion === 'next_card' && nextSeriesId ? { nextCardId: nextSeriesId } : {}),
  };
}

async function assertNoDuplicateUserWallets(db: D1Database, card: CardRow): Promise<void> {
  const duplicate = await db
    .prepare(
      `SELECT 1 FROM visit_stamp_wallets w JOIN friends f ON f.id=w.friend_id JOIN line_accounts a ON a.id=f.line_account_id
       WHERE w.card_id=? AND a.tenant_id=? AND f.user_id IS NOT NULL GROUP BY f.user_id HAVING COUNT(*)>1 LIMIT 1`,
    )
    .bind(card.id, card.tenant_id)
    .first();
  if (duplicate) throw new StampError('同じお客さまに別々の発行済みカードがあります。管理者が確認してください', 409);
}

interface PreparedCard {
  row: CardRow;
  series: string;
  stage: number;
  shouldWrite: boolean;
  expectedVersion: number;
  name: string;
  active: boolean;
  accountIds: string[];
  storedAccountsJson: string;
  settings: VisitStampSettings;
}

/** 1枚分の前検査。上書きの入力が無いカードは、今の設定を新ルールの形にそろえるだけ。 */
async function prepareProgramCard(
  db: D1Database,
  row: CardRow,
  stage: number,
  override?: { cardId: string; tenantId: string; input: VisitStampCardInput },
): Promise<PreparedCard> {
  const series = stampSeriesId(row);
  const storedAccounts = (
    await db
      .prepare('SELECT line_account_id FROM visit_stamp_card_accounts WHERE card_id=? ORDER BY line_account_id')
      .bind(row.id)
      .all<{ line_account_id: string }>()
  ).results.map(r => r.line_account_id);
  const storedAccountsJson = JSON.stringify(storedAccounts);

  const shouldWrite = !!override || row.reward_rule === 'balance';
  const accountIds = override ? override.input.accountIds : storedAccounts;
  if (!accountIds.length) throw new StampError('押せる店舗を選んでください', 400, ['accountIds']);

  let settings: VisitStampSettings;
  if (override) {
    settings = { ...override.input.settings };
    if (settings.completion === 'next_card') {
      settings.nextCardId = stampSeriesId(await latestStampCard(db, settings.nextCardId!, row.tenant_id));
    }
  } else {
    const raw = JSON.parse(row.settings_json) as VisitStampSettings;
    const nextSeries = raw.completion === 'next_card' && raw.nextCardId
      ? stampSeriesId(await latestStampCard(db, raw.nextCardId, row.tenant_id))
      : undefined;
    settings = normalizeExistingCardSettings(raw, nextSeries);
    validateStampSettings(settings);
  }

  if (shouldWrite) {
    await checkStampWrite(db, row.tenant_id, [{
      own: { id: row.id, version: override ? override.input.expectedVersion : row.version },
      series,
      accountIds,
      link: linkOf(settings, [series], true),
      length: lengthOf(settings),
    }]);
  }
  if (row.reward_rule === 'balance') await assertNoDuplicateUserWallets(db, row);

  return {
    row,
    series,
    stage,
    shouldWrite,
    expectedVersion: override ? override.input.expectedVersion : row.version,
    name: override ? override.input.name.trim() : row.name,
    active: override ? override.input.active : row.active === 1,
    accountIds,
    storedAccountsJson,
    settings,
  };
}

/** 前検査の後に版・方式・店舗の割り当てが変わっていたら、batch 全体を止める。 */
function programCardGuards(db: D1Database, item: PreparedCard): D1PreparedStatement[] {
  return [
    stampCasGuard(
      db,
      'EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND tenant_id=? AND version=? AND is_current=1 AND reward_rule=?)',
      [item.row.id, item.row.tenant_id, item.expectedVersion, item.row.reward_rule],
    ),
    stampCasGuard(
      db,
      '(SELECT json_group_array(line_account_id) FROM (SELECT line_account_id FROM visit_stamp_card_accounts WHERE card_id=? ORDER BY line_account_id)) IS ?',
      [item.row.id, item.storedAccountsJson],
    ),
  ];
}

/** 今の版を外し、新ルールの版と店舗の割り当てを書く。旧ルールのカードは持っている人の固定も同じ batch で書く。 */
function programCardEdition(db: D1Database, item: PreparedCard, definition: string, programId: string, freeze: boolean): D1PreparedStatement[] {
  const token = crypto.randomUUID();
  return [
    db.prepare('UPDATE visit_stamp_cards SET is_current=0,write_token=? WHERE id=? AND tenant_id=? AND version=? AND is_current=1')
      .bind(token, item.row.id, item.row.tenant_id, item.expectedVersion),
    stampCasGuard(db, 'changes()=1'),
    db.prepare(
      `INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,write_token,version,reward_rule,series_id,is_current)
       VALUES(?,?,?,?,?,?,?,'milestone',?,1)`,
    ).bind(definition, item.row.tenant_id, item.name, JSON.stringify(item.settings), item.active ? 1 : 0, token, item.row.version + 1, item.series),
    db.prepare(
      `INSERT INTO visit_stamp_card_accounts(card_id,line_account_id)
       SELECT ?,value FROM json_each(?) WHERE EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?)`,
    ).bind(definition, JSON.stringify(item.accountIds), definition, token),
    ...(freeze && item.row.reward_rule === 'balance' ? freezeLegacyStampMembers(db, item.row, programId, definition, token, item.stage) : []),
  ];
}

/**
 * 次の種類を足す保存で、元カードより上流にある旧ルールのカードも同じ batch で新ルールへ替える文。
 * 持っている人の固定は保存側が組全体に書くので、ここでは版の切り替えだけを返す。
 */
export async function upstreamLegacySwitchStatements(db: D1Database, cardId: string, tenantId: string): Promise<D1PreparedStatement[]> {
  const target = await latestStampCard(db, stampId(cardId), tenantId);
  if (target.reward_rule !== 'balance') return [];
  const programCards = await stampProgramCards(db, target.id);
  const index = programCards.findIndex(c => stampSeriesId(c) === stampSeriesId(target));
  const statements: D1PreparedStatement[] = [];
  for (const [stage, row] of programCards.slice(0, index).entries()) {
    if (row.reward_rule !== 'balance') continue;
    const item = await prepareProgramCard(db, row, stage);
    statements.push(...programCardGuards(db, item), ...programCardEdition(db, item, crypto.randomUUID(), stampSeriesId(programCards[0]), false));
  }
  return statements;
}

/**
 * つながる種類の組（ノーマル・シルバー・ゴールドなど）を1つの取引でまとめて新ルールへ切り替える。
 * D1 の複合 SELECT 上限（5）と束縛上限（100）を超えないよう、前検査は1枚ずつ、batch 内は版・所属の CAS で確定する。
 */
export async function switchStampProgramToMilestone(
  db: D1Database,
  cardId: string,
  override?: { cardId: string; tenantId: string; input: VisitStampCardInput },
): Promise<{ switched: number; card?: VisitStampCard }> {
  const target = override
    ? await latestStampCard(db, stampId(override.cardId), override.tenantId)
    : await latestStampCard(db, cardId);
  const programCards = await stampProgramCards(db, target.id);
  const targetSeries = stampSeriesId(target);
  const otherLegacy = programCards.filter(c => c.reward_rule === 'balance' && stampSeriesId(c) !== targetSeries);

  if (override && otherLegacy.length === 0) {
    const saved = await saveStampCard(db, override.tenantId, override.input, override.cardId);
    return { switched: target.reward_rule === 'balance' ? 1 : 0, card: saved };
  }

  const legacyCount = programCards.filter(c => c.reward_rule === 'balance').length;
  if (!override && legacyCount === 0) return { switched: 0 };

  if (override) {
    const inp = override.input;
    if (
      !inp || typeof inp.name !== 'string' || !inp.name.trim() || inp.name.length > 100
      || typeof inp.active !== 'boolean' || !Number.isSafeInteger(inp.expectedVersion)
      || !Array.isArray(inp.accountIds) || !inp.accountIds.length || inp.accountIds.length > 100
      || new Set(inp.accountIds).size !== inp.accountIds.length
    ) {
      throw new StampError('カードと店舗の設定を確認してください');
    }
    validateStampSettings(inp.settings);
    if (!Number.isSafeInteger(inp.settings.slotCount) || inp.settings.slotCount! < 1 || inp.settings.rewards.some(r => r.stamps > inp.settings.slotCount!)) {
      throw new StampError('マスの数と特典の場所を確認してください');
    }
    for (const a of inp.accountIds) stampId(a);
    if (target.version !== inp.expectedVersion) throw new StampError('カードが更新されました。読み直してください', 409);
  }

  const prepared: PreparedCard[] = [];
  for (const [stage, row] of programCards.entries()) {
    prepared.push(await prepareProgramCard(db, row, stage, override && stampSeriesId(row) === targetSeries ? override : undefined));
  }

  const programId = prepared[0].series;
  const statements: D1PreparedStatement[] = [];
  for (const item of prepared) statements.push(...programCardGuards(db, item));

  let switched = 0;
  let editedDefinitionId: string | undefined;
  for (const item of prepared) {
    if (!item.shouldWrite) continue;
    const definition = crypto.randomUUID();
    if (override && item.series === targetSeries) editedDefinitionId = definition;
    if (item.row.reward_rule === 'balance') switched += 1;
    statements.push(...programCardEdition(db, item, definition, programId, true));
  }

  try {
    await db.batch(statements);
  } catch (error) {
    if (error instanceof StampError) throw error;
    if (/UNIQUE constraint failed.*visit_stamp_cards|STAMP_STATE_CHANGED|malformed JSON/.test(String(error))) {
      throw new StampError('カードが更新されました。読み直してください', 409);
    }
    throw error;
  }

  const card = editedDefinitionId
    ? await readStampCard(db, await stampCard(db, editedDefinitionId, override!.tenantId))
    : undefined;
  return { switched, card };
}

/**
 * 旗が有効な時だけ、旧ルールのカード組を上限数ずつ新ルールの版へ自動切替する。
 * 二度走っても同じ結果になり、途中で止まっても次の実行で続きの組から進む。
 */
export async function upgradeLegacyStampPrograms(
  env: Pick<Env['Bindings'], 'DB' | 'VISIT_STAMP_MILESTONE_ENABLED'>,
  options?: { limit?: number },
): Promise<{ upgradedPrograms: number; upgradedCards: number; skippedPrograms: number }> {
  if (env.VISIT_STAMP_MILESTONE_ENABLED !== 'true') {
    return { upgradedPrograms: 0, upgradedCards: 0, skippedPrograms: 0 };
  }
  const db = dbFor(env as Env['Bindings']);
  const limit = Math.max(1, Math.min(options?.limit ?? 5, 25));
  const seenPrograms = new Set<string>();
  // 失敗し続ける組が先頭にあっても後ろの組が隠れないよう、前回の続きから読み、最後まで行ったら先頭へ戻る。
  const saved = await db.prepare('SELECT value FROM platform_settings WHERE key=?').bind(PROGRAM_UPGRADE_CURSOR_KEY).first<{ value: string }>();
  let cursor = saved?.value ?? '';
  let wrapped = cursor === '';
  let scanned = 0;
  let upgradedPrograms = 0;
  let upgradedCards = 0;
  let skippedPrograms = 0;

  while (upgradedPrograms < limit && scanned < 100 && stampQueryBudgetLeft(db) >= PROGRAM_SWITCH_QUERY_RESERVE) {
    const candidates = (
      await db
        .prepare("SELECT id FROM visit_stamp_cards WHERE is_current=1 AND reward_rule='balance' AND id>? ORDER BY id LIMIT 20")
        .bind(cursor)
        .all<{ id: string }>()
    ).results;
    if (!candidates.length) {
      cursor = '';
      if (wrapped) break;
      wrapped = true;
      continue;
    }

    for (const candidate of candidates) {
      if (upgradedPrograms >= limit || scanned >= 100 || stampQueryBudgetLeft(db) < PROGRAM_SWITCH_QUERY_RESERVE) break;
      cursor = candidate.id;
      scanned += 1;

      let programId: string;
      try {
        const cards = await stampProgramCards(db, candidate.id);
        programId = stampSeriesId(cards[0]);
      } catch {
        skippedPrograms += 1;
        logger.warn('visit_stamps.program_upgrade_skipped');
        continue;
      }
      if (seenPrograms.has(programId)) continue;
      seenPrograms.add(programId);

      try {
        const res = await switchStampProgramToMilestone(db, programId);
        if (res.switched > 0) {
          upgradedPrograms += 1;
          upgradedCards += res.switched;
        }
      } catch {
        skippedPrograms += 1;
        logger.warn('visit_stamps.program_upgrade_skipped');
      }
    }
  }

  await db.prepare('INSERT INTO platform_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .bind(PROGRAM_UPGRADE_CURSOR_KEY, cursor).run();
  return { upgradedPrograms, upgradedCards, skippedPrograms };
}
