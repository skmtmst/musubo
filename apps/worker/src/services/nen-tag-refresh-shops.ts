import { resolveMileageSource } from '@line-crm/db/src/mileage/index.js';
import { createFeatureJobGate } from './feature-enforcement.js';

/** NEN のタグの付け直しを、どの店でしてよいか。確かめられた店だけを対象にし、ほかの店には理由を付ける。 */

/** 付け直しの控え（先に見直す友だち・対象外の理由）を置く、店の設定のキー。 */
export const STATE_KEY = 'nen_tag_refresh';

/** 対象にしない理由。店の設定に残し、後から数えられるようにする。 */
export type ExcludedReason = 'no_member_data' | 'ec_stopped' | 'ec_off' | 'setting_unreadable' | 'photo_review_off';

type ShopBasis = {
  connector: string | null;
  hasData: 0 | 1;
  settings: Record<string, string>;
  ranks: Array<{ rank_key: string; tag_id: string | null }>;
};

/** basisText は、対象にすると決めた時の店の情報。書く時に、文字がまだ同じかを確かめる。stored は控えの今の値。 */
export type Shop = { id: string; basis: ShopBasis; basisText: string; stored: string | null; excluded: ExcludedReason | null };

const BUNDLE_KEY = 'feature.settings_bundle_v1';
const SETTING_KEYS = [BUNDLE_KEY, 'feature.specialized.catalog', 'feature.ec_commerce', 'feature.photo_review'];

/** 店を対象にするかを決める情報の全部と、ランクの設定。a は line_accounts。 */
export const SHOP_BASIS_SQL = `json_object(
  'connector', (SELECT status FROM ec_connectors WHERE line_account_id = a.id),
  'hasData', EXISTS (SELECT 1 FROM friends member JOIN nen_ec_member_snapshots held ON held.friend_id = member.id WHERE member.line_account_id = a.id),
  'settings', json((SELECT json_group_object(key, value)
    FROM (SELECT key, value FROM account_settings WHERE line_account_id = a.id AND key IN (${SETTING_KEYS.map((key) => `'${key}'`).join(', ')}) ORDER BY key))),
  'ranks', json((SELECT json_group_array(json_object('rank_key', rank_key, 'tag_id', tag_id))
    FROM (SELECT rank_key, tag_id FROM nen_rank_settings WHERE line_account_id = a.id ORDER BY annual_threshold_yen, sort_order, id))))`;

/**
 * 1. EC の接続の記録がある店は、つながっている（connected）時だけ。止めた・切れた店は、会員情報が残っていても外す。
 * 2. 接続の記録が無い店は、EC の会員情報が1件以上ある時だけ。会員情報は EC から届いた時にしか書かれないので、
 *    接続の設定画面ができる前からつながっている店と認める。
 * 3. EC と写真の審査の機能が入っている。設定が無い時は既定の値、壊れていて読めない時は外す。
 */
export async function loadShops(db: D1Database, onlyIds: readonly string[] | null = null): Promise<Shop[]> {
  const only = onlyIds && JSON.stringify(onlyIds);
  const rows = (await db.prepare(
    `SELECT a.id, s.value AS stored, ${SHOP_BASIS_SQL} AS basis
       FROM line_accounts a LEFT JOIN account_settings s ON s.line_account_id = a.id AND s.key = '${STATE_KEY}'
      WHERE (? IS NULL OR a.id IN (SELECT value FROM json_each(?)))
        AND (s.value IS NOT NULL
          OR EXISTS (SELECT 1 FROM friends f JOIN nen_ec_member_snapshots m ON m.friend_id = f.id WHERE f.line_account_id = a.id)
          OR EXISTS (SELECT 1 FROM ec_connectors c WHERE c.line_account_id = a.id AND c.status = 'connected'))
      ORDER BY a.id`,
  ).bind(only, only).all<{ id: string; stored: string | null; basis: string }>()).results;
  const gate = createFeatureJobGate();
  const shops: Shop[] = [];
  for (const { id, stored, basis: basisText } of rows) {
    const basis = JSON.parse(basisText) as ShopBasis;
    shops.push({ id, stored, basis, basisText, excluded: await excludedReason(db, id, basis, gate) });
  }
  return shops;
}

async function excludedReason(
  db: D1Database, id: string, { connector, hasData, settings }: ShopBasis, gate: ReturnType<typeof createFeatureJobGate>,
): Promise<ExcludedReason | null> {
  if (connector !== null && connector !== 'connected') return 'ec_stopped';
  if (hasData !== 1) return 'no_member_data';
  try {
    if (hasUnreadableSetting(settings)) return 'setting_unreadable';
    if (await resolveMileageSource(db, id) !== 'ec') return 'ec_off';
    return await gate.canRun(db, id, 'photo_review', 'NEN tag refresh') ? null : 'photo_review_off';
  } catch { return 'setting_unreadable'; }
}

/**
 * 機能の設定に、壊れた値があるか。共通の読み方は壊れた値を「未設定」と同じ既定のオンに戻すので、
 * 切ったつもりの店が対象に戻らないよう、付け直しの前にここで見分ける。
 */
function hasUnreadableSetting(saved: Record<string, string>): boolean {
  const parse = (key: string): unknown => { try { return JSON.parse(saved[key]) as unknown; } catch { return undefined; } };
  const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
  let bundled: Record<string, unknown> = {};
  if (BUNDLE_KEY in saved) {
    const bundle = parse(BUNDLE_KEY);
    if (!isRecord(bundle) || !Number.isInteger(bundle.version) || Number(bundle.version) < 1 || !isRecord(bundle.data)) return true;
    if (bundle.data.features !== undefined && !isRecord(bundle.data.features)) return true;
    bundled = bundle.data.features ?? {};
  }
  return ['ec_commerce', 'photo_review'].some((feature) => {
    if (feature in bundled) return typeof bundled[feature] !== 'boolean';
    if (!(`feature.${feature}` in saved)) return false;
    const value = parse(`feature.${feature}`);
    return typeof (isRecord(value) ? value.enabled : value) !== 'boolean';
  });
}
