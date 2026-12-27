import type { MediaDeleteImpactReferenceKind } from '@line-crm/shared';

/**
 * 画像の住所・メディアIDを持つ列の一覧。
 *
 * 登録メディア（`DELETE /api/media/:id`）と汎用の画像（`DELETE /api/images/:key`）を
 * 消す前に、ここに並べた列を全部見て、使っていれば消さない。
 * 列を足したら、ここか `media-reference-ledger.json` の「対象外（理由つき）」の
 * どちらかに入れる。どちらにも無いと `media-reference-ledger.test.ts` が赤くなる。
 *
 * - `text`：本文・URL・JSON の文字列。書き方の違い（`\/`・`%2F`・`%2f`）を
 *   直してから部分一致で探す。
 * - `ids`：メディアIDをそのまま持つ列（完全一致）。
 * - `coveredText` / `coveredIds`：登録メディアの削除では、使用台帳の補修走査
 *   （`media-usage-scan.ts`）や直接の確認（`direct-media-usages.ts`）が既に
 *   見ている列。汎用の画像の削除では台帳が無いので、ここでも見る。
 * - `idInText`：JSON の中にメディアIDを値として書く列（Google の投稿など）。
 */
export type MediaReferenceSource = {
  kind: MediaDeleteImpactReferenceKind;
  table: string;
  /** 行の元。表には別名 `t` を付ける。 */
  from?: string;
  /** 使用中に数える行だけに絞る条件（送り終わった履歴などを外す）。 */
  where?: string;
  id?: string;
  /** 1件ごとではなくまとめて返す時の束ね方（例：同じクーポンの控え）。 */
  groupBy?: string;
  name: string;
  /** 行のLINEアカウント。`@tenant:<id>` は会社全体の設定。 */
  account?: string;
  /** 複数のアカウントで共有する時の JSON 配列。 */
  accountIds?: string;
  /** アカウントを持たない全体の設定。名前を見せてよい。 */
  global?: boolean;
  href?: (row: { refId: string; accountId: string | null }) => string | null;
  text?: string[];
  ids?: string[];
  coveredText?: string[];
  coveredIds?: string[];
  idInText?: boolean;
  /** 列の名前だけ。`from` の中で別名を付けた列の出どころ（監視の試験が読む）。 */
  columnTables?: Record<string, string>;
};

const enc = encodeURIComponent;

