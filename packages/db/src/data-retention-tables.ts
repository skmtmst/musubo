import manifest from './data-retention-tables.json';
import foreignKeyManifest from './data-retention-foreign-keys.json';
import { tenantPurgeFinishedCondition } from './tenant-data-retention.js';

/**
 * 退会後の顧客データ削除（★36-2）で、bootstrap.sql の表を1つずつ分類した表。
 *
 * 分類は3つだけにする。
 *   purge  … その統括の顧客データ。保存期限が切れたら消す。
 *   retain … 監査・支払・審査の記録。統括に紐づいていても消さない。
 *   global … 統括に紐づかない基盤・マスタ・運営の表。そもそも消す対象にならない。
 *
 * 新しい表を足したのに分類を書き忘れると、顧客データが消えずに残る。
 * それを見落とさないため data-retention-tables.test.ts が bootstrap.sql と
 * この表を突き合わせ、分類漏れがあればテストを落とす。
 */
export type RetentionCategory = 'purge' | 'retain' | 'global';

/**
 * その表の行が、どの統括のものかを決める道すじ。
 *
 * tenant      … 列に統括IDがそのまま入っている。
 * lineAccount … 列にLINEアカウントIDが入っている。アカウントは統括に属する。
 * parent      … 親表の行に属する。親をたどると最後は tenant か lineAccount に着く。
 * hqMedia     … 店のメディアと、統括台帳が所有する店に属さない原本。
 * publicIngress … 受信の種類ごとに成果地点または計測サイトから統括をたどる。
 */
export type RetentionScope =
  | { by: 'hqMedia'; column: string }
  | { by: 'broadcast'; column: string }
  | { by: 'publicIngress'; column: string }
  | { by: 'workflow'; column: string }
  | { by: 'tenant'; column: string }
  | { by: 'lineAccount'; column: string }
  | { by: 'parent'; column: string; parent: string; parentColumn: string };

export interface RetentionTable {
  category: RetentionCategory;
  /** 解約後も残す会計記録の最終期限。通常の統括削除とは別の期限処理で扱う。 */
  financialRetention?: string;
  /** global の表には紐づけがないので入らない。 */
  scope?: RetentionScope;
}

export const RETENTION_TABLES: Record<string, RetentionTable> = manifest as Record<
  string,
  RetentionTable
>;

/** 分類表に載っている表の名前。 */
export function retentionTableNames(): string[] {
  return Object.keys(RETENTION_TABLES);
}

/** bootstrap.sql の外部キー1本。子の列が親の列を指す。 */
export interface RetentionForeignKey {
  child: string;
  parent: string;
  columns: string[];
  parentColumns: string[];
  onDelete: string;
}

/** 外部キーの一覧。scripts/generate-retention-foreign-keys.mjs が bootstrap.sql から作る。 */
export const RETENTION_FOREIGN_KEYS: ReadonlyArray<RetentionForeignKey> = Object.entries(
  foreignKeyManifest as Record<string, string[][]>,
).flatMap(([child, edges]) => edges.map(([parent, columns, parentColumns, onDelete]) => ({
  child, parent, columns: columns.split(','), parentColumns: parentColumns.split(','), onDelete,
})));

/**
 * 表どうしが互いを指し合う所の切り方。ここに書いた外部キーだけ、順番の決まりから外す。
 *
 * table … 先に消す表。referrer … その表を指している表。columns … referrer の指す列。
 * clear が有る物は、table の行を消すのと同じ batch で referrer の列を空にする（`?` は統括ID）。
 * clear が無い物は、削除時に SQLite が列を空にする（ON DELETE SET NULL）か、
 * 指している行ごと消す（ON DELETE CASCADE。行を選ぶ条件が table 側をたどる紐づけの表だけ）。
 *
 * ここに無い輪が外部キーに現れたら purgeTablesChildFirst が投げる（試験が落ちる）。
 */
export interface PurgeCycleBreak {
  table: string;
  referrer: string;
  columns: string[];
  clear?: string;
}

const LINE_ACCOUNT_OF_TENANT = 'line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = ?)';

export const PURGE_CYCLE_BREAKS: ReadonlyArray<PurgeCycleBreak> = [
  { table: 'hq_template_versions', referrer: 'hq_templates', columns: ['current_version_id'], clear: 'tenant_id = ?' },
  { table: 'action_score_rule_versions', referrer: 'action_score_rule_sets', columns: ['current_draft_version_id', 'current_published_version_id'], clear: LINE_ACCOUNT_OF_TENANT },
  { table: 'automation_versions', referrer: 'automation_definitions', columns: ['current_draft_version_id', 'current_published_version_id'], clear: LINE_ACCOUNT_OF_TENANT },
  { table: 'common_action_versions', referrer: 'common_actions', columns: ['current_draft_version_id', 'current_published_version_id'], clear: LINE_ACCOUNT_OF_TENANT },
  { table: 'mileage_reward_versions', referrer: 'mileage_rewards', columns: ['current_draft_version_id', 'current_published_version_id'], clear: LINE_ACCOUNT_OF_TENANT },
  { table: 'banner_images', referrer: 'banner_generations', columns: ['reference_image_id'], clear: 'tenant_id = ?' },
  { table: 'staff_members', referrer: 'line_accounts', columns: ['created_by_staff_id'] },
  { table: 'webinar_video_assets', referrer: 'webinars', columns: ['video_asset_id'] },
  // 回答フォームは利用アカウントの紐づけをたどって選ぶので、紐づけより先に消し、紐づけは連鎖で消える。
  { table: 'forms', referrer: 'form_accounts', columns: ['form_id'] },
  // 原本と版の画像を消し終えるまで統括台帳を残し、台帳は原本の行と一緒に連鎖で消える。
  { table: 'media', referrer: 'hq_media', columns: ['media_id'] },
];

/** 親の表ごとの、その表を指す外部キー。一覧は固定なので1回だけ作る。 */
let edgesByParent: Map<string, RetentionForeignKey[]> | null = null;
function edgesPointingAt(table: string): RetentionForeignKey[] {
  if (!edgesByParent) {
    edgesByParent = new Map();
    for (const edge of RETENTION_FOREIGN_KEYS) {
      const list = edgesByParent.get(edge.parent) ?? [];
      list.push(edge);
      edgesByParent.set(edge.parent, list);
    }
  }
  return edgesByParent.get(table) ?? [];
}

