---
type: implementation
status: 既定OFF・反映前
date: 2026-12-20
topic: 店の登録メディアの保存期限
tags: [media, worker, retention]
---

# 店の登録メディアの保存期限

土台は PR #578。migration 817 は未共有・未適用で、表の作り直しはない。構成修正直前にも origin/codex/development `231b40bc75e7f685483fd2e8243879d8f74a6810` と全公開PRの追加SQLを照合し、最大816・817未使用を確認した。SQLを作る作業とDBへの適用は別工程。

## 保持の契約

正本は `docs/v6-requirements/v6-15-media-library-requirements-draft.md` §8-3（ゴミ箱30日・旧版90日）、§10-2（全使用先）、§11（固定参照）、§12（再開可能な削除）。公開とは実際の公開・配信であり、登録確定時にも入る `published_at` は使わない。公開・配信された版と、過去の公開有無が不明な版は保持する。

未公開・履歴なし・参照ゼロの旧版だけ、`superseded_at` から90日後に候補にする。本体は明示的なゴミ箱入りから30日後。通常の検査済みの版も対象。期限の起点が不明な旧版や、既存のアーカイブを遡って消さない。削除対象キーは店ごとの `media/<account>/final/`、ASCII256文字以内に限定する。未知の形式は保留し、後続候補の処理は続ける。

`DELETE /api/media/:id` は既存の使用先確認後にゴミ箱へ入れ、R2には触らない。復元すると破壊前のジョブを取り消す。R2消去開始後は復元を拒否する。画面の変更は今回の対象外。

## 起動・予算・停止

staging/productionとも `SHOP_MEDIA_PURGE_ENABLED=false` / `SHOP_MEDIA_PURGE_D1_PLAN=free`。未設定・不正値は無効。通知先とschema/fenceが揃うまで新規削除を開始しない。店用は `4-59/5`、統括は `3-58/5` の別scheduledイベント。既存毎分cron等との壁時計の重なりは残るが、D1呼出し枠は別になる。

