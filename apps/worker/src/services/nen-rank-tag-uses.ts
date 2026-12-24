import {
  findTagByNormalizedName,
  getActiveAutomationsByEvent,
  getActiveOutgoingWebhooksByEvent,
  getActiveRulesByEvent,
  getNenRankSettings,
  jstNow,
  listActionScoreRulesForEvent,
  listConversionPointsForSource,
  listTagMileageGrants,
  listTagStartedScenarios,
} from '@line-crm/db';
import { listAutomationsForEvents } from '../features/automations/automation-trigger-handlers/index.js';
import { matchConditions } from './event-bus.js';
import { accountFeatureIsEnabled } from './feature-enforcement.js';
import { rankTagName } from './nen-rank-tag-name.js';
import { RankTagResolver } from './nen-tag-rules.js';

export type RankTagUseKind = 'scenario' | 'automation' | 'webhook' | 'score' | 'mileage' | 'conversion';
/** 店の指定が無く、担当者が見てよいか決まらないものは name を null にする。 */
export type RankTagUse = { kind: RankTagUseKind; id: string | null; name: string | null };

const SHOWN = 5;
/** どのタグでも動く設定を拾うための、どの設定にも書かれていないタグ。 */
const ANY_TAG = 'nen-rank-tag-uses:any';

/** 付くことがあるランクのタグ。まだタグが無いランクは、保存すると同じ名前の共通タグを使う。 */
async function attachableTagIds(db: D1Database, accountId: string, newRankNames: readonly string[]): Promise<string[]> {
  const ranks = await getNenRankSettings(db, accountId);
  const names = [...ranks.map((rank) => rank.name), ...newRankNames];
  const ids = new Set(ranks.map((rank) => rank.tag_id).filter((id): id is string => Boolean(id)));
  for (const name of new Set(names)) {
    const tag = await findTagByNormalizedName(db, rankTagName(name), null);
    if (tag) ids.add(tag.id);
  }
  return [...ids];
}

/**
 * ランクのタグが付く・外れるで動くもの。読むだけで、何も動かさない。
 *
 * 動くかどうかは、実際に動かす側と同じ判定で決める。止まっているもの・公開していないものは含めない。
 * どれか1つでも読めなければ全体を失敗にする。一部だけの一覧を「これで全部」と見せないため。
 */
export async function listRankTagUses(
  db: D1Database,
  accountId: string,
  options: { newRankNames?: readonly string[]; canSeeUnassigned: boolean },
): Promise<{ items: RankTagUse[]; total: number }> {
  const [added, removed] = await Promise.all([
    attachableTagIds(db, accountId, options.newRankNames ?? []),
    new RankTagResolver(db).managedTagIds(accountId),
  ]);
  const events = [
    ...[...added, ANY_TAG].map((tagId) => ({ tagId, action: 'add' })),
    ...[...removed, ANY_TAG].map((tagId) => ({ tagId, action: 'remove' })),
  ];
  const occurredAt = new Date().toISOString();

  const [scenarios, automations, legacyAutomations, webhooks, scores, mileage, conversions] = await Promise.all([
    listTagStartedScenarios(db, added, accountId),
    listAutomationsForEvents(db, accountId, 'tag_change', events),
    getActiveAutomationsByEvent(db, 'tag_change'),
    getActiveOutgoingWebhooksByEvent(db, 'tag_change', accountId),
    listScoreUses(db, accountId, occurredAt),
    listTagMileageGrants(db, { tagIds: added, lineAccountId: accountId, occurredAt: jstNow() }),
    listConversionPointsForSource(db, 'tag_added', accountId),
  ]);

  const shared = (kind: RankTagUseKind) => (row: { id: string; name: string; line_account_id: string | null }): RankTagUse =>
    row.line_account_id === null && !options.canSeeUnassigned
      ? { kind, id: null, name: null }
      : { kind, id: row.id, name: row.name };
  const own = (kind: RankTagUseKind) => (row: { id: string; name: string }): RankTagUse => ({ kind, id: row.id, name: row.name });

  // LINE が届き得るものを先に並べる。
  const uses: RankTagUse[] = [
    ...scenarios.map(shared('scenario')),
    ...automations.map(own('automation')),
    ...legacyAutomations
      .filter((row) => row.line_account_id === accountId && legacyAutomationMatches(row.conditions, events))
      .map(own('automation')),
    ...webhooks.map(own('webhook')),
    ...scores,
    ...mileage.map(shared('mileage')),
    ...conversions.map(shared('conversion')),
  ];
  return { items: uses.slice(0, SHOWN), total: uses.length };
}

function legacyAutomationMatches(conditions: string, events: ReadonlyArray<Record<string, unknown>>): boolean {
  let parsed: unknown;
  try { parsed = JSON.parse(conditions); } catch { return false; }
  if (parsed === null || typeof parsed !== 'object') return false;
  return events.some((eventData) => matchConditions(parsed as Record<string, unknown>, { eventData }));
}

async function listScoreUses(db: D1Database, accountId: string, occurredAt: string): Promise<RankTagUse[]> {
  if (await accountFeatureIsEnabled(db, accountId, 'mileage')) {
    const current = await listActionScoreRulesForEvent(db, {
      lineAccountId: accountId, eventType: 'tag_change', source: 'friend_tag', occurredAt,
    });
    if (current.configured) return current.rules.map((rule) => ({ kind: 'score', id: rule.id, name: rule.name }));
  }
  // 古いルールは店の区別を持たず、どの店が作ったか分からない。名前と本数は出さず、動くことだけを伝える。
  const legacy = await getActiveRulesByEvent(db, 'tag_change');
  return legacy.length > 0 ? [{ kind: 'score', id: null, name: null }] : [];
}