function isCycleBreak(edge: RetentionForeignKey): boolean {
  return PURGE_CYCLE_BREAKS.some((cut) => cut.table === edge.parent && cut.referrer === edge.child
    && cut.columns.some((column) => edge.columns.includes(column)));
}

/**
 * 表を「先に消す物から」並べる。edges は [先に消す表, 後に消す表]。
 * 同時に消せる表どうしは名前の順にする。輪が残ったら、関わる表の名前を付けて投げる。
 */
export function orderPurgeTables(tables: readonly string[], edges: ReadonlyArray<readonly [string, string]>): string[] {
  const known = new Set(tables);
  const later = new Map<string, Set<string>>(tables.map((name) => [name, new Set<string>()]));
  const waiting = new Map<string, number>(tables.map((name) => [name, 0]));
  for (const [first, second] of edges) {
    if (first === second || !known.has(first) || !known.has(second)) continue;
    const set = later.get(first)!;
    if (set.has(second)) continue;
    set.add(second);
    waiting.set(second, waiting.get(second)! + 1);
  }
  const ready = tables.filter((name) => waiting.get(name) === 0).sort();
  const order: string[] = [];
  while (ready.length) {
    const name = ready.shift()!;
    order.push(name);
    for (const next of later.get(name)!) {
      const left = waiting.get(next)! - 1;
      waiting.set(next, left);
      if (left === 0) {
        const at = ready.findIndex((other) => other > next);
        ready.splice(at < 0 ? ready.length : at, 0, next);
      }
    }
  }
  if (order.length < tables.length) {
    const stuck = tables.filter((name) => waiting.get(name)! > 0).sort();
    throw new Error(`消す順番に輪があります。PURGE_CYCLE_BREAKS に切り方を足してください: ${stuck.join(', ')}`);
  }
  return order;
}

/**
 * 削除対象の表を「子が先、親が後」の順に並べる。
 *
 * 親を先に消すと、子の外部キーに拒まれて止まるか、親の連鎖で子がまとめて消える
 * （1回の行数の上限が効かず、子の画像の鍵も読まれずに消える）。
 * だから bootstrap.sql の外部キーの向き（子 → 親）を全部守って並べる。
 * そのうえで、行を選ぶ条件が親をたどる表（所属の道すじ）と、版を指す表を、
 * たどる先より先に消す。
 *
 * parent の親だけでなく、lineAccount で紐づく表も line_accounts より
 * 先に消す。line_accounts 自身も削除対象なので、先に消してしまうと
 * 「そのアカウントの行」を選ぶ条件が何も選べなくなって消し残る。
 */
export function purgeTablesChildFirst(): string[] {
  /** その表の行を選ぶために、まだ残っていないといけない表。 */
  const scopeDependencies = (name: string): string[] => {
    // 第2弾の参照を残したまま親の組・申込を先に消さない。
    if (name === 'bookings') return ['booking_series','booking_groups'];
    if (name === 'hq_store_comparison_export_jobs') return ['staff_members'];
    if (name === 'line_account_hq_admin_memberships') return ['line_accounts', 'staff_members'];
    if (name === 'member_rank_notices') return ['member_rank_tiers','friends'];
    if (name === 'ec_auto_line_attribution_events') return ['ec_auto_line_sends','friends'];
    if (name === 'booking_entitlement_notices') return ['booking_pass_plans','booking_entitlements','friends'];
    if (name === 'booking_pass_purchases') return ['booking_pass_plans','booking_entitlements','friends'];
    if (name === 'broadcast_execution_contexts') return ['broadcasts','mcp_connections'];
    if (name === 'member_ranks') return ['member_rank_tiers'];
    if (name === 'hq_store_response_samples') return ['chats'];
    if (name === 'inbox_assignment_job_items') return ['inbox_assignment_jobs', 'chats'];
    if (name === 'ec_auto_line_sends') return ['ec_behavior_events'];
    if (name === 'booking_makeup_credits') return ['event_bookings'];
    // Files also reference answers and friends; remove them before either parent.
    if (name === 'form_submission_files') return ['form_submissions'];
    if (name === 'salon_visit_chart_photos') return ['media_file_scans', 'salon_visit_charts', 'friends', 'line_accounts'];
    if (name === 'scenario_source_jobs') return ['scenario_versions'];
    if (name === 'hq_form_test_tokens') return ['hq_template_versions'];
    if (name === 'hq_broadcast_saved_views' || name === 'hq_template_saved_views') return ['staff_members'];
    if (name === 'rt_held_reservation_emails') return ['rt_inbound_emails', 'rt_sync_events', 'rt_stores'];
    // 原本と版のR2鍵を回収するまで、所有を示す統括台帳を残す。
    if (name === 'media') return ['hq_media', 'line_accounts'];
    if (name === 'hq_media') return ['hq_media_groups'];
    const scope = RETENTION_TABLES[name]?.scope;
    if (!scope) return [];
    if (scope.by === 'publicIngress') return ['conversion_points', 'measurement_sites'];
    if (scope.by === 'parent') return [scope.parent];
    if (scope.by === 'workflow' || scope.by === 'broadcast' || (scope.by === 'lineAccount' && name !== 'line_accounts')) return ['line_accounts'];
    return [];
  };
  // 所属をたどる親とは別に、版を参照する削除対象を先に消す。
  // 保持対象は含めない。保持行の扱いは別途決めてから追加する。
  const versionDependencies: Record<string, string[]> = {
    automation_runs: ['automation_versions'],
    friend_scores: ['action_score_rule_versions'],
    mileage_redemptions: ['mileage_reward_versions'],
    mileage_reward_codes: ['mileage_reward_versions'],
    automation_run_steps: ['common_action_versions'],
    common_action_bindings: ['common_action_versions'],
    common_action_binding_migration_events: ['common_action_versions'],
    mileage_reward_versions: ['common_action_versions'],
    broadcasts: ['common_action_versions','line_senders'],
    templates: ['line_senders'],
    hq_template_owned_r2_keys: ['hq_template_distribution_results'],
    hq_media_publications: ['media'],
    banner_images: ['media'],
    rt_menu_items: ['media'],
    rt_reservations: ['rt_media'],
    rt_inbound_emails: ['rt_media'],
    rt_email_digests: ['rt_media'],
    rt_store_media_links: ['rt_media'],
    rt_store_media_email_settings: ['rt_media'],
    rt_held_reservation_emails: ['rt_media'],
    rt_media_verifications: ['rt_media'],
    hq_media_cleanup_jobs: ['media'],
    hq_template_distribution_results: ['hq_template_distribution_runs', 'hq_template_preflights'],
    hq_template_distribution_runs: ['hq_template_versions'],
    hq_template_preflights: ['hq_template_versions'],
    style_starter_catalog_items: ['hq_template_versions'],
  };
  const dependsOn = (name: string): string[] => [
    ...scopeDependencies(name), ...(versionDependencies[name] ?? []),
  ];
  const tables = Object.keys(RETENTION_TABLES).filter((name) => RETENTION_TABLES[name].category === 'purge');
  const edges: Array<readonly [string, string]> = [];
  for (const name of tables) for (const parent of dependsOn(name)) edges.push([name, parent]);
  for (const edge of RETENTION_FOREIGN_KEYS) {
    if (!isCycleBreak(edge)) edges.push([edge.child, edge.parent]);
  }
  return orderPurgeTables(tables, edges);
}

