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
    // 統括の一斉配信は、店へ写した版の吹き出しを送る。
    kind: 'template', table: 'template_versions',
    from: 'template_versions t JOIN templates tp ON tp.id = t.template_id',
    where: 't.hq_template_version_id IS NOT NULL', id: 't.template_id', name: 'tp.name', account: 'tp.line_account_id',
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
    kind: 'line_sender', table: 'line_senders', where: "t.status = 'active'", name: 't.name', account: 't.account_id',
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
    where: 't.deleted_at IS NULL', name: "COALESCE(NULLIF(t.title, ''), substr(t.summary, 1, 30))", account: 's.line_account_id',
    text: ['media_json'], ids: ['instagram_media_id'], idInText: true,
    href: () => '/restaurant-test/google',
  },
  {
    kind: 'booking_staff', table: 'staff', where: 't.deleted_at IS NULL', name: 't.display_name', account: 't.line_account_id',
    text: ['profile_image_url'], coveredIds: ['photo_media_id'],
    href: () => '/booking/staff',
  },
  {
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
    text: ['og_image_url', 'on_submit_message_content', 'fields'], coveredText: ['layout'], idInText: true,
    href: ({ refId }) => `/form-submissions/edit?id=${enc(refId)}`,
  },
  {
    // 公開中の版。お客さまが開くフォームと送信後の文はこちらを使う。
    kind: 'form', table: 'form_versions',
    from: 'form_versions t JOIN forms f ON f.id = t.form_id AND f.current_published_version_id = t.id',
    id: 't.form_id', name: 'f.name',
    accountIds: '(SELECT json_group_array(fa.line_account_id) FROM form_accounts fa WHERE fa.form_id = t.form_id)',
    text: ['og_image_url', 'on_submit_message_content', 'fields'], coveredText: ['layout'], idInText: true,
    href: ({ refId }) => `/form-submissions/edit?id=${enc(refId)}`,
  },
  {
    kind: 'scheduled_chat_send', table: 'scheduled_chat_sends', where: "t.status IN ('scheduled', 'sending')",
    name: "'予約した送信（' || t.scheduled_at || '）'", account: 't.line_account_id',
    text: ['content', 'sender_snapshot_json'],
    href: () => null,
  },
  {
    kind: 'coupon_receipt', table: 'coupon_receipts', id: 't.asset_id', groupBy: 't.asset_id',
    name: 'MAX(t.asset_name)', account: 'MAX(t.line_account_id)', text: ['payload_snapshot'],
  },
  {
    kind: 'coupon_receipt', table: 'entry_route_coupon_receipts', id: 't.asset_id', groupBy: 't.asset_id',
    name: 'MAX(t.asset_name)', account: 'MAX(t.line_account_id)', text: ['payload_snapshot'],
  },
  {
    kind: 'coupon_receipt', table: 'coupon_redemptions', where: 't.revoked_at IS NULL', id: 't.asset_id', groupBy: 't.asset_id',
    name: 'NULL', account: 'MAX(t.line_account_id)', text: ['payload_snapshot'],
  },
  {
    kind: 'mileage_reward', table: 'mileage_rewards', name: 't.name', account: 't.line_account_id',
    text: ['image_url', 'description'], href: () => '/mileage',
  },
  {
    kind: 'mileage_reward', table: 'mileage_reward_versions',
    from: 'mileage_reward_versions t JOIN mileage_rewards r ON r.id = t.reward_id',
    where: 't.id IN (r.current_draft_version_id, r.current_published_version_id)', id: 't.reward_id', name: 'r.name', account: 'r.line_account_id',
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
    where: 'r.deleted_at IS NULL', id: 't.reminder_id', name: 'r.name', account: 'r.line_account_id',
    text: ['message_content'],
  },
  {
    // 登録済みの人は、登録した時の版のステップで届く。
    kind: 'reminder', table: 'reminder_version_steps',
    from: 'reminder_version_steps t JOIN reminder_versions v ON v.id = t.reminder_version_id JOIN reminders r ON r.id = v.reminder_id',
    where: 'r.deleted_at IS NULL', id: 'v.reminder_id', name: 'r.name', account: 'r.line_account_id',
    text: ['message_content', 'action_json'],
  },
  {
    kind: 'scenario_step', table: 'scenario_steps',
    from: 'scenario_steps t JOIN scenarios sc ON sc.id = t.scenario_id', name: 'sc.name', account: 'sc.line_account_id',
    coveredText: ['message_content', 'message_bubbles_json'],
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
    kind: 'rich_menu', table: 'rich_menu_schedules', where: "t.status NOT IN ('completed', 'cancelled', 'failed')",
    name: "'リッチメニューの切り替え予定'", account: 't.account_id', text: ['definition_snapshot'],
  },
  {
    kind: 'style_starter_set', table: 'style_starter_sets', where: 't.archived_at IS NULL', name: 't.name',
    account: "'@tenant:' || t.tenant_id", text: ['definition_json'],
  },
  {
    kind: 'nen_column', table: 'nen_columns', name: 't.title', account: 't.line_account_id',
    coveredText: ['image_url'], href: () => '/nen-campaigns?tab=columns',
  },
  {
    kind: 'event', table: 'events', name: 't.name', account: 't.line_account_id', accountIds: 't.account_ids',
    coveredText: ['image_url', 'og_image_url'], href: ({ refId }) => `/events/edit?id=${enc(refId)}`,
  },
  {
    kind: 'webinar', table: 'webinars', name: 't.title', account: 't.account_id', coveredText: ['video_prefix'],
  },
  {
    kind: 'auto_reply', table: 'auto_replies', where: 't.deleted_at IS NULL',
    name: "COALESCE(NULLIF(t.name, ''), t.keyword)", account: 't.line_account_id',
    coveredText: ['response_content', 'actions_json'], href: ({ refId }) => `/auto-replies/edit?id=${enc(refId)}`,
  },
  {
    kind: 'auto_reply', table: 'auto_reply_versions',
    from: 'auto_reply_versions t JOIN auto_replies ar ON ar.id = t.auto_reply_id',
    where: 'ar.deleted_at IS NULL', id: 't.auto_reply_id', name: "COALESCE(NULLIF(ar.name, ''), ar.keyword)",
    account: 'ar.line_account_id', coveredText: ['definition_snapshot'],
    href: ({ refId }) => `/auto-replies/edit?id=${enc(refId)}`,
  },
  {
    kind: 'visit_stamp_card', table: 'visit_stamp_cards', name: 't.name',
    accountIds: '(SELECT json_group_array(ca.line_account_id) FROM visit_stamp_card_accounts ca WHERE ca.card_id = t.id)',
    coveredText: ['settings_json'], href: () => '/visit-stamps',
  },
  {
    kind: 'common_var', table: 'common_vars', where: "t.archived_at IS NULL AND t.type = 'image'", name: 't.name',
    account: 't.line_account_id', coveredText: ['value', 'fallback_value'],
    href: ({ refId }) => `/contents/vars/edit?id=${enc(refId)}`,
  },
  {
    kind: 'common_var', table: 'common_var_schedules',
    from: 'common_var_schedules t JOIN common_vars cv ON cv.id = t.var_id',
    where: "t.applied_at IS NULL AND cv.archived_at IS NULL AND cv.type = 'image'", id: 't.var_id', name: 'cv.name',
    account: 'cv.line_account_id', coveredText: ['value'],
    href: ({ refId }) => `/contents/vars/edit?id=${enc(refId)}`,
  },
  {
    kind: 'restaurant_menu', table: 'rt_menu_items',
    from: 'rt_menu_items t LEFT JOIN rt_stores s ON s.id = t.store_id', name: 't.name', account: 's.line_account_id',
    coveredIds: ['image_media_id'], coveredText: ['photo_gallery_json'],
    href: ({ refId }) => `/restaurant-test/menu/edit?id=${enc(refId)}`,
  },
];