Freeは20/Paidは400呼出し、1ページ100行・最大10表をbatch、R2削除は1回1キー。位置を保存して次の回に続ける。公式上限は [Cloudflare D1 limits](https://developers.cloudflare.com/d1/platform/limits/) を参照し、有効化前に実データで呼出し・実行時間・読み取り量を確認する。

**Freeの封鎖時間は数時間になる場合がある。** 全参照面の2回目の走査が複数の5分tickにまたがり、大きい表ではさらに長い。空に近いDBの試験時間を本番の上限としない。新規有効化前に代表的な店で実測し、停止時間が許容できない場合は有料予算または設計見直しを判断する。既定OFFのまま納品する。

停止フラグは新しい定期処理を止める。破壊開始済みのfenceは勝手に外さない。失敗3回でmanualになったジョブは管理者の `POST /api/media-cleanup/:id/retry` で同じキーの処理を再開する。通知失敗だけで削除の再開を止めない。通知設定が欠けてもdeletingの再開を優先する。

破壊開始済みmanualを含む実行中ジョブは全体で1件に限定する。manualは自動で解除しない。有効化前に対応担当者と通知から1営業日以内の一次確認を決め、原因を直して同じジョブを再試行し、完了まで追跡する。状態を手で戻して封鎖を外してはいけない。

OFF中は定期処理の続きも進まないため、削除中・破壊開始後manualの参照拒否とtrigger負荷は残る。通常の停止は、実行中ジョブをretryで完了まで片づけてからOFFにする。緊急停止した場合は、担当者が原因を確認してから再有効化・再開する。

## 全表triggerを置かない構成

全schemaのsnapshotと内部trigger/indexのSQL全文照合を**読む側の確認**に残し、未知の表・列や不足した保護を検出したらR2へ触らない。同名で弱めた保護も検出する。監査・認証などの除外理由は `apps/worker/src/services/shop-media-schema.json` に記録する。除外を増やして自動で削除範囲を広げない。

書く側のtriggerは下記の明示した参照列だけ。`INSERT` と `UPDATE OF <列>` を対象にし、UPDATEは値が変わったときだけ実行する。状態・日時・件数だけの更新では実行しない。生の受信ログ・Webhook受信・監査には付けない。フォーム回答、送信待ちの本文を持つoutbox、外向きWebhook待ち、予約行は再利用される参照として保護する。

本文・JSONの保護が必要な理由は、共有helperや動的SQLによる保存があり、削除前の再確認だけではその直後の保存と競合するため。全表ではなく、外部表示・配信の定義と直接参照の列に限定した。各列の保存元の根拠は `shop-media-destinations.json` の `evidence` に記録する。

triggerのWHENで実行中ジョブが存在する場合だけ本文を調べる。実行中が0件なら削除済みキーの確認も含め本文処理を完全に省略する。実行中だけのCASE条件と一致する部分索引を使い、過去のmanualが多数残っても全件を走査しない。削除中の対象参照はDB内の同じ文で拒否し、走査中ならrevisionを更新する。実行中に定義へ保存された参照は保守的に `unknown` として保持する。JSONの葉を正規化し、本文にあるASCIIのpercent符号だけを置換する。1文字ごとの再帰を廃止し、再帰回数は最大128種類に制限する。初回・封鎖後の走査も同じ正規化と照合を使う。

**完全削除済みの参照は、通常の保存時にはDBへ入る場合がある。** 通常書込みの負荷を避けるための契約であり、送信・配布前に削除済みtokenを必ず検査し、`SHOP_MEDIA_DELETED_REFERENCE` と「削除済みのファイルが含まれているため送信・表示できません。登録メディアからファイルを選び直してください。」を返す。削除済みの実体は登録メディア一覧・選択候補に戻さない。

HTTP保存で拒否されたら、共通の `shopMediaConflictBoundary` が409・`success:false`・`SHOP_MEDIA_DELETING` と読み直しの案内を返す。CORS・request IDを付けた応答として管理画面から理由を読める。個別のcatchが500や成功へ包んでも、この要求での保存拒否を隠さない。cron等では例外で拒否する。複数batchや外部処理全体の取消しを保証するものではないため、409後は読み直す。

## 公開を記録する出口

外部へ渡す直前に、削除済みtokenの検査と公開記録を同じDB batchで行う。DB失敗・封鎖中なら送らない。送信結果が不明な失敗も保守的に保持する。ログのINSERTから公開を推測しない。

HTTP・cron・queue・email・Workflowの各入口を非同期コンテキストに入れる。`globalThis.fetch` の境界は本番でも常時有効で、URL query・JSON/text・URLSearchParams・FormData・Requestを確認する。メディアの候補を含まない通常通信はDBに触れない。無関係なUUIDだけでは記録せず、mediaパスまたは明示的なmediaId/mediaVersionIdを対象にする。停止中も公開履歴と完全削除済み参照の拒否は維持する。HTTPではCORS、409の監視、送信の境界の順に配置し、送信側が例外を捕まえても理由を失わない。コンテキストがない候補送信と未分類のstreamは拒否する。Slackの公式APIへの運営連絡は公開ではなく診断なので除外する。顧客向けのAPIやAI送信は除外しない。

R2の読取りは `getPinnedMediaObject` の必須purposeで分ける。内部検査では公開にせず、応答・外部送信・派生画像に使う `deliver` だけ先に記録する。直接の配布は `getShopDeliveryObject` を通す。公開を確認済みのR2 streamだけ送信を許す。Instagram用JPEGやimagemapも元画像の公開を先に記録する。`EMAIL` bindingは読めるbuilderを同様に確認し、中身を読めないopaque messageは拒否する（現在この呼出し元はない）。

## 削除の順番と競合

1. leaseと保持条件を確認し、再開可能な最初の参照走査を行う。
2. 全DB確定をrollback付きpreflightで検証する。
3. 所有・revision・保持条件を同じbatchで確認し、deletingの封鎖を確定する。まだR2は消さない。
4. 次の回からprimaryで全参照面を最初から再走査する。参照があればR2に触れずpendingへ戻し封鎖を外す。封鎖後の定義保存・公開は拒否される。
5. 再走査が完了したら `destructive_started` を確定し、R2を1キーずつ削除する。
6. 所有・保持条件とDB確定を再確認し、削除済みtokenと完了を記録する。

R2成功後のDB失敗は同じキーを再削除して進める。lease失効だけで復元や新参照を許さない。破壊開始後のmanualでも封鎖を維持する。走査仕様が変わった場合は残りのR2へ触れる前に再走査する。他店が同じキーを参照していた場合も保持し、他店の行は変更しない。

## 一覧の漏れを止める試験

`apps/worker/scripts/shop-media-writer-guard.test.ts` はWorkerとDB packageの実SQLから、ID・キー・URL・本文・汎用data/metadata・*_json等の保存先の表/列を抽出し、承認一覧と一致しなければ失敗する。INSERT/REPLACE INTO・有限の列配列・条件付きの表・動的SETを展開し、解決できない識別子は承認一覧だけでは通せない。旧URL一括差替えは、実行時にも限定した表・列を検査する。関数名や無関係な本文の変更は固定しない。

`shop-media-exit-guard.test.ts` はR2読取りの分類（internal/deliver/別名前空間）、初期化時のnative fetch退避、新しい未保護Workflowを点検する。新しい読取りやpurpose変更はレビューへ戻す。実動作の試験は、日本語URL、長文、削除済み/封鎖中の送信、内部検査、並行コンテキスト、二段走査、遅延参照、lease、再開、他店保護を確認する。

これらは既知の保存経路と出口を固定する根拠であり、任意の新しいプログラムの意味を自動で証明するものではない。新経路・schema変更は一覧と根拠を人が更新し、独立レビューする。DB適用前は `pnpm exec tsx scripts/db/generate-shop-media-fences.ts` と `pnpm --dir packages/db generate:bootstrap` で生成し直す。共有・適用済みのmigrationは書き換えず、次番号で変更する。

## trigger対象の表・列と保存元

参照用は **126表・216列・252本**。別に削除ジョブ・公開記録・所有を守る内部trigger17本と内部index10本を照合する。

再レビュー修正の試験基準は `a2bb89be1f8d6080ecbbe5288737ec45fe94c200`。ローカルSQLiteで同一の日本語・percent符号・UUID入りJSONをautomation_runs、notifications、friend_field_values、bookingsの4表に書いた。100KBの1回あたりは修正前907〜923ms、修正後の非実行時0.146〜0.181ms、走査中7.536〜7.970ms（各3回）。D1での時間保証ではない。回帰試験は各表の2KB・20KB・100KBを、非実行・走査中・削除中・破壊開始後manualで確認する。無関係なmanual1万件・未公開履歴1万件を追加しても、非実行10ms未満・実行中100ms未満を要求する。

| 表 | 保護する列 | 保存元（代表） |
| --- | --- | --- |
| account_settings | value | apps/worker/src/features/broadcasts/broadcast-quota-guard.ts / apps/worker/src/features/broadcasts/broadcast-approval.ts |
| account_styles | settings_json | apps/worker/src/routes/styles-routes-1.ts / apps/worker/src/services/style-setup.ts |
| ai_settings | handoff_message | apps/worker/src/routes/ai-drafts.ts |
| auto_replies | response_content, actions_json | apps/worker/src/routes/recipes.ts / apps/worker/src/services/hq-templates/delivery.ts |
| auto_reply_action_runs | action_snapshot | packages/db/src/auto-reply-runs-execution-actions.ts |
| auto_reply_deliveries | message_json | apps/worker/src/features/auto-replies/auto-reply.ts |
| auto_reply_unmatched_settings | message | apps/worker/src/routes/auto-reply-unmatched.ts |
| auto_reply_versions | definition_snapshot | apps/worker/src/services/hq-templates/delivery.ts / packages/db/src/auto-reply-runs-publish.ts |
| automation_run_steps | input_json | apps/worker/src/features/automations/automation-wait.ts / apps/worker/src/features/automations/automation-engine.ts |
| automation_runs | execution_plan_json, input_event_json | apps/worker/src/features/automations/automation-definitions.ts / apps/worker/src/features/automations/automation-engine.ts |
| automation_versions | action_config, trigger_config, condition_config | apps/worker/src/features/automations/automation-draft-storage.ts / apps/worker/src/features/automations/automation-drafts.ts |
| automations | actions | packages/db/src/automations.ts |
| banner_generations | reference_image_id, reference_images | apps/worker/src/services/hq-media-cleanup.ts / apps/worker/src/services/tenant-data-purge.ts |
| banner_image_deliveries | media_id | apps/worker/src/services/hq-media-delivery.ts / packages/db/src/banner-generation.ts |
| banner_images | media_id, parent_image_id | apps/worker/src/services/hq-media-upload.ts / apps/worker/src/services/banner-jobs.ts |
| booking_entitlement_notices | messages_json | apps/worker/src/features/booking/booking-pass-notices.ts |
| booking_reminders | messages_json | apps/worker/src/features/booking/booking-reminders.ts |
| booking_settings | store_photo_media_id, store_photo_interior_media_id, store_photo_waiting_media_id, store_photo_order_json | apps/worker/src/features/booking/booking-photos.ts |
| bookings | menu_snapshot_json | apps/worker/src/features/booking/booking-series.ts / apps/worker/src/routes/booking/register-create.ts |
| broadcast_asset_publish_keys | payload_json | packages/db/src/broadcast-message-assets.ts |
| broadcast_asset_versions | payload_json | apps/worker/src/services/hq-templates/template.ts / packages/db/src/broadcast-message-assets.ts |
| broadcast_message_assets | payload_json, draft_payload_json | apps/worker/src/services/hq-templates/template.ts / packages/db/src/broadcast-message-assets.ts |
| broadcast_variants | messages_json | apps/worker/src/routes/broadcast-ab.ts |
| broadcasts | message_content, message_bubbles_json, draft_payload_json, common_var_snapshot, message_options_json | apps/worker/src/features/broadcasts/broadcast-ab-live.ts / apps/worker/src/features/broadcasts/broadcast-ab.ts |
| common_action_versions | action_config | apps/worker/src/services/common-actions-find-by-request-key.ts / apps/worker/src/services/hq-templates/tag.ts |
| common_var_schedules | value | packages/db/src/common-vars/schedules.ts |
| common_var_versions | value | apps/worker/src/features/scenarios/scenario-actions.ts / packages/db/src/common-vars/schedules.ts |
| common_vars | value, fallback_value | apps/worker/src/features/scenarios/scenario-actions.ts / packages/db/src/common-vars/schedules.ts |
| conversion_points | target_url | packages/db/src/conversion-definitions/create.ts / packages/db/src/conversion-definitions/ingestion.ts |
| customer_notification_definitions | draft_config_json | packages/db/src/line-notifications.ts |
| customer_notification_versions | config_json, line_template_json | packages/db/src/line-notifications.ts |
| ec_auto_line_rules | messages_json | apps/worker/src/routes/ec-auto-line.ts |
| ec_auto_line_sends | messages_snapshot_json | apps/worker/src/features/ec-commerce/ec-auto-line.ts |
| ec_notification_account_settings | image_url, intro_text, outro_text, button_url | apps/worker/src/routes/ec-commerce.ts |
| entry_routes | redirect_url | packages/db/src/entry-routes.ts |
| event_bookings | event_snapshot_json, answer_snapshot_json | apps/worker/src/features/booking/booking-makeup.ts / apps/worker/src/routes/events/register-liff-change.ts |
| event_versions | snapshot_json | apps/worker/src/routes/events/register-admin-catalog.ts |
| event_waitlist | event_snapshot_json, answer_snapshot_json | apps/worker/src/routes/events/register-liff-create.ts / apps/worker/src/services/event-waitlist.ts |
| events | image_url, og_image_url, description, questions_json, confirmation_message_extra, reminder_message_extra, venue_url | apps/worker/src/routes/booking-makeup.ts / apps/worker/src/routes/events/register-admin-catalog.ts |
| form_submissions | data | apps/worker/src/routes/forms-submissions.ts / packages/db/src/forms/submissions.ts |
| form_submit_outbox | payload | packages/db/src/forms/outbox.ts |
| form_versions | fields, layout, on_submit_message_content, og_image_url, on_submit_webhook_fail_message | packages/db/src/forms/versions.ts |
| forms | fields, layout, on_submit_message_content, og_image_url, on_submit_webhook_fail_message | apps/worker/src/features/forms/form-draft-create.ts / apps/worker/src/services/style-starter-insert.ts |
| friend_add_action_runs | action_snapshot | packages/db/src/friend-add-events.ts |
| friend_add_routing_versions | definition_snapshot | packages/db/src/friend-add-routing-versions.ts |
| friend_add_rule_versions | definition_snapshot | apps/worker/src/routes/recipes.ts / apps/worker/src/services/style-starter-friend-add.ts |
| friend_bulk_runs | operation_json, execution_plan_json | apps/worker/src/features/friends/friend-bulk-message-approval.ts / apps/worker/src/features/friends/friend-bulk-runs.ts |
| friend_field_values | media_id, value, value_json, value_text | packages/db/src/field-migrations.ts / apps/worker/src/features/friends/friend-bulk-runs.ts |
| friend_fields | default_value | apps/worker/src/services/hq-templates/form-friend-fields.ts / apps/worker/src/services/hq-templates/friend-attribute-distribution.ts |
| friend_reminders | template_version_snapshot | packages/db/src/reminders/registrants.ts / packages/db/src/reminders/field-enrollment.ts |
| hq_media | media_id | apps/worker/src/services/hq-media-library.ts / apps/worker/src/services/hq-media-upload.ts |
| hq_media_deliveries | media_id | apps/worker/src/services/hq-media-library.ts / apps/worker/src/services/hq-media-delivery.ts |
| hq_media_publications | media_id, r2_key, source_key | apps/worker/src/services/hq-media-lifecycle.ts / apps/worker/src/services/hq-media-publication.ts |
| hq_support_messages | body | packages/db/src/ops-support.ts |
| hq_support_reply_drafts | body | packages/db/src/ops-support.ts |
| hq_support_requests | body | packages/db/src/hq-support-requests.ts / packages/db/src/ops-support.ts |
| hq_template_owned_r2_keys | object_key | apps/worker/src/services/hq-templates/runtime-r2.ts / packages/db/src/hq-templates.ts |
| hq_template_preflight_resolutions | source_id, target_id | apps/worker/src/services/style-starter-catalog-apply.ts / apps/worker/src/services/hq-templates/runtime-r2.ts |
| hq_template_preflights | text_override | apps/worker/src/services/hq-templates/distribution.ts / packages/db/src/hq-templates.ts |
| hq_template_versions | definition_json | apps/worker/src/services/hq-templates/distribution.ts / packages/db/src/hq-templates.ts |
| imagemap_images | r2_key | apps/worker/src/services/imagemap-images.ts / apps/worker/src/services/hq-templates/template.ts |
| instagram_outbound_messages | content | apps/worker/src/routes/instagram-inbox.ts / apps/worker/src/routes/instagram.ts |
| line_accounts | og_default_image_url, icon_url | apps/worker/src/routes/line-accounts.ts / packages/db/src/line-accounts-create.ts |
| line_senders | icon_media_id, icon_url | apps/worker/src/routes/line-senders.ts |
| manual_links | url | packages/db/src/manual-links.ts |
| media | id, r2_key, public_url | apps/worker/src/routes/file-scan.ts / apps/worker/src/services/hq-media-library.ts |
| media_file_scans | media_id, subject_id | apps/worker/src/routes/file-scan.ts / apps/worker/src/services/file-scan.ts |
| media_upload_sessions | r2_key, target_media_id, result_media_id | packages/db/src/media/uploads.ts |
| media_usages | media_id, ref_id | apps/worker/src/services/hq-templates/template.ts / packages/db/src/forms/media-references.ts |
| media_versions | id, media_id, r2_key | apps/worker/src/services/hq-media.ts / apps/worker/src/services/hq-media-delivery.ts |
| member_rank_notices | messages_json, base_messages_json | apps/worker/src/services/member-ranks.ts / apps/worker/src/services/member-rank-live-notices.ts |
| member_rank_tiers | downgrade_message_json, upgrade_message_json, benefit_descriptions_json | apps/worker/src/routes/member-ranks.ts |
| menus | photo_media_id, image_url | apps/worker/src/routes/booking-calendar-settings.ts / apps/worker/src/routes/styles-routes-4.ts |
| message_templates | message_content | packages/db/src/message-templates.ts |
| mileage_adjustment_notifications | message_text | packages/db/src/mileage/grants-beneficiaries.ts / packages/db/src/mileage/admin-operations.ts |
| mileage_earning_rule_drafts | draft_json | packages/db/src/mileage/admin-operations.ts |
| mileage_earning_rule_published_versions | content_json | packages/db/src/mileage/admin-operations.ts |
| mileage_reward_versions | customer_message | apps/worker/src/services/hq-templates/catalog.ts / packages/db/src/mileage/rewards-definitions-drafts.ts |
| mileage_rewards | image_url, description | apps/worker/src/services/hq-templates/catalog.ts / packages/db/src/mileage/rewards-definitions-drafts.ts |
| nen_columns | image_url, article_url, intro_text, excerpt | apps/worker/src/routes/nen-campaigns.ts / apps/worker/src/services/nen-column-operations.ts |
| nen_delivery_jobs | payload, campaign_snapshot | apps/worker/src/services/nen-column-confirmation.ts / apps/worker/src/services/nen-engagement.ts |
| notification_instances | source_metadata_json | apps/worker/src/services/operator-notification-dispatch.ts / apps/worker/src/services/operator-notification-instance.ts |
| notifications | body, metadata | apps/worker/src/features/broadcasts/broadcast-ab.ts / apps/worker/src/features/friends/friend-tag-events.ts |
| operation_notification_outbox | payload_json | apps/worker/src/services/operation-notifications.ts / packages/db/src/operations-health.ts |
| outgoing_webhook_deliveries | body_json | apps/worker/src/services/outgoing-webhook-delivery.ts |
| platform_announcements | body | packages/db/src/platform-announcements.ts |
| qa_entries | answer_messages_json | apps/worker/src/routes/ai-drafts.ts |
| recipes | items_json | packages/db/src/recipes.ts |
| reminder_steps | message_content | packages/db/src/reminders/versions-steps.ts / packages/db/src/reminders/versions-publication.ts |
| reminder_version_steps | message_content, action_json | apps/worker/src/services/style-starter-reminder.ts / apps/worker/src/services/style-starter-insert.ts |
| reminder_versions | settings_snapshot | apps/worker/src/services/style-starter-reminder.ts / apps/worker/src/services/style-starter-insert.ts |
| rich_menu_areas | action_data | apps/worker/src/services/hq-templates/rich-menu.ts / apps/worker/src/services/style-starter-insert.ts |
| rich_menu_manual_publish_requests | definition_snapshot | packages/db/src/rich-menu-manual-publish.ts |
| rich_menu_pages | image_r2_key | apps/worker/src/services/style-starter-insert.ts / apps/worker/src/services/style-starter-resource.ts |
| rich_menu_schedules | definition_snapshot | packages/db/src/rich-menu-schedules.ts |
| rich_menu_versions | definition_snapshot | packages/db/src/rich-menu-publish-ledger.ts |
| rt_customer_notice_outbox | message | apps/worker/src/routes/restaurant-customer-booking.ts / apps/worker/src/services/restaurant-confirmations.ts |
| rt_gbp_posts | media_url, body, cta_url | apps/worker/src/routes/restaurant-test-store-resources-handlers.ts |
| rt_google_posts | media_json, summary, cta_url, instagram_caption, redeem_online_url | apps/worker/src/routes/restaurant-google-posts.ts / apps/worker/src/services/google-business-retention.ts |
| rt_line_flows | body | apps/worker/src/routes/restaurant-test-store-resources-handlers.ts |
| rt_menu_items | image_media_id, photo_gallery_json | apps/worker/src/routes/restaurant-test-store-resources-handlers.ts / apps/worker/src/routes/restaurant-test-definition.ts |
| rt_opening_hours_settings | late_arrival_message | apps/worker/src/routes/restaurant-test-store-resources-handlers.ts |
| scenario_actions | config_json | apps/worker/src/routes/scenarios-publication-handlers.ts |
| scenario_drafts | after_actions_json | apps/worker/src/features/scenarios/scenario-contract.ts |
| scenario_edit_drafts | content_json | apps/worker/src/routes/scenario-drafts.ts |
| scenario_publish_keys | content_snapshot | packages/db/src/scenarios/publish.ts |
| scenario_steps | message_content, message_bubbles_json, question_json | apps/worker/src/routes/restaurant-test-store-resources-handlers.ts / apps/worker/src/routes/scenarios-steps-handlers.ts |
| scenario_versions | steps_snapshot, actions_snapshot | packages/db/src/scenarios/publish.ts |
| scheduled_chat_sends | content, sender_snapshot_json | apps/worker/src/services/scheduled-chat-sends.ts / packages/db/src/scheduled-chat-sends.ts |
| staff | profile_image_url, photo_media_id | apps/worker/src/routes/booking/register-staff.ts / apps/worker/src/routes/booking-calendar-settings.ts |
| style_starter_catalog_resources | source_snapshot | apps/worker/src/services/style-starter-catalog-resources.ts |
| style_starter_items | source_snapshot | apps/worker/src/services/style-starter-insert.ts / apps/worker/src/services/style-starter-resource.ts |
| style_starter_sets | definition_json | apps/worker/src/routes/styles-routes-3.ts / apps/worker/src/routes/style-starter-distribution.ts |
| template_publish_keys | message_content | packages/db/src/templates.ts |
| template_versions | message_content, message_bubbles_json, carousel_actions_json, question_json | apps/worker/src/services/hq-templates/template.ts / packages/db/src/template-publish-statement.ts |
| templates | message_content, message_bubbles_json, carousel_actions_json, question_json, draft_message_content, draft_message_bubbles_json, draft_carousel_actions_json, draft_question_json | apps/worker/src/routes/recipes.ts / apps/worker/src/services/style-starter-insert.ts |
| tenants | logo_media_id | packages/db/src/company-settings.ts |
| tracked_links | og_image_url, original_url | packages/db/src/tracked-links.ts / apps/worker/src/services/hq-templates/rich-menu.ts |
| user_profile_values | value_json | apps/worker/src/features/identity/identity-candidates.ts / apps/worker/src/services/merged-people.ts |
| visit_stamp_cards | settings_json | apps/worker/src/services/visit-stamps.ts |
| webinar_actions | config_json | packages/db/src/webinars/actions.ts |
| webinar_ctas | body, url | packages/db/src/webinars/ctas.ts |
| webinar_editor_settings | notification_messages_json, action_template_body, public_description | packages/db/src/webinars/editor.ts / packages/db/src/webinars/definitions.ts |
| webinar_versions | snapshot_json | packages/db/src/webinars/editor.ts / packages/db/src/webinars/definitions.ts |
| webinars | cta_json, video_prefix | packages/db/src/webinars/definitions.ts |
| workflow_steps | input_json | apps/worker/src/features/booking/booking-external-circuits.ts / apps/worker/src/features/booking/booking-external-step.ts |

## R2読取りの分類

| ファイル | 分類の根拠 |
| --- | --- |
| apps/worker/src/cron/scheduled.ts | 外への応答・送信・派生物。deliverの共通読取で公開を先に記録する。 |
| apps/worker/src/routes/affiliate-payouts.ts | 請求書・精算ファイルの専用キー。登録メディアのキーを使わない。 |
| apps/worker/src/routes/affiliate-self.ts | 精算ファイルの専用キー。登録メディアのキーを使わない。 |
| apps/worker/src/routes/broadcast-media-direct.ts | broadcast-mediaのアップロード検査とコピー。店のmedia名前空間とは別。 |
| apps/worker/src/routes/broadcast-message-assets.ts | imagemaps/とbroadcast-media/に限定した公開物。元の店画像は派生生成前に記録。 |
| apps/worker/src/routes/chat-attachments.ts | チャット添付専用キーの検査・公開。登録メディアとは別。 |
| apps/worker/src/routes/contents-definition-replacement-revision.ts | 内部の差替え内容検査は直接読取、外へ返す旧版はdeliver。 |
| apps/worker/src/routes/contents-media-lifecycle-handlers.ts | 外への応答・送信・派生物。deliverの共通読取で公開を先に記録する。 |
| apps/worker/src/routes/contents-uploads-handlers.ts | アップロード検査はprivate/media-uploads、版の配布はdeliver。 |
| apps/worker/src/routes/file-scan.ts | 検疫・画像形式等の内部検査。外へ配布しない。 |
| apps/worker/src/routes/form-documents.ts | private/form-documents専用の回答添付書類。登録メディアとは別。 |
| apps/worker/src/routes/form-public-image.ts | 外への応答・送信・派生物。deliverの共通読取で公開を先に記録する。 |
| apps/worker/src/routes/hq-banners.ts | 外への応答・送信・派生物。deliverの共通読取で公開を先に記録する。 |
| apps/worker/src/routes/hq-media-library.ts | 外への応答・送信・派生物。deliverの共通読取で公開を先に記録する。 |
| apps/worker/src/routes/images.ts | 外への応答・送信・派生物。deliverの共通読取で公開を先に記録する。 |
| apps/worker/src/routes/nen-photo-operations.ts | 応募写真の専用キー。登録メディアとは別。 |
| apps/worker/src/routes/photo-safety-rechecks.ts | 応募写真の内部検査と確認用コピー。外への配布ではない。 |
| apps/worker/src/routes/restaurant-customer-menu.ts | 外への応答・送信・派生物。deliverの共通読取で公開を先に記録する。 |
| apps/worker/src/routes/rich-menu-groups-audience.ts | 外への応答・送信・派生物。deliverの共通読取で公開を先に記録する。 |
| apps/worker/src/routes/rich-menu-groups-configuration.ts | 外への応答・送信・派生物。deliverの共通読取で公開を先に記録する。 |
| apps/worker/src/routes/rich-menu-groups-definition-resolve-tracked-link-urls.ts | 外への応答・送信・派生物。deliverの共通読取で公開を先に記録する。 |
| apps/worker/src/routes/rich-menu-groups-publication.ts | 外への応答・送信・派生物。deliverの共通読取で公開を先に記録する。 |
| apps/worker/src/routes/visit-stamps.ts | 紙の来店スタンプ申請写真の専用キー。登録メディアとは別。 |
| apps/worker/src/routes/webinars-funnel-assets-handlers.ts | 動画prefixがmediaを指す場合も、配信前に元キーの公開を記録する。 |
| apps/worker/src/services/banner-jobs.ts | 直接getはprivate/bannerの一時出力。店画像の入力を外部生成へ渡す場合はdeliver。 |
| apps/worker/src/services/hq-media-content.ts | 外への応答・送信・派生物。deliverの共通読取で公開を先に記録する。 |
| apps/worker/src/services/hq-media-publication.ts | 外への応答・送信・派生物。deliverの共通読取で公開を先に記録する。 |
| apps/worker/src/services/hq-media-stream.ts | private/hq-media原本とhq-media-publishedの公開コピー。店のmediaとは別。 |
| apps/worker/src/services/hq-mp4-metadata.ts | 内部の動画メタデータ検査。外へ配布しない。 |
| apps/worker/src/services/hq-templates/authoring-media.ts | hq-templatesのアップロードを元にした派生物。店のmediaとは別。 |
| apps/worker/src/services/hq-templates/rich-menu.ts | 統括テンプレートの検証済みsourceKeyに限定されたbucket。店のmediaとは別。 |
| apps/worker/src/services/hq-templates/runtime-r2.ts | sourceKeyでhq-templates名前空間と統括の所有を検証する。 |
| apps/worker/src/services/imagemap-images.ts | 外への応答・送信・派生物。deliverの共通読取で公開を先に記録する。 |
| apps/worker/src/services/instagram.ts | 外への応答・送信・派生物。deliverの共通読取で公開を先に記録する。 |
| apps/worker/src/services/media-upload-storage.ts | 内部コピーとpurpose必須の共通読取。deliverのみ公開を記録。 |