export const MEDIA_REFERENCE_SOURCES: MediaReferenceSource[] = [
  {
    kind: 'template', table: 'templates', name: 't.name', account: 't.line_account_id',
    // 吹き出しは台帳にも記録するが、台帳の整理に左右されないよう削除の時も直接見る。
    text: ['message_bubbles_json', 'draft_message_bubbles_json', 'sender_snapshot_json', 'draft_sender_snapshot_json',
      'carousel_actions_json', 'draft_carousel_actions_json', 'question_json', 'draft_question_json'],
    coveredText: ['message_content', 'draft_message_content'],
    href: ({ refId }) => `/templates/edit?id=${enc(refId)}`,
  },
  {
    // 版の4つ（今・固定・予約・送信待ち）は media-reference-ledger.json の versions を参照。
    kind: 'template', table: 'template_versions',
    from: 'template_versions t JOIN templates tp ON tp.id = t.template_id',
    where: `t.version_number = tp.published_version
      OR t.hq_template_version_id IS NOT NULL
      OR EXISTS (SELECT 1 FROM template_references tr WHERE tr.template_id = t.template_id
        AND tr.reference_mode = 'fixed' AND tr.template_version_number = t.version_number)
      OR t.effective_from > strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours')`, id: 't.template_id', name: 'tp.name', account: 'tp.line_account_id',
    text: ['message_content', 'message_bubbles_json', 'sender_snapshot_json', 'carousel_actions_json', 'question_json'],
    href: ({ refId }) => `/templates/edit?id=${enc(refId)}`,
  },
  {
    kind: 'template', table: 'broadcast_message_assets', name: 't.name', account: 't.line_account_id',
    coveredText: ['payload_json', 'draft_payload_json'],
  },
  {
    kind: 'broadcast', table: 'broadcasts', name: 't.title', account: 't.line_account_id', accountIds: 't.account_ids',
    text: ['draft_payload_json', 'sender_snapshot_json', 'message_options_json'],
    coveredText: ['message_content', 'message_bubbles_json', 'common_var_snapshot'],
    href: ({ refId }) => `/broadcasts/detail?id=${enc(refId)}`,
  },
  {
    kind: 'line_sender', table: 'line_senders', name: 't.name', account: 't.account_id',
    ids: ['icon_media_id'], text: ['icon_url'],
    href: ({ accountId }) => accountId ? `/accounts/detail?id=${enc(accountId)}` : null,
  },
  {
    kind: 'company_logo', table: 'tenants', name: "'会社のロゴ'", account: "'@tenant:' || t.id",
    ids: ['logo_media_id'],
  },
  {
    kind: 'google_post', table: 'rt_google_posts',
    from: 'rt_google_posts t LEFT JOIN rt_stores s ON s.id = t.store_id',
    // 絞り: 削除済みの投稿は戻す口が無い。
    where: 't.deleted_at IS NULL', name: "COALESCE(NULLIF(t.title, ''), substr(t.summary, 1, 30))", account: 's.line_account_id',
    text: ['media_json'], ids: ['instagram_media_id'], idInText: true,
    href: () => '/restaurant-test/google',
  },
  {
    // 絞り: 削除済みのスタッフは戻す口が無い。
    kind: 'booking_staff', table: 'staff', where: 't.deleted_at IS NULL', name: 't.display_name', account: 't.line_account_id',
    text: ['profile_image_url'], coveredIds: ['photo_media_id'],
    href: () => '/booking/staff',
  },
  {
    // 絞り: 削除済みのメニューは戻す口が無い。
    kind: 'booking_menu', table: 'menus', where: 't.deleted_at IS NULL', name: 't.name', account: 't.line_account_id',
    text: ['image_url'], coveredIds: ['photo_media_id'],
    href: () => '/booking/menus?tab=photos',
  },
  {
    kind: 'booking_settings', table: 'booking_settings', name: "'お店の写真'", account: 't.line_account_id',
    coveredIds: ['store_photo_media_id', 'store_photo_interior_media_id', 'store_photo_waiting_media_id'],
    href: () => '/booking/menus?tab=photos',
  },
  {
    kind: 'form', table: 'forms', name: 't.name',
    accountIds: '(SELECT json_group_array(fa.line_account_id) FROM form_accounts fa WHERE fa.form_id = t.id)',
    text: ['og_image_url', 'on_submit_message_content', 'on_submit_webhook_fail_message', 'fields'], coveredText: ['layout'], idInText: true,
    href: ({ refId }) => `/form-submissions/edit?id=${enc(refId)}`,
  },
  {
    // 公開中の版。お客さまが開くフォームと送信後の文はこちらを使う。
    kind: 'form', table: 'form_versions',
    // 絞り: 答える画面に出るのは公開中の版だけ。古い版は受け付けた回答の控え。
    from: 'form_versions t JOIN forms f ON f.id = t.form_id AND f.current_published_version_id = t.id',
    id: 't.form_id', name: 'f.name',
    accountIds: '(SELECT json_group_array(fa.line_account_id) FROM form_accounts fa WHERE fa.form_id = t.form_id)',
    text: ['og_image_url', 'on_submit_message_content', 'on_submit_webhook_fail_message', 'fields'], coveredText: ['layout'], idInText: true,
    href: ({ refId }) => `/form-submissions/edit?id=${enc(refId)}`,
  },
  {
    // 絞り: 送信済み・取消済み・失敗の予約は打ち切りで、もう一度送らない。
    kind: 'scheduled_chat_send', table: 'scheduled_chat_sends', where: "t.status IN ('scheduled', 'sending')",
    name: "'予約した送信（' || t.scheduled_at || '）'", account: 't.line_account_id',
    text: ['content', 'sender_snapshot_json'],
    href: () => null,
  },
  {
    kind: 'coupon_receipt', table: 'coupon_receipts', id: 't.asset_id', groupBy: 't.asset_id, t.line_account_id',
    name: 'MAX(t.asset_name)', account: 't.line_account_id', text: ['payload_snapshot'],
  },
  {
    kind: 'coupon_receipt', table: 'entry_route_coupon_receipts', id: 't.asset_id', groupBy: 't.asset_id, t.line_account_id',
    name: 'MAX(t.asset_name)', account: 't.line_account_id', text: ['payload_snapshot'],
  },
  {
    // 絞り: 取消済みの利用は戻さない。
    kind: 'coupon_receipt', table: 'coupon_redemptions', where: 't.revoked_at IS NULL', id: 't.asset_id', groupBy: 't.asset_id, t.line_account_id',
    name: 'NULL', account: 't.line_account_id', text: ['payload_snapshot'],
  },
  {
    kind: 'mileage_reward', table: 'mileage_rewards', name: 't.name', account: 't.line_account_id',
    text: ['image_url', 'description'], href: () => '/mileage',
  },
  {
    kind: 'mileage_reward', table: 'mileage_reward_versions',
    from: 'mileage_reward_versions t JOIN mileage_rewards r ON r.id = t.reward_id',
    // 絞り: 今の下書き・公開の版と、まだ届け終えていない交換が指す版だけ。届け終えた版は履歴。
    where: `t.id IN (r.current_draft_version_id, r.current_published_version_id)
      OR EXISTS (SELECT 1 FROM mileage_redemptions mrd WHERE mrd.reward_version_id = t.id
        AND mrd.status IN ('reserved', 'delivering', 'delivery_failed'))`, id: 't.reward_id', name: 'r.name', account: 'r.line_account_id',
    text: ['customer_message'], href: () => '/mileage',
  },
  {
    kind: 'nen_campaign', table: 'nen_campaign_settings', id: 't.campaign_key', name: 't.label', global: true,
    text: ['image_url', 'body_text'], href: () => '/nen-campaigns',
  },
  {
    kind: 'tracked_link', table: 'tracked_links', name: 't.name', account: 't.line_account_id',
    text: ['og_image_url'],
  },
  {
    kind: 'line_account', table: 'line_accounts', name: 't.name', account: 't.id',
    text: ['icon_url', 'og_default_image_url'],
    href: ({ refId }) => `/accounts/detail?id=${enc(refId)}`,
  },
  {
    kind: 'ec_notification', table: 'ec_notification_settings', id: 't.event_type', name: 't.event_type', global: true,
    text: ['image_url', 'intro_text', 'outro_text'], href: () => '/line-notifications',
  },
  {
    kind: 'ec_notification', table: 'ec_notification_account_settings',
    id: "t.line_account_id || ':' || t.event_type", name: 't.event_type', account: 't.line_account_id',
    text: ['image_url', 'intro_text', 'outro_text'], href: () => '/line-notifications',
  },
  {
    kind: 'ec_auto_line_rule', table: 'ec_auto_line_rules', id: "t.account_id || ':' || t.kind", name: 't.kind',
    account: 't.account_id', text: ['messages_json'],
  },
  {
    kind: 'member_rank', table: 'member_rank_tiers', name: 't.name', account: 't.account_id',
    text: ['upgrade_message_json', 'downgrade_message_json', 'benefit_descriptions_json'],
  },
  {
    kind: 'reminder', table: 'reminder_steps',
    from: 'reminder_steps t JOIN reminders r ON r.id = t.reminder_id',
    id: 't.reminder_id', name: 'r.name', account: 'r.line_account_id',
    text: ['message_content'],
  },
  {
    // 登録済みの人は、登録した時の版のステップで届く。
    kind: 'reminder', table: 'reminder_version_steps',
    from: 'reminder_version_steps t JOIN reminder_versions v ON v.id = t.reminder_version_id JOIN reminders r ON r.id = v.reminder_id',
    id: 'v.reminder_id', name: 'r.name', account: 'r.line_account_id',
    text: ['message_content', 'action_json'],
  },
  {
    kind: 'scenario_step', table: 'scenario_steps',
    from: 'scenario_steps t JOIN scenarios sc ON sc.id = t.scenario_id', name: 'sc.name', account: 'sc.line_account_id',
    text: ['question_json'], coveredText: ['message_content', 'message_bubbles_json'],
  },
  {
    kind: 'scenario_step', table: 'scenario_edit_drafts', id: 't.draft_key', name: "'シナリオの編集中の下書き'",
    account: 't.line_account_id', text: ['content_json'],
  },
  {
    kind: 'rich_menu', table: 'rich_menu_pages',
    from: 'rich_menu_pages t JOIN rich_menu_groups g ON g.id = t.group_id', name: "g.name || '・' || t.name",
    account: 'g.account_id', coveredText: ['image_r2_key'],
  },
  {
    // 絞り: 完了・取消済みの予定と、再試行し尽くした失敗はもう切り替えない。
    kind: 'rich_menu', table: 'rich_menu_schedules', where: "t.status NOT IN ('completed', 'cancelled', 'failed')",
    name: "'リッチメニューの切り替え予定'", account: 't.account_id', text: ['definition_snapshot'],
  },
  {
    // 絞り: しまったひな形は戻す口が無い。
    kind: 'style_starter_set', table: 'style_starter_sets', where: 't.archived_at IS NULL', name: 't.name',
    account: "'@tenant:' || t.tenant_id", text: ['definition_json'],
  },
  {
    kind: 'nen_column', table: 'nen_columns', name: 't.title', account: 't.line_account_id',
    coveredText: ['image_url'], href: () => '/nen-campaigns?tab=columns',
  },
  {
    kind: 'event', table: 'events', name: 't.name', account: 't.line_account_id', accountIds: 't.account_ids',
    text: ['confirmation_message_extra', 'reminder_message_extra', 'questions_json'], coveredText: ['image_url', 'og_image_url'], href: ({ refId }) => `/events/edit?id=${enc(refId)}`,
  },
  {
    kind: 'webinar', table: 'webinars', name: 't.title', account: 't.account_id', text: ['cta_json'], coveredText: ['video_prefix'],
  },
  {
    kind: 'auto_reply', table: 'auto_replies',
    name: "COALESCE(NULLIF(t.name, ''), t.keyword)", account: 't.line_account_id', global: true,
    text: ['response_content', 'actions_json'], href: ({ refId }) => `/auto-replies/edit?id=${enc(refId)}`,
  },
  {
    kind: 'auto_reply', table: 'auto_reply_versions',
    from: 'auto_reply_versions t JOIN auto_replies ar ON ar.id = t.auto_reply_id',
    id: 't.auto_reply_id', name: "COALESCE(NULLIF(ar.name, ''), ar.keyword)",
    account: 'ar.line_account_id', global: true, text: ['definition_snapshot'],
    href: ({ refId }) => `/auto-replies/edit?id=${enc(refId)}`,
  },
  {
    // 絞り: 背景などの設定画像は現行の版だけから表示される。
    kind: 'visit_stamp_card', table: 'visit_stamp_cards', where: 't.is_current = 1', id: 'COALESCE(t.series_id, t.id)', name: 't.name',
    accountIds: '(SELECT json_group_array(ca.line_account_id) FROM visit_stamp_card_accounts ca WHERE ca.card_id = t.id)',
    text: ['settings_json'], href: () => '/visit-stamps',
  },
  {
    // 絞り: しまった共通情報は戻す口が無い。
    kind: 'common_var', table: 'common_vars', where: 't.archived_at IS NULL', name: 't.name',
    account: 't.line_account_id', text: ['value', 'fallback_value'],
    href: ({ refId }) => `/contents/vars/edit?id=${enc(refId)}`,
  },
  {
    kind: 'common_var', table: 'common_var_schedules',
    from: 'common_var_schedules t JOIN common_vars cv ON cv.id = t.var_id',
    // 絞り: 当て終えた予定の値は本体へ移っている。しまった共通情報は戻す口が無い。
    where: 't.applied_at IS NULL AND cv.archived_at IS NULL', id: 't.var_id', name: 'cv.name',
    account: 'cv.line_account_id', text: ['value'],
    href: ({ refId }) => `/contents/vars/edit?id=${enc(refId)}`,
  },
  {
    kind: 'restaurant_menu', table: 'rt_menu_items',
    from: 'rt_menu_items t LEFT JOIN rt_stores s ON s.id = t.store_id', name: 't.name', account: 's.line_account_id',
    coveredIds: ['image_media_id'], coveredText: ['photo_gallery_json'],
    href: ({ refId }) => `/restaurant-test/menu/edit?id=${enc(refId)}`,
  },
  {
    kind: 'broadcast', table: 'broadcast_variants', from: 'broadcast_variants t JOIN broadcasts b ON b.id = t.broadcast_id',
    id: 't.broadcast_id', name: 'b.title', account: 'b.line_account_id', accountIds: 'b.account_ids', text: ['messages_json'],
    href: ({ refId }) => `/broadcasts/detail?id=${enc(refId)}`,
  },
  {
    // 公開中の版の素材。一斉配信は公開版の中身を送る。
    kind: 'template', table: 'broadcast_asset_versions',
    // 絞り: 配信が読むのは公開中の版だけ（版を固定して指す表が無い）。
    from: 'broadcast_asset_versions t JOIN broadcast_message_assets a ON a.id = t.asset_id AND a.published_version = t.version_number',
    id: 't.asset_id', name: 'a.name', account: 'a.line_account_id', text: ['payload_json'],
  },
  {
    // 表にアカウントの列が無い。使っている流入経路・計測リンクのアカウントで見せ、どこにも無ければ伏せる。
    kind: 'template', table: 'message_templates', name: 't.name', text: ['message_content'],
    accountIds: `(SELECT json_group_array(a.line_account_id) FROM (
      SELECT er.line_account_id FROM entry_routes er WHERE er.intro_template_id = t.id AND er.line_account_id IS NOT NULL
      UNION SELECT tl.line_account_id FROM tracked_links tl WHERE t.id IN (tl.intro_template_id, tl.reward_template_id) AND tl.line_account_id IS NOT NULL) a)`,
  },
  {
    kind: 'scenario_step', table: 'scenario_versions', from: 'scenario_versions t JOIN scenarios sc ON sc.id = t.scenario_id',
    // 絞り: 公開中の版と、途中の友だち・送る前の仕事・飲食店の来店フォローが固定して使う版だけ。
    where: `t.status = 'published'
      OR EXISTS (SELECT 1 FROM friend_scenarios fs WHERE fs.published_version_id = t.id AND fs.status IN ('active', 'paused', 'delivering'))
      OR EXISTS (SELECT 1 FROM scenario_source_jobs j WHERE j.scenario_version_id = t.id AND j.status IN ('pending', 'running', 'failed'))
      OR EXISTS (SELECT 1 FROM rt_store_followup_templates ft WHERE ft.approved_version_id = t.id)`,
    id: 't.scenario_id', name: 'sc.name', account: 'sc.line_account_id',
    text: ['steps_snapshot', 'actions_snapshot'],
  },
  {
    kind: 'scenario_step', table: 'scenario_actions', from: 'scenario_actions t JOIN scenarios sc ON sc.id = t.scenario_id',
    id: 't.scenario_id', name: 'sc.name', account: 'sc.line_account_id', text: ['config_json'],
  },
  {
    kind: 'scenario_step', table: 'scenario_drafts', id: 't.scenario_id', name: "'シナリオの編集中の下書き'",
    account: 't.line_account_id', text: ['after_actions_json'],
  },
  {
    kind: 'rich_menu', table: 'rich_menu_versions', from: 'rich_menu_versions t JOIN rich_menu_groups g ON g.id = t.group_id',
    // 版の4つは media-reference-ledger.json の versions を参照。
    where: `t.status IN ('draft', 'published')
      OR EXISTS (SELECT 1 FROM rich_menu_assignments ra WHERE ra.version_id = t.id)
      OR EXISTS (SELECT 1 FROM rich_menu_publish_runs pr WHERE pr.version_id = t.id AND pr.status = 'running')`, id: 't.group_id', name: 'g.name', account: 'g.account_id', text: ['definition_snapshot'],
  },
  {
    kind: 'reminder', table: 'friend_reminders', from: 'friend_reminders t JOIN reminders r ON r.id = t.reminder_id',
    // 絞り: 完了・取消済みの登録はもう届かない。
    where: "t.status = 'active'", id: 't.reminder_id', groupBy: 't.reminder_id', name: 'MAX(r.name)', account: 'MAX(r.line_account_id)',
    text: ['template_version_snapshot'],
  },
  {
    kind: 'mileage_reward', table: 'mileage_earning_rule_published_versions',
    from: 'mileage_earning_rule_published_versions t JOIN mileage_rules mr ON mr.id = t.rule_id',
    // 絞り: 退いた版は履歴で、条件の判定に使わない。
    where: "t.status = 'published'", id: 't.rule_id', name: "'マイルのたまる条件'", account: 'mr.line_account_id', text: ['content_json'], href: () => '/mileage',
  },
  {
    kind: 'mileage_reward', table: 'mileage_earning_rule_drafts', id: 't.rule_id', name: "'マイルのたまる条件（下書き）'",
    account: 't.line_account_id', text: ['draft_json'], href: () => '/mileage',
  },
  {
    kind: 'ai_answer', table: 'qa_entries', name: "'AI応答の答え'", account: 't.account_id',
    text: ['answer_messages_json'],
  },
  {
    kind: 'ai_answer', table: 'ai_settings', id: 't.account_id', name: "'人へ引き継ぐ時の文'", account: 't.account_id',
    text: ['handoff_message'],
  },
  {
    kind: 'auto_reply', table: 'auto_reply_unmatched_settings', id: 't.line_account_id', name: "'当てはまらない時の応答'",
    account: 't.line_account_id', text: ['message'],
  },
  {
    kind: 'customer_notification', table: 'customer_notification_definitions', name: 't.name', account: 't.line_account_id',
    text: ['draft_config_json'],
  },
  {
    kind: 'customer_notification', table: 'customer_notification_versions',
    // 版の4つは media-reference-ledger.json の versions を参照。
    from: 'customer_notification_versions t JOIN customer_notification_definitions d ON d.id = t.definition_id',
    where: `d.current_version_id = t.id
      OR EXISTS (SELECT 1 FROM notification_instances ni JOIN notification_deliveries nd ON nd.instance_id = ni.id
        WHERE ni.definition_version_id = t.id
          AND (nd.status IN ('pending', 'retry_wait') OR (nd.status = 'failed' AND nd.retryable = 1)))`,
    id: 't.definition_id', name: 'd.name', account: 'd.line_account_id', text: ['config_json', 'line_template_json'],
  },
  {
    kind: 'webinar', table: 'webinar_editor_settings', from: 'webinar_editor_settings t JOIN webinars w ON w.id = t.webinar_id',
    id: 't.webinar_id', name: 'w.title', account: 'w.account_id', text: ['notification_messages_json', 'action_template_body', 'public_description'],
  },
  {
    kind: 'webinar', table: 'webinar_ctas', from: 'webinar_ctas t JOIN webinars w ON w.id = t.webinar_id',
    id: 't.webinar_id', name: 'w.title', account: 'w.account_id', text: ['body', 'url'],
  },
  {
    kind: 'google_post', table: 'rt_gbp_posts', from: 'rt_gbp_posts t LEFT JOIN rt_stores s ON s.id = t.store_id',
    name: 't.title', account: 's.line_account_id', text: ['body', 'media_url'], href: () => '/restaurant-test/google',
  },
  {
    kind: 'line_flow', table: 'rt_line_flows', from: 'rt_line_flows t LEFT JOIN rt_stores s ON s.id = t.store_id',
    name: 't.title', account: 's.line_account_id', text: ['body'],
  },
  {
    kind: 'line_flow', table: 'rt_opening_hours_settings', from: 'rt_opening_hours_settings t LEFT JOIN rt_stores s ON s.id = t.store_id',
    id: 't.store_id', name: "'遅れて来る人への案内'", account: 's.line_account_id', text: ['late_arrival_message'],
  },
  {
    kind: 'style_starter_set', table: 'style_starter_items', id: "t.line_account_id || ':' || t.item_key", name: 't.item_key',
    account: 't.line_account_id', text: ['source_snapshot'],
  },
  {
    kind: 'style_starter_set', table: 'style_starter_catalog_resources', id: "t.resource_kind || ':' || t.target_id",
    name: 't.resource_kind', account: "COALESCE(t.line_account_id, '@tenant:' || t.tenant_id)", text: ['source_snapshot'],
  },
  {
    // 送る前のお知らせ。送り終わった物は履歴なので数えない。
    // 絞り: 失敗は再送するので数える。送った・恒久の失敗・取り消しはもう送らない。
    kind: 'scheduled_notice', table: 'booking_reminders', where: "t.status IN ('pending', 'failed')", name: "'予約のリマインド'",
    account: '(SELECT b.line_account_id FROM bookings b WHERE b.id = t.booking_id)', text: ['messages_json'],
  },
  {
    // 絞り: 予定以外（試し・見送り）は送らない。
    kind: 'scheduled_notice', table: 'booking_entitlement_notices', where: "t.status = 'scheduled'", name: "'回数券・会員のお知らせ'",
    account: 't.line_account_id', text: ['messages_json'],
  },
  {
    // 絞り: 予定以外（試し・取り消し・見送り）は送らない。
    kind: 'scheduled_notice', table: 'member_rank_notices', where: "t.status = 'scheduled'", name: "'会員ランクのお知らせ'",
    account: 't.account_id', text: ['messages_json', 'base_messages_json'],
  },
  {
    // 絞り: 失敗は再送するので数える。送った・見送り・取り消しはもう送らない。
    kind: 'scheduled_notice', table: 'nen_delivery_jobs', where: "t.status IN ('pending', 'processing', 'failed')", name: "'NENキャンペーンの配信'",
    account: 't.line_account_id', text: ['payload', 'campaign_snapshot'],
  },
  {
    kind: 'scheduled_notice', table: 'rt_customer_notice_outbox', from: 'rt_customer_notice_outbox t LEFT JOIN rt_stores s ON s.id = t.store_id',
    // 絞り: 送り終えたお知らせは履歴。
    where: 't.sent_at IS NULL', name: "'飲食店のお客さまへのお知らせ'", account: 's.line_account_id', text: ['message'],
  },
  {
    // 絞り: 送った物と、期限切れで失敗にした物はもう送らない。
    kind: 'ec_auto_line_rule', table: 'ec_auto_line_live_intents', where: "t.state IN ('scheduled', 'sending', 'unknown')",
    id: "t.account_id || ':' || t.kind", groupBy: "t.account_id, t.kind", name: 'MAX(t.kind)', account: 'MAX(t.account_id)',
    text: ['payload_json'],
  },
  {
    kind: 'friend_add_rule', table: 'friend_add_rule_versions', from: 'friend_add_rule_versions t JOIN friend_add_rules r ON r.id = t.rule_id',
    // 絞り: 退いた版は履歴で、振り分けに使わない。
    where: "t.status <> 'retired'", id: 't.rule_id', name: 'r.name', account: 'r.line_account_id', text: ['definition_snapshot'],
  },
  {
    // 絞り: 退いた版は履歴で、振り分けに使わない。
    kind: 'friend_add_rule', table: 'friend_add_routing_versions', where: "t.status <> 'retired'", id: 't.line_account_id',
    name: "'友だち追加の振り分け'", account: 't.line_account_id', text: ['definition_snapshot'],
  },
  {
    // 型の内訳は、使うとテンプレート・自動応答・友だち追加へ本文ごと写される。
    kind: 'recipe', table: 'recipes', name: 't.name', account: 't.line_account_id', global: true,
    text: ['items_json'], href: () => '/recipes',
  },
  {
    kind: 'line_account', table: 'account_settings', name: "'アカウントの設定'", account: 't.line_account_id', text: ['value'],
  },
];