/**
 * 基盤の表（global）のうち、削除対象の表を ON DELETE CASCADE で指している物の扱い。
 * keep: true  … 親を消すと基盤の記録が連鎖で消えるので、指されている親の行を残す。
 * keep: false … 退会した統括の担当者・店だけの物（ログインの記録・外部接続の情報）なので、親と一緒に消えてよい。
 * ここに無い基盤の表は残す扱いにする。新しく増えたら data-retention-tables.test.ts が落ちるので、決めてから足す。
 */
export const GLOBAL_CASCADE_DECISIONS: Readonly<Record<string, { keep: boolean; reason: string }>> = {
  platform_admins: { keep: true, reason: '運営マスターの記録。統括を退会しても運営の権限と履歴は残す' },
  platform_admin_invites: { keep: true, reason: '運営マスターの招待の記録。運営の記録なので残す' },
  admin_sessions: { keep: false, reason: '担当者のログイン中の印。担当者を消すなら一緒に消えてよい' },
  admin_two_factor_challenges: { keep: false, reason: '担当者の2段階確認の途中の印。短い間だけ使う' },
  auth_step_up_attempts: { keep: false, reason: '担当者の再確認の試行回数。短い間だけ使う' },
  booking_payment_connections: { keep: false, reason: '退会した店の Stripe 接続の情報。店を消すなら接続も消す' },
  booking_stripe_connect_states: { keep: false, reason: '退会した店の Stripe 接続の手続き中の印' },
};

/**
 * 子の行が親と同じ統括の物だと、紐づけの列から決まる外部キーか。
 * そうでない子（統括の列で別に決まる物など）は、別の統括の行が親を指していることがある。
 */
function childBoundToParent(edge: RetentionForeignKey): boolean {
  const scope = RETENTION_TABLES[edge.child]?.scope;
  if (!scope || edge.columns.length !== 1 || scope.column !== edge.columns[0]) return false;
  if (scope.by === 'parent') return scope.parent === edge.parent && scope.parentColumn === edge.parentColumns[0];
  if (scope.by === 'lineAccount') return edge.parent === 'line_accounts' && edge.parentColumns[0] === 'id';
  return false;
}

const keepingCache = new Map<string, RetentionForeignKey[]>();
const keepingInProgress = new Set<string>();

/** 削除対象の表が、消す時にも行を残すことがあるか（残す条件がある・統括をまたいで使い回す・画像の台帳として残す・台帳の持ち主をたどる）。 */
function purgeTableMayKeepRows(table: string): boolean {
  if (scopePassesSharingRoot(table)) return true;
  if (purgeKeptLedgerTables().has(table) || ownerTraceLinks().has(table)) return true;
  // 読みかけの表（輪）は残すことがある扱いにする（残しすぎの側へ倒す）。
  if (keepingInProgress.has(table)) return true;
  return keepingReferences(table).length > 0;
}

/**
 * 親を ON DELETE CASCADE で指す子の行が、親を消す時にまだ残っているかもしれないか。
 * 子は先に消し終えているので、残っているのは子が残すと決めた行か、別の統括の行。
 * それを親の連鎖で消すと、残すはずの記録（2段先の監査など）や別の統括の行が消える。
 */
function cascadeChildMayRemain(edge: RetentionForeignKey): boolean {
  const category = RETENTION_TABLES[edge.child]?.category;
  if (category === 'retain') return true;
  if (category === 'global') return GLOBAL_CASCADE_DECISIONS[edge.child]?.keep ?? true;
  if (category !== 'purge') return true;
  return purgeTableMayKeepRows(edge.child) || !childBoundToParent(edge);
}

/** その表の行を、別の行がまだ指していて消すと拒まれる/残す記録や別の統括の行が連鎖で消える外部キー。 */
function keepingReferences(table: string): RetentionForeignKey[] {
  const known = keepingCache.get(table);
  if (known) return known;
  keepingInProgress.add(table);
  const found = edgesPointingAt(table).filter((edge) => {
    if (isCycleBreak(edge)) return false;
    if (edge.onDelete === 'NO ACTION' || edge.onDelete === 'RESTRICT' || edge.onDelete === 'SET DEFAULT') return true;
    return edge.onDelete === 'CASCADE' && edge.child !== table && cascadeChildMayRemain(edge);
  });
  keepingInProgress.delete(table);
  keepingCache.set(table, found);
  return found;
}

