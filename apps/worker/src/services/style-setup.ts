export { starter } from './style-starter-set.js';
import { materializeInitialMenuAssets } from './style-initial-assets.js';
import { starter } from './style-starter-set.js';
import { checkSelectableAccountStyle, DEFAULT_TENANT_ID, restaurantDefaultFeatures, restaurantGuideMenu, type AccountStyle, type SetupAnswer } from '@line-crm/shared';
import { storeFeatureInitialization } from '@line-crm/db/src/store-feature-initialization.js';

export * from './style-setup-core.js';
export * from './style-starter-definition.js';
export { featureReadiness, styleWarnings } from './style-readiness.js';
import { StyleError, checkStyle, readAnswers } from './style-setup-core.js';
import { readDefinition, standardStarter } from './style-starter-definition.js';
import { restaurantFollowupSeedStatement } from './restaurant-followup-rows.js';
import { restaurantWorkspaceStatements } from './style-setup-restaurant.js';
import { insertStyleStarterItems } from './style-starter-insert.js';
import { logger } from '@line-crm/shared/server';
import { HqTemplateError } from './hq-templates/tag.js';
import { closeFeatureOffRunStatements } from '../features/automations/automation-feature-off/index.js';
import { applyCatalogStarter, type StarterCatalogRuntime } from './style-starter-catalog-apply.js';
export {profile,profileAnswers,type StyleProfile} from './style-profile.js';
import {profile,profileAnswers,hasPendingStyleSelection} from './style-profile.js';
function assertVersion(expected: unknown, actual: number) {
  if (!Number.isInteger(expected) || expected !== actual)
    throw new StyleError('version_conflict', 409);
}
export async function saveProfile(
  db: D1Database,
  account: string,
  tenant: string | null,
  actor: string,
  input: Record<string, unknown>,
  options: {
    initialSelectionPending?: boolean;
    initializingAccount?: boolean;
    images?: R2Bucket;
    catalogRuntime?: StarterCatalogRuntime;
    provisionRestaurantWorkspace?: boolean;
    /** デリバリーの受信と再送は統括の許可を見るため、本番では飲食店を選んだときに許可も付ける。 */
    grantRestaurantPack?: boolean;
    /** 検証環境では、準備中の使い方も選べる。 */
    deployEnv?: string;
  } = {},
) {
  const current = await profile(db, account);
  assertVersion(input.expectedVersion, current?.version ?? 0);
  const submittedAnswers =
    input.answers === undefined ? {} : readAnswers(input.answers);
  const chosenStyle =
    submittedAnswers.style?.mode === 'configured'
      ? submittedAnswers.style.value
      : undefined;
  if (chosenStyle !== undefined) {
    checkStyle(chosenStyle);
    if (input.style !== undefined && input.style !== chosenStyle)
      throw new StyleError('invalid_style');
  }
  const style = checkStyle(
    input.style ?? chosenStyle ?? current?.style ?? 'standard',
  );
  if (!options.initializingAccount) {
    const styleCheck = checkSelectableAccountStyle(style, current?.style ?? 'standard', options.deployEnv);
    if (!styleCheck.ok) throw new StyleError(styleCheck.code, 422);
  }
  if (submittedAnswers.restaurantMenuPreset && (
    !restaurantGuideMenu(style, submittedAnswers.restaurantMenuPreset)
    || submittedAnswers.image?.value !== 'simple'
    || input.confirmInitialMenu !== true
  )) throw new StyleError('invalid_answers');
  const switching = !!current && current.style !== style;
  const saved = switching
    ? await db.prepare('SELECT answers_json,cards_json,metrics_json FROM account_style_preferences WHERE line_account_id=? AND style=?').bind(account, style).first<{ answers_json: string; cards_json: string | null; metrics_json: string | null }>()
    : current;
  const answers = {
    ...JSON.parse(saved?.answers_json ?? '{}'),
    ...submittedAnswers,
  } as Record<string, SetupAnswer>;
  const menuPreset = restaurantGuideMenu(style, answers.restaurantMenuPreset);
  const styleMode =
    options.initialSelectionPending ? 'later' : input.styleMode ??
    submittedAnswers.style?.mode ??
    (input.style !== undefined
      ? 'configured'
      : (current?.selection_mode ?? 'later'));
  if (!['configured', 'later', 'manual'].includes(styleMode as string))
    throw new StyleError('invalid_style_mode');
  const selected = styleMode === 'configured';
  const explicitSelection = input.style !== undefined || input.styleMode !== undefined || submittedAnswers.style !== undefined;
  const selectionPending = options.initialSelectionPending === true
    || (!explicitSelection && hasPendingStyleSelection(current));
  if (
    submittedAnswers.style &&
    input.styleMode !== undefined &&
    input.styleMode !== submittedAnswers.style.mode
  )
    throw new StyleError('invalid_style_mode');
  answers.style = {
    mode: styleMode as SetupAnswer['mode'],
    ...(selected ? { value: style } : {}),
    ...(selectionPending ? { selectionPending: true } : {}),
  };
  const now = new Date().toISOString(),
    version = (current?.version ?? 0) + 1;
  const settings = { ...JSON.parse(current?.settings_json ?? '{}') };
  if (input.settings !== undefined) {
    if (
      !input.settings ||
      typeof input.settings !== 'object' ||
      Array.isArray(input.settings)
    )
      throw new StyleError('invalid_settings');
    for (const [k, v] of Object.entries(input.settings)) {
      if (
        ![
          'returnDays',
          'recallFallbackDays',
          'recallMultiplier',
          'inactiveDays',
          'nextBookingHours',
          'noShowDays',
          'minimumSample',
        ].includes(k) ||
        typeof v !== 'number' ||
        !Number.isFinite(v) ||
        v <= 0 ||
        v > 365
      )
        throw new StyleError('invalid_settings');
      settings[k] = v;
    }
  }
  const cards = saved?.cards_json ?? null;
  const metrics = saved?.metrics_json ?? null;
  const statements: D1PreparedStatement[] = [];
  // CAS が失敗したら、作成した見本も含め D1 batch 全体を中断する。
  statements.push(
    db
      .prepare(
        `SELECT json(CASE WHEN COALESCE((SELECT version FROM account_styles WHERE line_account_id=?),0)=? THEN '{}' ELSE 'STYLE_VERSION_CONFLICT' END)`,
      )
      .bind(account, current?.version ?? 0),
  );
  if (switching) {
    statements.push(db.prepare(`INSERT INTO account_style_preferences(line_account_id,style,answers_json,cards_json,metrics_json)
      SELECT line_account_id,style,answers_json,cards_json,metrics_json FROM account_styles WHERE line_account_id=?
      ON CONFLICT(line_account_id,style) DO UPDATE SET answers_json=excluded.answers_json,cards_json=excluded.cards_json,metrics_json=excluded.metrics_json`).bind(account));
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO account_styles(line_account_id,style,answers_json,cards_json,metrics_json,settings_json,version,updated_at,updated_by,selected_at,selection_mode,first_selected_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(line_account_id) DO UPDATE SET style=excluded.style,answers_json=excluded.answers_json,cards_json=excluded.cards_json,metrics_json=excluded.metrics_json,settings_json=excluded.settings_json,version=excluded.version,updated_at=excluded.updated_at,updated_by=excluded.updated_by,selected_at=excluded.selected_at,selection_mode=excluded.selection_mode,first_selected_at=COALESCE(account_styles.first_selected_at,excluded.first_selected_at)`,
      )
      .bind(
        account,
        style,
        JSON.stringify(answers),
        cards,
        metrics,
        JSON.stringify(settings),
        version,
        now,
        actor,
        selected ? now : null,
        styleMode,
        selected ? now : null,
      ),
  );
  if (selected && style === 'restaurant') {
    // 前の形の設定でオフの店は、この初期値でオンに変わる。オフの間の実行は先に閉じて送らない。
    statements.push(...closeFeatureOffRunStatements(db, { accountId: account, now }));
    // 既存の手動設定は守る。初めて飲食店を選んだ時だけ、サイドバーと同じ初期値を一括保存する。
    statements.push(db.prepare(`INSERT OR IGNORE INTO account_settings
      (id, line_account_id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(crypto.randomUUID(), account, 'feature.settings_bundle_v1', JSON.stringify({
        version: 1,
        data: { features: restaurantDefaultFeatures(), sidebarOrder: null, sidebarItemOrder: null },
      }), now, now));
    // 飲食店の間は機能設定でもオフにできない。別の業種のときに保存されたオフを残すと、お客さまの画面と通知が止まる。
    statements.push(db.prepare(`UPDATE account_settings SET value=json_set(value,'$.data.features.restaurant_test',json('true')),updated_at=?
      WHERE line_account_id=? AND key='feature.settings_bundle_v1' AND json_valid(value)
        AND json_extract(value,'$.data.features.restaurant_test')=0`).bind(now, account));
    if (options.grantRestaurantPack) {
      statements.push(db.prepare(`UPDATE tenants SET feature_packs=json_insert(CASE WHEN json_valid(feature_packs) THEN feature_packs ELSE '[]' END,'$[#]','restaurant')
        WHERE id=? AND NOT EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(feature_packs) THEN feature_packs ELSE '[]' END) WHERE value='restaurant')`)
        .bind(tenant ?? DEFAULT_TENANT_ID));
    }
    if (explicitSelection && options.provisionRestaurantWorkspace) {
      statements.push(...restaurantWorkspaceStatements(db, account, tenant));
    }
    statements.push(restaurantFollowupSeedStatement(db, { accountId: account }));
  }
  const previousAnswers = JSON.parse(saved?.answers_json ?? '{}') as Record<
    string,
    SetupAnswer
  >;
  statements.push(
    storeFeatureInitialization(db, account, tenant, actor, Date.parse(now)),
  );
  const changedAnswers = Object.fromEntries(
    Object.entries(submittedAnswers).filter(
      ([key, value]) =>
        JSON.stringify(previousAnswers[key]) !== JSON.stringify(value),
    ),
  );
  // 回答保存で実予約設定を変更しない。画面の確認後、既存の版付き設定 API で反映する。
  const bookingSettingsChanges = Object.entries(changedAnswers).map(
    ([key, answer]) => ({ key, answer }),
  );
  const preparedSet = await starter(db,tenant,style,answers.image?.value==='simple');
  if (selected && answers.image?.mode==='configured' && answers.image.value==='simple')
    await materializeInitialMenuAssets(db,options.images,account,style,preparedSet.definition,menuPreset);
  const { set, inserted, updated, skipped } = await insertStyleStarterItems(
    db,
    account,
    tenant,
    actor,
    input,
    selected || options.initialSelectionPending === true,
    style,
    answers,
    statements,
    now,
    {set:preparedSet,preservePreviousStyles:selected && !!current && !current.first_selected_at},
  );
  statements.push(
    db
      .prepare(
        'INSERT INTO style_change_logs(id,line_account_id,actor_id,action,before_json,after_json,created_at) VALUES(?,?,?,?,?,?,?)',
      )
      .bind(
        crypto.randomUUID(),
        account,
        actor,
        'profile.save',
        current ? JSON.stringify(current) : null,
        JSON.stringify({ style, answers, version }),
        now,
      ),
  );
  try {
    await db.batch(statements);
  } catch (e) {
    if (String(e).includes('malformed JSON'))
      throw new StyleError('version_conflict', 409);
    throw e;
  }
  let catalogApplication: import('@line-crm/shared').StarterCatalogApplyResult | undefined;
  if(set.definition.mode==='catalog' && tenant && selected) {
    try { catalogApplication=await applyCatalogStarter(db,tenant,account,actor,style,options.catalogRuntime); }
    catch(error) {
      const expected=error instanceof StyleError || (error instanceof HqTemplateError && error.status<500);
      if(!expected) {
        logger.error('style_starter_catalog_failed');
        try{await options.catalogRuntime?.reportError?.(error instanceof Error?error:new Error('catalog_application_failed'))}catch{logger.error('style_starter_catalog_report_failed')}
      }
      catalogApplication={mode:'catalog',items:(set.definition.selections??[]).map(item=>({...item,state:expected?'blocked':'failed',reason:expected?error.code:'catalog_application_failed'}))};
    }
  }
  return {
    catalogApplication,
    style,
    styleMode,
    styleSelected: selected,
    shouldPromptStyleSelection: selectionPending,
    answers,
    settings,
    changedAnswers,
    bookingSettingsChanges,
    version,
    inserted,
    updated,
    skipped,
    starterSet: { id: set.id, version: set.version },
  };
}
/** 所有権と接続を検証した作成処理からだけ呼び、読取で設定を書かない。 */
export async function initializeAccountStyle(
  db: D1Database,
  account: string,
  tenant: string | null,
  actor: string,
  selectedStyle?: AccountStyle,
  catalogRuntime?: StarterCatalogRuntime,
) {
  if (selectedStyle !== undefined) {
    return saveProfile(db, account, tenant, actor, { expectedVersion: 0, style: checkStyle(selectedStyle) }, { catalogRuntime, initializingAccount: true });
  }
  return saveProfile(db, account, tenant, actor, {
    expectedVersion: 0,
    style: 'standard',
  }, { initialSelectionPending: true, catalogRuntime });
}