/**
 * 消す行の条件に足す「まだ指されている行は残す」条件。先頭に ` AND ` が付く（無ければ空）。
 *
 * 子の表は先に消し終えているので、ここで残るのは
 *   - 残す記録（retain）や基盤の表（global）が指している行
 *   - 別の統括の行が指している行
 *   - 同じ表の別の行が指している行（訂正・取り消しの元）。指す側が消えれば、次の文で消える
 * のどれか。指されたまま消すと外部キーに拒まれて削除全体が止まるか、残すべき記録が消える。
 * `?` は使わない。
 */
export function purgeKeepReferencedCondition(table: string): string {
  const terms = keepingReferences(table).map((edge) => {
    const match = edge.columns.map((column, index) => `purge_ref.${column} = ${table}.${edge.parentColumns[index]}`);
    if (edge.child === table) match.push(`purge_ref.rowid <> ${table}.rowid`);
    return `NOT EXISTS (SELECT 1 FROM ${edge.child} AS purge_ref WHERE ${match.join(' AND ')})`;
  });
  return terms.length ? ` AND ${allOf(terms)}` : '';
}

/**
 * 条件を AND で二分木に組む。D1 は式の深さを100段までに制限していて、
 * `a AND b AND c ...` と横に並べると40本ほどで上限に当たる（指される表の多い line_accounts は170本を超える）。
 */
function allOf(terms: string[]): string {
  if (terms.length === 1) return terms[0];
  const half = Math.ceil(terms.length / 2);
  return `(${allOf(terms.slice(0, half))} AND ${allOf(terms.slice(half))})`;
}

/**
 * 画像の鍵を持つ削除対象の表（台帳）。鍵が、複数の統括にまたがって残る行の住所でまだ使われていれば、
 * 画像は消さずに残す。行の扱いは2通り。
 *   - PURGE_KEPT_ROWS にある表（purgeKeptLedgerTables）… 行を残し、残してよい列のほかを空にする。
 *   - それ以外（個人情報を持つ添付・写真・問い合わせなど）… 鍵を残置台帳（PURGE_KEY_LEDGER）へ移し、行は消す。
 * どちらも、使い手が消えた後に消し終えた統括の残りとして画像と行を片付ける。
 */
export function purgeLedgerTables(): ReadonlySet<string> {
  ledgerCache ??= new Set(R2_KEY_REFERENCE_COLUMNS.map((entry) => entry.table).filter((table) => RETENTION_TABLES[table]?.category === 'purge'));
  return ledgerCache;
}
let ledgerCache: Set<string> | undefined;

/** 削除の後も残してよい行の決まり。keep は残す列、clear は削除の時に空にする列とその値（SQL の式）。 */
export interface PurgeKeptRowRule {
  reason: string;
  keep: readonly string[];
  clear: Readonly<Record<string, string>>;
}

/**
 * 退会した統括の削除の後も、行を残してよい表。残すのは、
 *   - 相手の統括の配信がまだ住所で使う画像を出すのに、画像の配信の口が読む行（メディア・その版・本部の公開の控え）
 *   - 鍵と統括だけを持つ残置台帳（PURGE_KEY_LEDGER）
 *   - その持ち主の統括をたどる行（ownerTraceLinks）
 * だけ。keep と clear で表の列を全部分ける（data-retention-tables.test.ts が bootstrap.sql の列と突き合わせる）。
 * 氏名・電話・本文・回答のような中身を持つ行はここに入れない。
 */
export const PURGE_KEPT_ROWS: Readonly<Record<string, PurgeKeptRowRule>> = {
  media: {
    reason: '店・本部のメディア。画像の配信の口が鍵で行を引き、種類・大きさ・名前で安全確認をし直す',
    keep: ['id', 'kind', 'filename', 'mime_type', 'size_bytes', 'width', 'height', 'duration_ms', 'r2_key', 'created_at', 'line_account_id', 'archived_at', 'revision'],
    clear: { folder_id: 'NULL', public_url: 'NULL', uploaded_by: 'NULL', archived_by: 'NULL', archive_reason: 'NULL', usage_expires_at: 'NULL', usage_consent_note: 'NULL' },
  },
  media_versions: {
    reason: 'メディアの版。画像の配信の口が公開した版を鍵で引く',
    keep: ['id', 'media_id', 'version_no', 'r2_key', 'mime_type', 'size_bytes', 'width', 'height', 'duration_ms', 'page_count', 'codec', 'content_hash', 'etag', 'scan_status', 'scanned_at', 'created_at', 'published_at'],
    clear: { scan_result: 'NULL', change_reason: 'NULL', uploaded_by: 'NULL' },
  },
  hq_media_publications: {
    reason: '本部のメディアの公開の控え。画像の配信の口が公開の鍵で引く。列は鍵・統括・メディア・大きさ・状態だけ',
    keep: ['id', 'tenant_id', 'media_id', 'r2_key', 'source_key', 'size_bytes', 'created_at', 'state'],
    clear: {},
  },
  hq_media_cleanup_jobs: {
    reason: '鍵と統括の台帳（本部の画像の片付け待ちと、個人情報を持つ台帳から移した鍵の残置）。列は鍵・統括・片付けの進み具合だけ',
    keep: ['id', 'tenant_id', 'media_id', 'kind', 'subject_id', 'keys_json', 'state', 'destructive_started', 'scan_json', 'tokens_json', 'hold_count', 'failure_count', 'alert_count', 'finished_at', 'attempts', 'lease_token', 'lease_expires_at', 'next_attempt_at', 'last_error', 'created_at'],
    clear: {},
  },
  hq_media: {
    reason: '店に属さないメディアの持ち主の統括を示す本部の台帳',
    keep: ['id', 'tenant_id', 'media_id', 'source', 'archived_at', 'created_at'],
    clear: { folder_id: 'NULL', created_by: 'NULL' },
  },
  line_accounts: {
    reason: '店のメディアの持ち主の統括を示す店。LINE の鍵と接続の列は、退会した会社の個人情報の扱いと一緒にオーナーの返事を待つ',
    keep: ['id', 'channel_id', 'name', 'channel_access_token', 'channel_secret', 'channel_access_token_encrypted', 'channel_secret_encrypted',
      'channel_access_token_updated_at', 'channel_secret_updated_at', 'login_channel_secret_updated_at', 'is_active', 'is_default', 'archived_at',
      'archived_by', 'archived_reason', 'country', 'role', 'display_order', 'og_site_name', 'og_default_image_url', 'og_default_description',
      'official_profile_url', 'created_at', 'updated_at', 'login_channel_id', 'login_channel_secret', 'liff_id', 'token_expires_at', 'friend_capacity',
      'capacity_warn_at', 'icon_url', 'parent_line_account_id', 'tenant_id', 'timezone', 'provider_id', 'revision', 'line_display_name',
      'line_picture_url', 'line_basic_id', 'line_profile_synced_at', 'inactive_reason', 'inactive_reason_detail', 'inactivated_at',
      'login_channel_secret_encrypted', 'last_webhook_received_at', 'webhook_silence_exempt', 'folder_id', 'created_by_staff_id'],
    clear: {},
  },
};

/** 鍵と統括だけを持つ残置台帳。個人情報を持つ台帳の行を消す時に、まだ使われる鍵をここへ移す。 */
export const PURGE_KEY_LEDGER = 'hq_media_cleanup_jobs';

/** 行を残す台帳（PURGE_KEPT_ROWS にある台帳）。 */
export function purgeKeptLedgerTables(): ReadonlySet<string> {
  keptLedgerCache ??= new Set([...purgeLedgerTables()].filter((table) => PURGE_KEPT_ROWS[table]));
  return keptLedgerCache;
}
let keptLedgerCache: Set<string> | undefined;

/** 行（ref で指す）から台帳の行へたどれるかを表す条件。 */
type TraceTerm = (ref: string) => string;
let traceCache: Map<string, TraceTerm[]> | undefined;

/**
 * 台帳の行から持ち主の統括をたどる途中の表と、その行が台帳の行につながるかの条件。
 * 片付けは台帳の行の所属（scope）をたどって統括を見つけるので、台帳を残す間は途中の行も残す。
 * 途中の行が先に消えると、台帳の行は誰の物か分からなくなり、画像と行がいつまでも残る。
 *   - 親をたどる表（by: parent）… 親の行
 *   - 店の表（lineAccount）… 店（line_accounts）の行
 *   - 店・本部のメディア（hqMedia）… 店の行と、店に属さないメディアの本部の台帳（hq_media）の行
 *   - 統括の列を持つ表（tenant）… 途中の行は無い
 */
export function ownerTraceLinks(): ReadonlyMap<string, readonly TraceTerm[]> {
  if (traceCache) return traceCache;
  const links = new Map<string, TraceTerm[]>();
  const add = (table: string, term: TraceTerm) => links.set(table, [...(links.get(table) ?? []), term]);
  // 行を残す台帳だけをたどる。鍵を残置台帳へ移す台帳は行を消すので、持ち主をたどる行も要らない。
  for (const ledger of purgeKeptLedgerTables()) {
    let current = ledger;
    let below: TraceTerm | null = null;
    const seen = new Set<string>();
    for (let depth = 0; !seen.has(current); depth += 1) {
      seen.add(current);
      const scope: RetentionScope | undefined = RETENTION_TABLES[current]?.scope;
      const alias = `purge_trace_${depth}`;
      const from = current;
      const inner = below;
      const leads = (column: string, ref: string, extra = '') =>
        `EXISTS (SELECT 1 FROM ${from} ${alias} WHERE ${alias}.${column} = ${ref}${extra}${inner ? ` AND ${inner(alias)}` : ''})`;
      if (!scope || scope.by === 'tenant') break;
      if (scope.by === 'parent') {
        const { column, parent, parentColumn } = scope;
        const term: TraceTerm = (ref) => leads(column, `${ref}.${parentColumn}`);
        add(parent, term);
        below = term;
        current = parent;
        continue;
      }
      if (scope.by === 'lineAccount') {
        add('line_accounts', (ref) => leads(scope.column, `${ref}.id`));
        break;
      }
      if (scope.by === 'hqMedia') {
        add('line_accounts', (ref) => leads(scope.column, `${ref}.id`));
        add('hq_media', (ref) => leads('id', `${ref}.media_id`, ` AND ${alias}.${scope.column} IS NULL`));
        break;
      }
      throw new Error(`台帳の持ち主をたどる道が未定義です: ${ledger} -> ${current} (${scope.by})`);
    }
  }
  traceCache = links;
  return links;
}

/**
 * 消す行の条件に足す「台帳の持ち主をたどる行は残す」条件。先頭に ` AND ` が付く（無ければ空）。`?` は使わない。
 * 台帳が残っていなければ何も残さない（台帳が無くなった後の回で消える）。
 */
export function ownerTraceKeepCondition(table: string): string {
  const terms = ownerTraceLinks().get(table) ?? [];
  return terms.length ? ` AND ${allOf(terms.map((term) => `NOT ${term(table)}`))}` : '';
}

/** 同じ表の別の行が指していて、指す側から順に消す必要がある表か。 */
export function purgeTableReferencesItself(table: string): boolean {
  return keepingReferences(table).some((edge) => edge.child === table);
}

/**
 * 親の列が一意でなく、1行が複数の統括に属し得る表。回答フォームは、使う店の数だけ
 * form_accounts に並ぶので、別の統括の店にも紐づくことがある。
 * この表と、この表を親としてたどる子の表は、ほかの統括にも属する行を消さない（条件は buildCondition が足す）。
 * 移行の控えの表は、元の表の id が一意なので実際には重ならないが、形が同じなので同じ守りを掛ける。
 * 一覧は data-retention-tables.test.ts が bootstrap.sql の一意制約と突き合わせる。
 */
export const SHARED_PARENT_SCOPES: ReadonlySet<string> = new Set([
  'forms',
  '_617_backup_auto_replies',
  '_617_backup_automation_definitions',
  '_617_backup_broadcasts',
  '_617_backup_common_actions',
  '_617_backup_common_vars',
  '_617_backup_conversion_points',
  '_617_backup_folder_parents',
  '_617_backup_forms',
  '_617_backup_friend_fields',
  '_617_backup_incoming_webhooks',
  '_617_backup_media',
  '_617_backup_media_upload_sessions',
  '_617_backup_outgoing_webhooks',
  '_617_backup_reminders',
  '_617_backup_rich_menu_groups',
  '_617_backup_scenarios',
  '_617_backup_tags',
  '_617_backup_templates',
  '_617_backup_webinars',
  '_807_backup_folder_memberships',
]);

/**
 * 店の一覧（JSON 配列の列）を持ち、1行が複数の統括の店に属し得る表と、その列。
 * 一覧に、まだ消し終えていないほかの統括の店が1つでも入っている行は、どの統括の削除でも消さない
 * （主の店が消える統括の店でも残す）。子の表は親の条件をたどって同じ守りを受け継ぐ。
 * もう無い店・消し終えた統括の店は数えない（数えると、先に消し終えた統括の店のせいで行がいつまでも残る）。
 * 一覧は data-retention-tables.test.ts が bootstrap.sql の account_ids の列と突き合わせる。
 */
export const MULTI_ACCOUNT_SCOPES: Readonly<Record<string, string>> = {
  broadcasts: 'account_ids',
  events: 'account_ids',
};

/**
 * 消し終えた統括の一覧を、FROM に置く副問い合わせ（別名 alias、列は id）にする。
 * 条件を FROM の中に置くと、外側の式の深さ（D1 は100段まで）に数えられない。
 */
function finishedTenants(alias: string): string {
  return `(SELECT ${alias}_t.id FROM tenants ${alias}_t WHERE ${tenantPurgeFinishedCondition(`${alias}_t`)}) ${alias}`;
}

/** 行（別名 alias）の店の一覧に、target 以外のまだ消し終えていない統括の店が入っているか。消し終えたかは tenantPurgeFinishedCondition で決める。 */
function listsLiveOtherStore(alias: string, column: string, target: string): string {
  return `EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(${alias}.${column}) THEN ${alias}.${column} ELSE '[]' END) purge_listed
    JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
    WHERE purge_listed_store.tenant_id IS NOT ${target}
      AND NOT EXISTS (SELECT 1 FROM ${finishedTenants('purge_listed_owner')} WHERE purge_listed_owner.id = purge_listed_store.tenant_id))`;
}

/** 行（別名 alias）の店の一覧に、target の統括の店が入っているか。 */
function listsStoreOf(alias: string, column: string, target: string): string {
  return `EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(${alias}.${column}) THEN ${alias}.${column} ELSE '[]' END) purge_listed
      JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
      WHERE purge_listed_store.tenant_id = ${target})`;
}

/**
 * 行（別名 alias）の主の店が、target のでもまだ消し終えていない統括のでもなく、消し終えた統括の店か、もう無い店か。
 * 先に消し終えた統括は、一覧に残るほかの統括のために行を残して終わる。その行は、一覧に入っている最後の統括が拾って消す。
 */
function mainStoreGone(alias: string, column: string, target: string): string {
  return `(${alias}.${column} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM line_accounts purge_main
      WHERE purge_main.id = ${alias}.${column}
        AND (purge_main.tenant_id IS ${target} OR NOT EXISTS (SELECT 1 FROM ${finishedTenants('purge_main_owner')}
          WHERE purge_main_owner.id = purge_main.tenant_id))))`;
}

/** 行（別名 alias）の主の店か店の一覧に、target の統括の店が入っているか。 */
function listsTargetStore(alias: string, scopeColumn: string, column: string, target: string): string {
  return `(${alias}.${scopeColumn} IN (SELECT id FROM line_accounts WHERE tenant_id = ${target})
    OR ${listsStoreOf(alias, column, target)})`;
}

/** 表自身か、所属をたどる親のどれかが SHARED_PARENT_SCOPES に入っているか。 */
export function scopePassesSharedParent(table: string): boolean {
  const seen = new Set<string>();
  let current: string | undefined = table;
  while (current && !seen.has(current)) {
    if (SHARED_PARENT_SCOPES.has(current)) return true;
    seen.add(current);
    const scope: RetentionScope | undefined = RETENTION_TABLES[current]?.scope;
    current = scope?.by === 'parent' ? scope.parent : undefined;
  }
  return false;
}

/** 表自身か、所属をたどる親のどれかが、複数の統括にまたがって残り得る根（SHARED_PARENT_SCOPES・MULTI_ACCOUNT_SCOPES）か。 */
export function scopePassesSharingRoot(table: string): boolean {
  const seen = new Set<string>();
  let current: string | undefined = table;
  while (current && !seen.has(current)) {
    if (SHARED_PARENT_SCOPES.has(current) || MULTI_ACCOUNT_SCOPES[current]) return true;
    seen.add(current);
    const scope: RetentionScope | undefined = RETENTION_TABLES[current]?.scope;
    current = scope?.by === 'parent' ? scope.parent : undefined;
  }
  return false;
}

/**
 * 1つの表から、指定した統括の行だけを選ぶ WHERE 句を作る。
 * 値の埋め込みはせず、統括IDを入れる `?` を1つだけ返す。
 */
export function tenantScopeCondition(table: string): string {
  const entry = RETENTION_TABLES[table];
  if (!entry?.scope) throw new Error(`統括に紐づかない表です: ${table}`);
  return buildCondition(table, entry.scope, new Set([table]), '?');
}

/**
 * 1つの表から、指定した統括に紐づくのに、複数の統括にまたがるので削除の後も残る行を選ぶ WHERE 句を作る。
 * 共有の根（SHARED_PARENT_SCOPES・MULTI_ACCOUNT_SCOPES）とその子孫だけが持ち、ほかの表は null を返す。
 * target は統括IDを返す SQL の式（`?` ではなく、何度書いてもよい式を渡す）。行は表の名前で指す。
 */
export function sharedRowsKeptCondition(table: string, target: string): string | null {
  const scope = RETENTION_TABLES[table]?.scope;
  if (!scope) return null;
  const listColumn = MULTI_ACCOUNT_SCOPES[table];
  if (listColumn) {
    return `(${listsTargetStore(table, scope.column, listColumn, target)}
      AND NOT (${buildCondition(table, scope, new Set([table]), target)}))`;
  }
  if (scope.by !== 'parent') return null;
  if (SHARED_PARENT_SCOPES.has(table)) {
    const parent = RETENTION_TABLES[scope.parent]?.scope;
    if (!parent) return null;
    const linked = buildCondition(scope.parent, parent, new Set([table, scope.parent]), target);
    return `(${table}.${scope.column} IN (SELECT ${scope.parent}.${scope.parentColumn} FROM ${scope.parent} WHERE ${linked})
      AND NOT (${buildCondition(table, scope, new Set([table]), target)}))`;
  }
  const inner = sharedRowsKeptCondition(scope.parent, target);
  if (!inner) return null;
  return `${table}.${scope.column} IN (SELECT ${scope.parent}.${scope.parentColumn} FROM ${scope.parent} WHERE ${inner})`;
}

/** tenantScopeCondition と同じ行を選ぶ。target は統括IDを返す SQL の式（何度書いてもよい式を渡す）。 */
export function tenantScopeConditionFor(table: string, target: string): string {
  const entry = RETENTION_TABLES[table];
  if (!entry?.scope) throw new Error(`統括に紐づかない表です: ${table}`);
  return buildCondition(table, entry.scope, new Set([table]), target);
}

/** target は統括IDを入れる `?`、または統括IDを返す SQL の式。どちらでも、文の中に1度だけ書く。 */
function buildCondition(table: string, scope: RetentionScope, seen: Set<string>, target: string): string {
  if (scope.by === 'broadcast') {
    if (table !== 'broadcasts') throw new Error(`配信の削除条件は未定義です: ${table}`);
    const listColumn = MULTI_ACCOUNT_SCOPES[table];
    // 主の店が統括の店の行と、主の店が無く一覧の店が全て統括の店の行。どちらも、ほかの統括の店が一覧に入っていれば選ばない。
    return `${table}.id IN (
      WITH target(tenant_id) AS (SELECT ${target})
      SELECT b.id FROM broadcasts b WHERE b.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id=(SELECT tenant_id FROM target))
        AND NOT ${listsLiveOtherStore('b', listColumn, '(SELECT tenant_id FROM target)')}
      UNION ALL
      SELECT b.id FROM broadcasts b WHERE b.target_type='multi-account-dedup' AND b.line_account_id IS NULL
        AND json_type(b.account_ids)='array'
        AND EXISTS (SELECT 1 FROM json_each(b.account_ids) a JOIN line_accounts l ON l.id=a.value WHERE l.tenant_id=(SELECT tenant_id FROM target))
        AND NOT ${listsLiveOtherStore('b', listColumn, '(SELECT tenant_id FROM target)')}
      UNION ALL
      SELECT b.id FROM broadcasts b WHERE ${mainStoreGone('b', scope.column, '(SELECT tenant_id FROM target)')}
        AND ${listsStoreOf('b', listColumn, '(SELECT tenant_id FROM target)')}
        AND NOT ${listsLiveOtherStore('b', listColumn, '(SELECT tenant_id FROM target)')})`;
  }
  if (scope.by === 'publicIngress') return `(${table}.kind, ${table}.${scope.column}) IN (
    WITH target(tenant_id) AS (SELECT ${target})
    SELECT 'conversion_nonce', id FROM conversion_points WHERE tenant_id=(SELECT tenant_id FROM target)
    UNION ALL SELECT 'site_event', id FROM measurement_sites WHERE line_account_id IN
      (SELECT id FROM line_accounts WHERE tenant_id=(SELECT tenant_id FROM target)))`;
  if (scope.by === 'workflow' && table !== 'workflow_steps') throw new Error(`共有工程の削除条件は未定義です: ${table}`);
  if (scope.by === 'workflow') return `${table}.rowid IN (
    WITH target(id) AS (SELECT ${target})
    SELECT w.rowid FROM workflow_steps w WHERE w.scope_id IN (
      SELECT 'tenant:' || id FROM target UNION ALL SELECT 'line:' || id FROM line_accounts WHERE tenant_id=(SELECT id FROM target))
    UNION ALL
    SELECT w.rowid FROM workflow_steps w
    WHERE w.scope_id>='stripe-test:' AND w.scope_id<'stripe-test;' AND w.process_kind IN ('booking_stripe_webhook','booking_stripe_object')
      AND (COALESCE(json_extract(w.input_json,'$.retentionTenantId'),json_extract(w.input_json,'$.tenantId'))=(SELECT id FROM target)
       OR COALESCE(json_extract(w.input_json,'$.retentionAccountId'),json_extract(w.input_json,'$.accountId')) IN
         (SELECT id FROM line_accounts WHERE tenant_id=(SELECT id FROM target))))`;
  if (scope.by === 'hqMedia') return `${table}.rowid IN (
    WITH target(id) AS (SELECT ${target})
    SELECT m.rowid FROM media m WHERE m.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id=(SELECT id FROM target))
    UNION SELECT m.rowid FROM hq_media h CROSS JOIN media m ON m.id=h.media_id
      WHERE h.tenant_id=(SELECT id FROM target) AND m.line_account_id IS NULL)`;
  if (scope.by === 'tenant') return `${table}.${scope.column} = ${target}`;
  if (scope.by === 'lineAccount') {
    const listColumn = MULTI_ACCOUNT_SCOPES[table];
    if (!listColumn) return `${table}.${scope.column} IN (SELECT id FROM line_accounts WHERE tenant_id = ${target})`;
    const own = `purge_own_${table}`;
    return `${table}.rowid IN (
      WITH target(id) AS (SELECT ${target})
      SELECT ${own}.rowid FROM ${table} ${own}
      WHERE (${own}.${scope.column} IN (SELECT id FROM line_accounts WHERE tenant_id = (SELECT id FROM target))
          OR (${mainStoreGone(own, scope.column, '(SELECT id FROM target)')} AND ${listsStoreOf(own, listColumn, '(SELECT id FROM target)')}))
        AND NOT ${listsLiveOtherStore(own, listColumn, '(SELECT id FROM target)')})`;
  }
  const parent = RETENTION_TABLES[scope.parent];
  if (!parent?.scope) throw new Error(`親が統括に紐づきません: ${table} -> ${scope.parent}`);
  if (seen.has(scope.parent)) throw new Error(`親子の輪があります: ${table} -> ${scope.parent}`);
  seen.add(scope.parent);
  const inner = buildCondition(scope.parent, parent.scope, seen, target);
  if (!SHARED_PARENT_SCOPES.has(table)) {
    return `${table}.${scope.column} IN (SELECT ${scope.parent}.${scope.parentColumn} FROM ${scope.parent} WHERE ${inner})`;
  }
  // 同じ値の親の行が1つでも別の統括の物（この統括の行の外）なら、その値は選ばない。
  // 親の行の集まりは1度だけ作るので、`?` は増えない。子の表はこの条件をたどって同じ守りを受け継ぐ。
  const mine = `purge_mine_${table}`;
  const parentTable = scope.parent;
  const parentColumn = scope.parentColumn;
  return `${table}.${scope.column} IN (
    WITH ${mine}(r) AS (SELECT ${parentTable}.rowid FROM ${parentTable} WHERE ${inner})
    SELECT ${parentTable}.${parentColumn} FROM ${parentTable} WHERE ${parentTable}.rowid IN (SELECT r FROM ${mine})
      AND NOT EXISTS (SELECT 1 FROM ${parentTable} purge_share
        WHERE purge_share.${parentColumn} = ${parentTable}.${parentColumn}
          AND purge_share.rowid NOT IN (SELECT r FROM ${mine})))`;
}

/**
 * 画像の実体（R2）の鍵を持つ列。行を消す前にここを読んで R2 側も消す。
 * 列を増やしたときは data-retention-tables.test.ts が bootstrap.sql と突き合わせる。
 */
export const RETENTION_R2_KEY_COLUMNS: ReadonlyArray<{ table: string; column: string }> = [
  { table: 'affiliate_payout_batches', column: 'export_object_key' },
  { table: 'affiliate_statements', column: 'pdf_object_key' },
  { table: 'visit_stamp_paper_photos', column: 'object_key' },
  { table: 'hq_template_owned_r2_keys', column: 'object_key' },
  { table: 'media', column: 'r2_key' },
  { table: 'hq_media_storage_reservations', column: 'r2_key' },
  { table: 'hq_media_publications', column: 'r2_key' },
  { table: 'form_submission_files', column: 'r2_key' },
  { table: 'salon_visit_chart_photos', column: 'r2_key' },
  { table: 'imagemap_images', column: 'r2_key' },
  { table: 'broadcast_media_upload_sessions', column: 'r2_key' },
  { table: 'broadcast_media_upload_sessions', column: 'public_key' },
  { table: 'media_upload_sessions', column: 'r2_key' },
  { table: 'media_versions', column: 'r2_key' },
  { table: 'nen_pet_profiles', column: 'image_r2_key' },
  { table: 'nen_photo_derivatives', column: 'r2_key' },
  { table: 'nen_photo_submissions', column: 'r2_key' },
  { table: 'nen_photo_submissions', column: 'review_r2_key' },
  { table: 'nen_photo_submissions', column: 'public_r2_key' },
  { table: 'rich_menu_pages', column: 'image_r2_key' },
  { table: 'rt_inbound_emails', column: 'r2_key' },
];

/** 画像の実体（R2）の鍵が入る列。 */
export interface R2KeyColumn {
  table: string;
  column: string;
  /** 列が鍵の JSON 配列（`["support/a.png"]`）を持つ。 */
  json?: true;
  /** 列が鍵を持つ行だけを選ぶ条件。引数は行の別名。無ければ全ての行が鍵を持つ。 */
  when?: (alias: string) => string;
}

/**
 * 画像の実体（R2）の鍵が入る列の全部。退会後の削除は、行を消す前にこの列を読み、
 * 消す行のほかに同じ鍵を使う行が残っていない鍵だけを R2 から消す。
 * RETENTION_R2_KEY_COLUMNS に加えて、鍵を写して持つ列（写真の確認の控え・公開の元）、
 * 鍵の JSON 配列を持つ列（問い合わせの添付・画像の片付け待ち）、
 * 種類によって鍵を持つ列（ファイルの検査記録）も入れる。
 * 写した側の行が最後の使い手になった時も、その行を消す時に画像を消すため。
 * bootstrap.sql の列と、R2 へ保存するコードの行き先は data-retention-tables.test.ts と
 * tenant-data-purge の試験が突き合わせる。
 */
export const R2_KEY_REFERENCE_COLUMNS: ReadonlyArray<R2KeyColumn> = [
  ...RETENTION_R2_KEY_COLUMNS,
  { table: 'photo_safety_rechecks', column: 'original_key' },
  { table: 'photo_safety_rechecks', column: 'review_key' },
  { table: 'photo_safety_rechecks', column: 'public_key' },
  { table: 'hq_media_publications', column: 'source_key' },
  { table: 'hq_support_requests', column: 'attachment_keys', json: true },
  { table: 'hq_support_messages', column: 'attachment_keys', json: true },
  { table: 'hq_media_cleanup_jobs', column: 'keys_json', json: true },
  {
    table: 'media_file_scans',
    column: 'subject_id',
    when: (alias) => `${alias}.subject_kind IN ('form_file', 'broadcast_asset', 'generic_image')`,
  },
];

/**
 * 列の名が鍵らしくても、R2 の鍵ではない列（重複を防ぐ印・外部の番号・公開鍵）。
 * data-retention-tables.test.ts が、鍵らしい名前の列を R2_KEY_REFERENCE_COLUMNS かここのどちらかに入れさせる。
 */
export const NOT_R2_KEY_COLUMNS: Readonly<Record<string, string>> = {
  'ec_identity_links.source_key': '外部の店の顧客を表す番号',
  'ec_orders.source_key': '外部の店の注文を表す番号',
  'event_waitlist_promotion_jobs.source_key': '繰り上げの元を表す重複防止の印',
  'identity_candidates.source_key': '名寄せの候補の元を表す番号',
  'nen_delivery_jobs.source_key': '配信の元を表す重複防止の印',
  'staff_passkeys.public_key': 'パスキーの公開鍵',
};
