---
type: implementation
status: 既定OFF・反映前
date: 2026-12-20
topic: 店の登録メディアの保存期限
tags: [media, worker, retention]
---

# 店の登録メディアの保存期限

土台はPR #578（9ee4c39906）。migration 817は作成直前にorigin/codex/development（231b40bc75e7f685483fd2e8243879d8f74a6810）の最大815と公開PR59件の追加分最大816（#578）を確認して選択。表の作り直しなし。SQL作成のみでDB適用しない。

## 契約

v6-15登録メディア §8-3 の30日/90日、§10-2の全使用先、§11の固定参照、§12の再開可能な削除を守る。オーナー承認に従い実際の公開・送信履歴ありの旧版は保持。published_atは登録・差替え確定時にも入るため公開判定に使わない。未公開・履歴なし・参照ゼロの旧版だけsuperseded_atから90日後に候補とする。本体は明示的なゴミ箱入りから30日後、未公開と確認でき、未使用の版だけを対象とする。通常のverified版も対象。起点不明の既存旧版は遡って消さない。

DELETE /api/media/:id は従来の参照確認後、R2に触らずゴミ箱へ入れる。archiveとは別表で期限を記録し、一覧の既存archive表示とrestore操作を利用する。既存アーカイブは自動でゴミ箱にしない。復元時は破壊前のjobを取消し、再度ゴミ箱に入れた時から30日を数える。R2消去開始後は復元・参照追加を拒否する。

## 起動と予算

staging/productionとも SHOP_MEDIA_PURGE_ENABLED=false、SHOP_MEDIA_PURGE_D1_PLAN=free。未設定・不正値は無効。両方を明示し、通知先とschema/fenceが揃わない限り新規削除を開始しない。通知先が欠けても、既に削除を始めたジョブは同じキーを最後まで処理する。未知の表・列、欠損triggerを検出した場合もR2に触らない。

店用は4-59/5、統括は3-58/5。既存のcron文字列と重複しない別scheduledイベント。毎分cronやstagingの2分間隔の処理があるため、壁時計上の全処理との時刻重複をゼロにはできない。D1呼出し枠を別invocationに分ける。Freeは20/Paidは400呼出しを上限とし、1SQLの走査は100行、最大10表をbatch、1回のR2消去は1キー。走査位置を保存して再開する。

[Cloudflare D1の公式上限](https://developers.cloudflare.com/d1/platform/limits/)はinvocation当たりFree50/Paid1000呼出し、bind100、1SQL100KB、実行30秒。batchは1呼出しだが各SQL及びbatch時間の制限を別に守る。SQL文数・行量・実データでの負荷は有効化前に計測する。今回有効化しない。

## 参照面と保存時の応答

部分的な「メディアらしい列名」の推測をやめ、固定snapshotで全schemaを照合し、明示的な除外表以外の全保存列を参照対象とした。列名から本文の有無を推測しない。これには本文・URL直書き・JSON・配信履歴・予約送信・下書き・公開版・停止/アーカイブ・EC・NEN・自動応答・外部連携が含まれる。ID・R2キー・URLエンコードキー・JSON文字列の値を照合する。履歴の更新と削除済みキーの拒否は、入力のJSON葉と本文から候補を抽出して索引で探す。候補はURLに使えるASCII文字で区切るため日本語の直前直後も拾う。長文は4KBごとに1KBを重ねてバイト位置を進め、全文を繰り返しコピーしない。削除対象はASCIIで256文字以内の店別finalキーに限り、長いキーや未知の形式は保留する。公開記録のr2_keyにも索引を置く。他店から同じキーを参照していても保持し、他店のデータは変更しない。

参照候補を保守的に確認するため実際の使用先より広く保留になる場合がある。JSON専用列の壊れた値は保留。通常の「[画像]」「[VIP] 名前」のような文字列はJSONと決めつけない。暗号化された外部入力の待機行は読み取れないため存在中は保留する。監査などの明示除外はsnapshotのexclude理由を参照。除外を追加して自動で削除範囲を広げてはいけない。

全ての以下の表/列はINSERT/UPDATEのDB triggerを持つ。scanning中の追加参照はrevisionを進めて再走査、deleting及び破壊開始済manualではSHOP_MEDIA_DELETINGで拒否。保存側のWorkerは共通shopMediaConflictBoundaryでDBのrun/all/first/raw/batch/exec及びsession経路の拒否を捕捉し、ローカルcatchが500や成功へ包み直しても、最終応答は409・success:false・SHOP_MEDIA_DELETING・「このファイルは完全削除の処理中です。別のファイルを選び、読み直してから保存してください。」になる。各表のWorker保存もこの共通経路を使用する。cronなどHTTP以外はDB例外で保存を拒否する。apps/webは変更しない。

既存の複数段保存処理全体をtransactionにするものではない。対象参照を含むDB文/batchはrollbackされるが、それ以前の別batchや外部処理の全取消しは保証しない。409後は読み直す。

再現手順を保持するためsnapshotは自動的に現行DBへ追従させない。schema試験と実行時ゲートで不一致を止める。SQL再生成は `pnpm exec tsx scripts/db/generate-shop-media-fences.ts`。番号が司令塔側で変更される場合は同スクリプトの対象も変更する。

## 障害と引き継ぎ

破壊開始前に全DB確定をrollback付きpreflightで検証し、revisionとleaseを同じbatchで再確認してdeletingへ移る。R2成功後にDBが失敗してもキーごとの進捗から再開する。失敗3回でmanual、破壊開始済みならfenceを保持する。lease失効を復元許可にしない。通知台帳には理由コードと識別子のみを残し、本文・キーをSlackへ送らない。

有効化には本番相当の負荷計測、既存データの保留理由確認、移行番号の再照合、司令塔の承認が必要。未知のschemaは黙って許可しない。途中のジョブで走査仕様が変わったら残りのR2削除前に全表を再走査する。成果のレビュー・試験結果は最終報告を参照。

## 公開履歴と保守的な保持

検証済みの新規アップロードを確定するtransactionでだけ「未公開」を記録する。従来の版・旧コードで登録した版・その他の登録経路は履歴不明として保持する。過去版が不明または公開済みなら差替え後の版にも不明を引き継ぐ。公開用の画像URLと追従URLは、本文を返す前に「公開済み」を永続化する。記録できなければ本文を返さない。公開URLを使うプレビューも公開扱いで保持する。

配信・下書き・設定への参照保存を検出した版は「過去の公開有無が不明」として保持する。参照や配信ログを後で消してもこの履歴を消さない。下書きだけの利用でも保持が増えるが、公開済みを未公開と推測して消さない。旧版では本体IDだけの現行版参照を削除対象の参照と混同しない。完了ジョブは監査用に残す。書き込み時の全文照合からは外し、削除済みのキーとIDだけを索引付きの拒否台帳で完全一致照合する。削除した版の公開履歴と検索用の対応表は同じtransactionで消す。

## 手動再開と停止

owner/adminは `POST /api/media-cleanup/:jobId/retry?accountId=:accountId` で自店のmanualだけ再開できる。失敗回数を戻し、破壊済みのキーと進捗を引き継ぐ。対象IDは `shop_media_cleanup_alerts.job_id` とジョブ台帳で照合する。キーの誤り・schema不一致・新しい参照の追加を先に調べ、削除済みR2がある場合にfenceだけを外して復元してはいけない。

OFFは新規・再開とも止める緊急停止。破壊済みの保護は外さない。再開する場合はschema点検後にmanualをretryへ戻し、スイッチをONへ戻して完了を確認する。通知障害は削除の再開を妨げない。Slackへ送るのは理由コードと通知識別子だけ。

schemaを変更するPRはsnapshotと試験を同時に更新する。列を落とす前に、その列を使う旧triggerを新しい承認済みmigrationでDROPし、変更後のCREATEを入れる。適用済み817を書き換えない。生成器はorigin/codex/developmentにあるmigrationの上書きを拒否する。新規migrationは `--migration packages/db/migrations/<承認番号>_<内容>.sql` を指定し、対象triggerのDROPを生成マーカーより前へ置く。

## 負荷の確認

SQLiteによるローカルの比較では、完了ジョブ・未公開履歴・削除済みキーが各0/1,000/10,000件のとき、画像URLを持つメッセージ1,000件の保存は0.735/0.742/0.733秒。照合先の件数に比例する全件読みを除いた。実在の未公開キー1,000件を参照して未知状態へ更新する試験も `shop-media-retention-load.test.ts` で実施する（上限5秒）。100KBの長文に含むURLも試験する（上限5秒）。52,562/105,062/210,062 bytesの本文は0.462/1.014/2.057秒で保存できた。この値はD1の実測値ではない。

有効化前に検証環境で同じ件数・実際の本文長を測り、画像1,000件の保存が5秒以内、各削除invocationのD1枠がFree20/Paid400以内、1SQLが30秒以内であることを確認する。未達ならOFFを維持して原因を調べる。これは運用開始の条件であり、この変更ではONにしない。

## trigger対象表・列（共通の409応答）

対象 705 表。各表のINSERT/UPDATEは同じWorker境界で409を返す。本文・画像キーを持たないフォルダ移行の関連付け控え32表も除外する。画像を持つ移行控えは除外しない。

| 表 | 対象列 |
| --- | --- |
| _617_backup_folders | id, kind, name, parent_id, display_order, created_at, updated_at, color, account_id |
| _617_backup_mileage_rewards | id, line_account_id, program_id, name, description, image_url, reward_kind, status, sort_order, current_draft_version_id, current_published_version_id, created_by, created_at, updated_at, archived_at, folder_id |
| _807_backup_folder_memberships | entity_table, entity_id, folder_id |
| _807_backup_folders | id, kind, name, parent_id, display_order, created_at, updated_at, color, account_id, revision |
| account_ai_features | account_id, feature, enabled, version, consent_by, consent_at, disclosure_version |
| account_email_attachment_parts | attachment_id, part, content |
| account_email_attachments | id, message_id, filename, content_type, size |
| account_email_connections | id, account_id, address, mailbox, status, challenge_hash, challenge_sent, forwarding_confirmation, checked_at, automated_at, created_at |
| account_email_messages | id, thread_id, dedup_key, subject, body_text, created_at |
| account_email_reads | thread_id, staff_id, last_message_id |
| account_email_threads | id, connection_id, customer_email, customer_name, status, revision, subject, last_message_at |
| account_handover_decisions | id, handover_id, from_friend_id, to_friend_id, decision, bucket, note, decided_by, decided_at |
| account_handover_moves | handover_id, friend_id, from_account_id, to_account_id, tenant_id, moved_at |
| account_handovers | id, from_account_id, to_account_id, code, code_expires_at, status, provider_match, source_friend_total, auto_count, review_count, unmatched_count, lookalike_count, moved_count, failed_count, failure_reason, created_by, created_at, linked_at, previewed_at, resolved_at, executed_at, completed_at, declared_friend_total, rolled_back_at, rolled_back_by, rollback_note, confirmation_revision |
| account_health_logs | id, line_account_id, error_code, error_count, check_period, risk_level, created_at |
| account_migrations | id, from_account_id, to_account_id, status, migrated_count, total_count, created_at, completed_at |
| account_pool_switch_events | id, pool_id, line_account_id, direction, reason, actor, created_at |
| account_settings | id, line_account_id, key, value, created_at, updated_at, confirmation_revision |
| account_skipped_deliveries | id, line_account_id, kind, ref_id, title, reason, skipped_at |
| account_style_preferences | line_account_id, style, answers_json, cards_json, metrics_json |
| account_styles | line_account_id, style, answers_json, cards_json, selected_at, settings_json, version, updated_at, updated_by, selection_mode, metrics_json, first_selected_at, first_starter_at |
| action_score_rule_sets | id, line_account_id, status, current_draft_version_id, current_published_version_id, created_by, created_at, updated_at |
| action_score_rule_versions | id, rule_set_id, version_number, status, rules_json, min_score, max_score, normal_min, high_min, created_by, created_at, published_by, published_at |
| ad_conversion_event_accounts | conversion_event_id, line_account_id, platform_ids_json |
| ad_conversion_logs | id, ad_platform_id, friend_id, conversion_point_id, event_name, click_id, click_id_type, status, request_body, response_body, error_message, created_at, line_account_id, idempotency_key, lease_token, provider_event_id |
| ad_conversion_outbox | id, ad_platform_id, friend_id, line_account_id, event_name, event_value, currency, amount_in_minor_unit, idempotency_key, status, attempt_count, next_attempt_at, lease_token, provider_event_id, last_error, created_at, updated_at, ref_tracking_id, click_id, click_id_type, click_recorded_at, click_expires_at, click_consent_at, click_context_json, selection_reason, is_retryable |
| ad_cost_entries | id, line_account_id, ad_platform_id, entry_route_id, source_label, day, amount_minor, currency, source, imported_at, created_by, created_at, updated_at, cancelled_at, cancel_reason |
| ad_cost_import_runs | id, ad_platform_id, day, status, error_message, created_at |
| ad_event_mapping_dispatches | conversion_event_id, ad_platform_id, line_account_id, snapshot_json, completed, created_at |
| ad_event_mappings | conversion_point_id, line_account_id, provider, mode, event_name, google_action_id, version, updated_at |
| ad_platforms | id, name, display_name, config, is_active, created_at, updated_at, line_account_id, config_encrypted, verified_at |
| admin_sessions | token_hash, staff_id, expires_at, created_at, selected_restaurant_store_id, user_agent, ip_prefix, step_up_at, device_hash, unfamiliar_at |
| admin_two_factor_challenges | token_hash, staff_id, expires_at, attempts, created_at, purpose, remember |
| admin_users | id, email, password_hash, created_at, two_factor_enabled |
| affiliate_adjustments | id, organization_id, line_account_id, affiliate_id, source_entry_id, applied_settlement_id, amount_minor, currency, reason_type, reason, actor_id, status, idempotency_key, applied_at, created_at |
| affiliate_attribution_decisions | id, conversion_event_id, friend_id, conversion_point_id, affiliate_id, ref_code, offer_id, offer_version_id, reason, window_days, candidates_json, created_at |
| affiliate_bank_profiles | affiliate_id, organization_id, line_account_id, bank_code, bank_name, branch_code, branch_name, account_type, account_number_encrypted, account_last4, account_holder_name, account_fingerprint, version, last_idempotency_key, last_request_fingerprint, created_at, updated_at |
| affiliate_clicks | id, affiliate_id, url, ip_address, created_at |
| affiliate_links | id, affiliate_id, ref_code, label, line_account_id, offer_id, is_active, created_at, click_count, operation_id |
| affiliate_offer_versions | id, offer_id, version_number, reward_amount, reward_miles, window_days, cap_total, cap_monthly_per_affiliate, reception_from, reception_to, effective_from, created_by_staff_id, idempotency_key, created_at |
| affiliate_offers | id, name, description, reward_amount, reward_miles, mileage_program_id, line_account_id, tag_id, scenario_id, is_active, created_at, operation_id, folder_id |
| affiliate_payout_batch_lines | affiliate_id_history, id, batch_id, settlement_line_id, affiliate_id, amount_minor, bank_code, bank_name, branch_code, branch_name, account_type, account_number_encrypted, account_last4, account_holder_name, created_at |
| affiliate_payout_batches | id, organization_id, line_account_id, settlement_id, total_amount_minor, currency, line_count, state, bank_format, file_checksum, created_by, approved_by, approved_at, exported_at, created_at, version, idempotency_key, request_fingerprint, export_object_key, export_expires_at, download_token_hash, export_idempotency_key, export_request_fingerprint |
| affiliate_payout_results | affiliate_id_history, id, batch_id, affiliate_id, settlement_line_id, paid_amount_minor, result, external_reference, imported_by, paid_at, imported_at |
| affiliate_reward_calculations | id, organization_id, line_account_id, affiliate_id, conversion_event_id, offer_id, formula, commission_rate_snapshot, base_amount_snapshot, fixed_reward_snapshot, offer_name_snapshot, amount_minor, currency, created_at |
| affiliate_reward_entries | id, organization_id, line_account_id, affiliate_id, conversion_event_id, offer_id, offer_version_id, reward_calculation_id, entry_type, amount_minor, currency, status, approved_at, payable_at, idempotency_key, created_at |
| affiliate_settlement_lines | adjustment_id_history, entry_id_history, affiliate_id_history, id, settlement_id, affiliate_id, entry_id, adjustment_id, amount_minor, status, created_at |
| affiliate_settlements | affiliate_id_history, id, organization_id, line_account_id, affiliate_id, period_from, period_to, timezone, currency, total_amount_minor, state, closed_by, version, idempotency_key, closed_at, created_at, request_fingerprint |
| affiliate_statements | affiliate_id_history, id, organization_id, line_account_id, affiliate_id, settlement_id, total_amount_minor, status, version, pdf_object_key, generated_by, expires_at, created_at, idempotency_key, request_fingerprint, snapshot_json, file_checksum |
| affiliates | id, name, code, commission_rate, is_active, friend_id, created_at, email, hold_days, payout_cycle, notify_on_conversion, tenant_id, line_account_id, lifecycle_status, archived_at, operation_id, reward_mode, folder_id |
| ai_answer_logs | id, account_id, chat_id, friend_id, question_text, action, handoff_reason, qa_entry_id, qa_version, answer_snapshot_json, after_note, created_at |
| ai_loop_slack_reports | work_key, slack_ts, revision, claim_token, claim_expires_at, updated_at |
| ai_request_claims | chat_id, kind, claim_id, expires_at |
| ai_settings | account_id, mode, confidence_threshold, handoff_message, handoff_message_enabled, monthly_limit_drafts, monthly_limit_answers, updated_by, version |
| ai_usage_counters | account_id, month, calls |
| analytics_cross_run_members | run_id, line_account_id, lease_generation, row_key, col_key, friend_id |
| analytics_cross_runs | id, line_account_id, query_json, state, result_json, error_code, period_from, period_to, time_zone, data_cutoff_at, created_by, created_at, started_at, completed_at, lease_generation, result_generation |
| analytics_daily_metrics | line_account_id, metric_date, metric_key, dimension_key, dimension_value, numerator, denominator, value, state, data_cutoff_at, updated_at |
| analytics_event_coverage | line_account_id, event_type, available_from, state, reason, updated_at |
| analytics_events | id, line_account_id, friend_id, visitor_key, event_type, source_kind, source_id, occurred_at, dimensions_json, numeric_value, currency, idempotency_key, created_at |
| analytics_export_jobs | id, line_account_id, target, params_json, status, row_count, byte_size, csv_text, created_by, created_by_name, created_at, started_at, finished_at, expires_at, failure_reason |
| analytics_funnel_run_members | run_id, line_account_id, friend_id, group_key, highest_step_order, state, started_at, last_reached_at, deadline_at |
| analytics_funnel_runs | id, line_account_id, funnel_id, funnel_version_id, cohort_from, cohort_to, time_zone, data_cutoff_at, state, result_json, created_by, created_at |
| analytics_funnel_versions | id, funnel_id, line_account_id, version_number, window_days, steps_json, segment_json, comparison_groups_json, created_by, created_at |
| analytics_projection_friend_stage | line_account_id, cycle_id, metric_date, event_type, friend_id |
| analytics_projection_metric_stage | line_account_id, cycle_id, metric_date, event_type, event_count, unique_friend_count |
| analytics_projection_progress | line_account_id, cycle_id, range_from, range_to, time_zone, data_cutoff_at, broad_from, broad_to, last_occurred_at, last_event_id, source_event_count, updated_at, phase |
| analytics_projection_scheduler_state | id, last_account_id, updated_at |
| analytics_reconciliation_runs | id, line_account_id, range_from, range_to, source_event_count, projected_count, mismatch_count, status, error_code, started_at, completed_at |
| analytics_report_runs | id, schedule_id, line_account_id, scheduled_for, period_from, period_to, time_zone, data_cutoff_at, state, result_json, delivery_results_json, error_code, started_at, completed_at |
| analytics_report_schedules | id, line_account_id, name, sections_json, saved_analysis_ids_json, cadence, weekday, month_day, send_time, time_zone, period_days, recipients_json, channels_json, alert_rules_json, status, is_one_time, next_run_at, created_by, created_at, updated_at |
| analytics_result_audience_members | audience_id, friend_id |
| analytics_result_audiences | id, line_account_id, source_kind, source_result_id, selection_key, member_count, expires_at, created_by, created_at |
| analytics_saved_analyses | id, line_account_id, name, kind, current_version_number, status, created_by, created_by_name, created_at, updated_at |
| analytics_saved_analysis_snapshots | id, saved_analysis_id, analysis_version_id, line_account_id, source_kind, source_result_id, period_from, period_to, time_zone, data_cutoff_at, state, result_json, created_by, created_at |
| analytics_saved_analysis_versions | id, saved_analysis_id, line_account_id, version_number, definition_json, created_by, created_at |
| analytics_url_exposure_queue | message_id, line_account_id, status, attempts, available_at, processing_started_at, processed_at, last_error, created_at, updated_at |
| analytics_url_exposures | line_account_id, message_id, friend_id, tracked_link_id, source_kind, source_id, audience_state, sent_at, created_at |
| auto_replies | id, keyword, match_type, response_type, response_content, template_id, line_account_id, is_active, created_at, actions_json, response_weekdays_json, response_holiday_rule, once_per_friend, keywords_json, respond_to_all, name, keyword_match_mode, active_from, active_until, cooldown_minutes, skip_when_operator_active, folder_id, display_order, priority, message_kinds_json, friend_conditions_json, lifecycle_status, current_draft_version_id, current_published_version_id, created_from_recipe_id, recipe_clone_run_id, stopped_at, stopped_by_staff_id, stop_reason, stop_idempotency_key, deleted_at, deleted_by_staff_id, confirmation_revision |
| auto_reply_action_runs | id, evaluation_id, action_stable_id, action_version, action_type, action_snapshot, idempotency_key, status, attempt_count, last_error_code, result_json, started_at, completed_at, created_at, updated_at |
| auto_reply_create_requests | id, line_account_id, operation, idempotency_key, request_fingerprint, auto_reply_id, version_id, response_json, created_at |
| auto_reply_deliveries | id, evaluation_id, friend_id, line_account_id, version_id, message_json, action_summary, due_at, status, completed_at, error_code, created_at |
| auto_reply_evaluation_details | id, evaluation_id, auto_reply_id, rule_version_id, evaluation_order, result, reason_codes_json, created_at |
| auto_reply_evaluations | id, incoming_event_id, incoming_message_log_id, line_account_id, friend_id, message_kind, normalized_text_hash, input_preview_masked, evaluated_at, completed_at, winning_auto_reply_id, winning_version_id, status, skip_reason, matched_keyword, reply_status, line_request_id, message_log_id, action_summary, error_code, duration_ms, created_at, updated_at |
| auto_reply_hits | id, auto_reply_id, friend_id, line_account_id, matched_keyword, hit_at |
| auto_reply_unmatched_settings | line_account_id, message, version, updated_by, updated_at |
| auto_reply_versions | id, auto_reply_id, version_number, line_account_id, definition_snapshot, status, published_at, published_by_staff_id, created_at, last_test_status, last_tested_at, last_tested_by_staff_id, publish_idempotency_key, updated_at |
| automation_definitions | id, line_account_id, name, description, status, priority, current_draft_version_id, current_published_version_id, legacy_automation_id, created_by, created_at, updated_at, archived_at, folder_id, confirmation_revision |
| automation_logs | id, automation_id, friend_id, event_data, actions_result, status, created_at |
| automation_run_daily_counts | line_account_id, automation_id, day, status, run_count, step_count, created_at, updated_at |
| automation_run_steps | id, automation_run_id, step_key, action_type, common_action_version_id, attempt_number, idempotency_key, status, input_json, output_json, error_code, error_message, retry_at, started_at, completed_at, created_at, lease_expires_at |
| automation_runs | id, line_account_id, automation_id, automation_version_id, friend_id, source_event_id, idempotency_key, status, current_step, resume_at, input_event_json, is_test, started_at, completed_at, created_at, lease_expires_at, execution_plan_json |
| automation_versions | id, automation_id, version_number, status, trigger_type, trigger_config, condition_config, action_config, created_by, created_at, published_at |
| automations | id, name, description, event_type, conditions, actions, is_active, priority, created_at, updated_at, line_account_id |
| banner_generations | id, tenant_id, project_id, status, mode, preset_key, aspect_ratio, api_size, quality, text_lines, main_color, sub_color, person_option, custom_prompt, free_prompt, final_prompt, engine, model_name, requested_count, done_count, failed_count, units_per_image, error_message, created_by, created_at, started_at, finished_at, reference_image_id, reference_mode, base_color, accent_color, reference_images, emphasis_lines, crop_gravity, stop_requested_at, ai_account_id |
| banner_image_deliveries | id, banner_image_id, line_account_id, media_id, delivered_by, created_at |
| banner_images | id, tenant_id, project_id, generation_id, media_id, sequence, source, parent_image_id, is_favorite, deleted_at, created_by, created_at, folder_id |
| banner_projects | id, tenant_id, name, description, is_favorite, archived_at, created_by, created_at, updated_at, folder_id |
| banner_usage_ledger | id, tenant_id, generation_id, units, reason, created_at |
| billing_events | id, type, tenant_id, summary, received_at |
| billing_invoices | id, tenant_id, stripe_customer_id, subscription_id, status, amount_paid, amount_due, amount_refunded, currency, interval, period_start, period_end, paid_at, hosted_invoice_url, raw_updated_at, synced_at, created_at |
| booking_addons | booking_id, addon_menu_id, duration_min, price_at_booking |
| booking_assignment_settings | scope_kind, scope_id, method, balance_period, resources_json, version, updated_at |
| booking_audit_logs | booking_id_history, id, booking_id, line_account_id, action, before_json, after_json, reason, actor_type, actor_id, actor_name, occurred_at, request_id, created_at, customer_redacted_at |
| booking_availability_exceptions | id, line_account_id, scope_kind, scope_id, date_from, date_to, kind, hours_json, reason, version, created_at, updated_at |
| booking_batch_assertions | id, ok |
| booking_business_hours | id, booking_settings_id, weekday, start_time, end_time, created_at, capacity |
| booking_calendar_busy_cache | line_account_id, staff_id, connection_id, calendar_id, time_min, time_max, busy_json, last_read_at |
| booking_calendar_read_health | line_account_id, staff_id, last_success_at, failed_since, error_code |
| booking_calendar_switch_audit | id, line_account_id, scope_id, actor_id, before_json, after_json, created_at |
| booking_calendar_switch_jobs | id, line_account_id, staff_id, booking_id, action, external_event_id, calendar_id, switch_scope, switch_version, status, attempts, error_code, created_at |
| booking_calendar_switches | line_account_id, scope_id, read_enabled, write_enabled, version, updated_by, updated_at, mutation_token |
| booking_cancellation_events | id, charge_id, actor_id, action, reason, created_at |
| booking_cancellation_options | account_id, card_required_for, charge_mode, version |
| booking_cancellation_policies | line_account_id, enabled, tiers_json, no_show_percent, charge_mode, version, updated_by, updated_at |
| booking_charges | id, booking_id, line_account_id, kind, amount, policy_snapshot_json, status, reason, actor_staff_id, stripe_payment_intent_id, idempotency_key, version, test_mode, created_at, updated_at |
| booking_customers | id, line_account_id, friend_id, display_name, phone_normalized_hash, phone_encrypted, phone_last4, email_encrypted, pet_name, created_at, updated_at |
| booking_deposit_rules | account_id, scope_id, rule_json, inherit, version, updated_by, updated_at |
| booking_entitlement_events | id, entitlement_id, line_account_id, action, reason, actor_type, actor_id, request_key, request_json, before_json, after_json, created_at |
| booking_entitlement_month_limits | entitlement_id, period_start, period_end, allowance |
| booking_entitlement_notices | id, line_account_id, friend_id, entitlement_id, plan_id, kind, dedupe_key, purpose, messages_json, scheduled_at, status, processed_at, test_mode |
| booking_entitlement_uses | booking_id, booking_id_history, entitlement_id, period_start, period_end, consumed_at, returned_at |
| booking_entitlements | id, line_account_id, friend_id, menu_id, kind, name, remaining, monthly_limit, valid_from, expires_at, status, version, created_at, updated_at, plan_id, source, billing_status, stripe_subscription_id, grace_until |
| booking_groups | id, line_account_id, friend_id, start_mode, version, created_at, idempotency_key, request_json |
| booking_idempotency_keys | key, line_account_id, friend_id, response_status, response_body, created_at, expires_at |
| booking_makeup_credits | id, line_account_id, friend_id, source_event_booking_id, source_event_id, entitlement_id, expires_at, status, used_event_booking_id, reason, granted_by, version, created_at, rule_snapshot_json, use_idempotency_key, use_request_json |
| booking_menu_resources | menu_id, resource_id, quantity, created_at |
| booking_monthly_active_slots | tenant_id, account_id, friend_id, class_kind, class_id, contract_id |
| booking_monthly_attempts | cycle_id, tenant_id, account_id, attempt_no, scheduled_at, payment_method_id, payment_method_version, request_key, state, error_code, started_at, finished_at, version |
| booking_monthly_contracts | id, tenant_id, account_id, friend_id, class_kind, class_id, plan_id, plan_version, name, amount, currency, monthly_limit, timezone, consent_version, consented_at, connected_account, connection_identity, customer_id, payment_method_id, payment_method_version, setup_session_id, setup_expires_at, state, stop_reason, stop_effective_at, service_state, service_reason, attention_episode_id, attention_started_at, request_key, request_json, test_mode, version, created_at, updated_at |
| booking_monthly_cycles | id, contract_id, tenant_id, account_id, connected_account, month_key, kind, due_at, period_start, service_start, service_end, amount, currency, invoice_id, invoice_status, auto_advance, state, first_failed_at, paid_at, version, test_mode, created_at, updated_at |
| booking_monthly_event_applications | source, connected_account, provider_event_id, receipt_id, payload_digest, contract_id, cycle_id, tenant_id, account_id, outcome, applied_at |
| booking_monthly_operations | id, contract_id, tenant_id, account_id, request_key, kind, actor_type, actor_id, expected_version, reason, request_json, response_json, state, created_at, updated_at |
| booking_monthly_rights | contract_id, cycle_id, tenant_id, account_id, month_key, entitlement_id, state, version, updated_at |
| booking_noshow_flag_events | id, line_account_id, friend_id, action, reason, staff_id, staff_name, created_at |
| booking_noshow_flags | line_account_id, friend_id, mode, updated_at |
| booking_noshow_thresholds | line_account_id, threshold, created_at, updated_at, enabled, window_months, no_payment_mode |
| booking_operation_runs | id, booking_id, line_account_id, kind, status, scheduled_at, completed_at, opened_at, result_json, error_code, idempotency_key, created_at, updated_at |
| booking_page_views | id, line_account_id, menu_id, friend_id, entry_point, viewed_at |
| booking_pass_billing_events | event_id, purchase_id, subscription_id, invoice_id, kind, period_start, period_end, occurred_at, request_json, result, test_mode |
| booking_pass_plans | id, line_account_id, kind, name, price, count, monthly_limit, valid_days, target_scope_json, allow_without_pass, status, version, created_by, created_at, idempotency_key, request_json, notify_remaining_one, notify_expiry_14_days, event_target_scope_json |
| booking_pass_purchases | id, account_id, friend_id, plan_id, amount, snapshot_json, request_key, checkout_id, status, entitlement_id, subscription_id, test_mode, created_at, paid_at |
| booking_payment_booking_links | id, payment_id, line_account_id, booking_id, reason, actor_id, actor_label, created_at |
| booking_payment_choices | booking_id, line_account_id, mode, provider, hold_minutes |
| booking_payment_configs | line_account_id, mode, provider, hold_minutes, created_at, updated_at |
| booking_payment_connections | line_account_id, provider, provider_account_id, test_mode, connected_at, disconnected_at, updated_at |
| booking_payment_event_replays | id, event_id, actor_id, occurred_at, source_version, result, error_code |
| booking_payment_events | id, line_account_id, provider, provider_event_id, payment_id, provider_payment_id, kind, outcome, amount, currency, receipt_url, received_at, result, attempts, repeat_count, version, lease_token, lease_until, applied_at, error_code, refunded_amount |
| booking_payment_menu_settings | menu_id, line_account_id, mode, provider, created_at, updated_at |
| booking_payment_methods | id, friend_id, line_account_id, setup_id, stripe_customer_id, stripe_payment_method_id, card_brand, card_last4, test_mode, status, idempotency_key, created_at |
| booking_payment_refunds | id, payment_id, line_account_id, idempotency_key, amount, requested_amount, reason, actor_id, actor_label, notify_line, notification_status, created_at |
| booking_payments | booking_id_history, id, line_account_id, booking_id, amount, currency, status, provider, provider_payment_id, idempotency_key, hold_until, paid_at, created_at, updated_at, refunded_at, receipt_url, refunded_amount, actor_label, action_reason, confirmation_revision, customer_redacted_at |
| booking_reminders | id, booking_id, kind, scheduled_at, sent_at, status, retry_count, last_error, retry_key, recipient_line_user_id, messages_json |
| booking_resource_consumptions | booking_id, line_account_id, resource_id, quantity, snapshot_source, created_at |
| booking_resources | id, line_account_id, name, resource_type, capacity, is_active, created_at, updated_at, version |
| booking_routing_staff_groups | id, line_account_id, name, staff_ids_json, version |
| booking_series | id, line_account_id, friend_id, menu_id, staff_policy, rule_json, created_by, status, version, created_at, idempotency_key, request_json |
| booking_settings | id, line_account_id, timezone, booking_window_days, cutoff_minutes_before, cancel_deadline_minutes_before, max_active_bookings_per_friend, approval_mode, hold_minutes, slot_granularity_minutes, version, created_at, updated_at, business_hours_configured, reminder_day_before_time, reminder_hours_before, liff_date_view, waitlist_hold_minutes, store_photo_media_id, store_photo_interior_media_id, store_photo_waiting_media_id, store_photo_order_json |
| booking_stripe_connect_states | line_account_id, state_hash, staff_id, session_hash, status, expires_at, updated_at |
| booking_sync_notice_outbox | id, notice_id, generation, retry_key, sent_at, lease_until, lease_token |
| booking_sync_notice_queue | line_account_id, generation, updated_at |
| booking_sync_notices | id, line_account_id, notice_key, staff_id, target_date, kind, status, booking_id, booking_count, daily_limit, message, generation, created_at, updated_at |
| booking_sync_rules | line_account_id, auto_assign, notify_conflicts, notify_calendar_disconnected, notify_daily_limit, daily_limit, near_limit_remaining, version, updated_at |
| booking_visit_marks | id, booking_id, line_account_id, kind, late_minutes, marked_by_staff_id, marked_by_name, marked_at, created_at |
| booking_waitlist | id, line_account_id, staff_id, menu_id, starts_at, friend_id, booking_customer_id, identity_key, status, hold_minutes, invited_at, hold_expires_at, notified_at, created_at, ends_at, block_ends_at, capacity_windows_json, finish_reason, notification_retry_key, notification_claim_until, last_processed_at, updated_at |
| booking_waitlist_resources | waitlist_id, resource_id, quantity |
| bookings | id, line_account_id, friend_id, booking_customer_id, staff_id, menu_id, starts_at, ends_at, block_ends_at, status, customer_note, internal_note, price_at_booking, requested_at, decided_at, decided_by_staff_id, external_event_id, external_calendar_id, source, created_by_staff_id, updated_by_staff_id, lock_version, notification_policy_snapshot, cancelled_at, completed_at, created_at, updated_at, menu_version_number, menu_snapshot_json, cancel_claim_id, waitlist_entry_id, meeting_mode, meeting_url, meeting_location, consultation_outcome, outcome_recorded_at, outcome_recorded_by, cancellation_reason, designation, entry_point, policy_snapshot_json, meeting_url_source, nominated, nomination_fee_at_booking, series_id, series_index, routing_rule_index, routing_form_version_id, group_id, person_label, group_index, deposit_snapshot_json, booking_payment_method_id, confirmation_revision |
| broadcast_ab_live_recipients | broadcast_id, friend_id, variant_key, state, sent_at, attempt_count |
| broadcast_ab_live_tests | broadcast_id, test_ratio_pct, metric, decide_after_minutes, undecided_policy, status, winner, started_at, decide_at, decided_at, decided_by, remainder_scheduled_at, remainder_sent_at, stats_json, version, start_key, start_request_json, start_result_json, choice_key, choice_value, created_at |
| broadcast_ab_recipients | broadcast_id, friend_id, variant_key, state, sent_at, test_mode |
| broadcast_ab_tests | broadcast_id, test_ratio_pct, metric, decide_after_minutes, undecided_policy, status, winner, decided_at, decided_by, remainder_scheduled_at, remainder_sent_at, stats_json, started_at, decide_at, version, test_mode, choice_key, choice_value, start_key, start_request_json, start_result_json |
| broadcast_after_action_runs | id, broadcast_id, friend_id, common_action_version_id, action_id, status, attempt_count, max_attempts, error_code, created_at, updated_at |
| broadcast_approval_events | id, broadcast_id, actor_staff_id, action, reason, created_at |
| broadcast_asset_folders | id, line_account_id, name, display_order, created_at, updated_at |
| broadcast_asset_publish_keys | asset_id, idempotency_key, published_version, draft_revision, draft_fingerprint, payload_json, created_at |
| broadcast_asset_versions | id, asset_id, version_number, payload_json, created_by_staff_id, created_at |
| broadcast_execution_contexts | broadcast_id, account_id, purpose, execution_mode, created_via, created_by, mcp_connection_id, request_key, request_fingerprint, state, execution_key, execution_request_json, confirmed_count, completed_at |
| broadcast_insights | id, broadcast_id, delivered, unique_impression, unique_click, unique_media_played, open_rate, click_rate, raw_response, status, retry_count, fetched_at, created_at |
| broadcast_lifecycle_events | id, broadcast_id, actor_staff_id, action, reason, detail_json, created_at |
| broadcast_media_upload_sessions | id, line_account_id, created_by, r2_key, public_key, filename, mime_type, expected_size, expires_at, completed_at, created_at |
| broadcast_message_assets | id, line_account_id, kind, name, payload_json, created_at, updated_at, folder_id, published_version, published_at, draft_payload_json, draft_revision, coupon_stopped_at |
| broadcast_saved_views | id, line_account_id, name, filters_json, sort_key, page_size, created_by, created_at, updated_at, version |
| broadcast_tracked_links | broadcast_id, tracked_link_id, label, created_at |
| broadcast_variants | id, broadcast_id, variant_key, messages_json, version, created_at |
| broadcasts | id, title, message_type, message_content, target_type, target_tag_id, status, scheduled_at, sent_at, total_count, success_count, created_at, line_account_id, alt_text, line_request_id, aggregation_unit, batch_offset, segment_conditions, account_ids, dedup_priority, failed_account_ids, dedup_progress, batch_lock_at, track_links, message_bubbles_json, stealth_spread_minutes, folder_id, measure_opens, internal_memo, draft_step, draft_payload_json, message_options_json, after_action_version_id, lock_version, stopped_at, stopped_by, send_attempt_no, common_var_snapshot, common_var_snapshot_at, approval_status, approval_requested_by_staff_id, approval_requested_at, approval_approver_staff_id, approval_note, approval_decided_by_staff_id, approval_decided_at, approval_reject_reason, approval_confirmed_count, hq_run_id |
| calendar_bookings | id, connection_id, friend_id, event_id, title, start_at, end_at, status, metadata, created_at, updated_at |
| carousel_taps | id, template_id, column_index, action_index, action_label, friend_id, line_account_id, tapped_at |
| chats | id, friend_id, operator_id, status, notes, last_message_at, created_at, updated_at, line_account_id, first_replied_at, last_incoming_at, revision, last_customer_message_at, last_operator_message_at, next_response_due_at, assigned_by, pending_since, sla_due_at, first_response_at, sla_notified_stage, assignment_token, assigned_at, assignee_staff_id |
| codex_cloud_tasks | slack_event_id, team_id, channel_id, message_ts, thread_ts, requester_user_id, status, official_task_url, fallback_run_id, fallback_conversation_url, detected_at, updated_at |
| common_action_binding_migration_events | id, line_account_id, common_action_id, binding_id, from_action_version_id, to_action_version_id, actor_id, created_at |
| common_action_bindings | id, line_account_id, common_action_id, common_action_version_id, consumer_type, consumer_id, consumer_path, created_by, created_at, updated_at, confirmation_revision |
| common_action_versions | id, common_action_id, version_number, status, action_config, created_by, created_at, published_at, draft_revision |
| common_actions | id, line_account_id, name, description, status, current_draft_version_id, current_published_version_id, created_by, created_at, updated_at, archived_at, client_request_key, folder_id |
| common_var_export_jobs | id, line_account_id, filter_json, status, total_count, processed_count, row_count, byte_size, csv_text, created_by, created_by_name, created_at, started_at, finished_at, expires_at, failure_reason |
| common_var_replacement_runs | id, line_account_id, source_common_var_id, replacement_common_var_id, source_version, expected_usage_count, replaced_usage_count, actor_id, status, created_at |
| common_var_resolution_failures | id, line_account_id, source_kind, source_id, var_key, reason, retryable, execution_at, created_at |
| common_var_schedules | id, var_id, effective_from, value, applied_at |
| common_var_versions | id, common_var_id, version_no, name, value, memo, change_reason, actor_id, created_at |
| common_vars | id, folder_id, name, var_key, type, value, created_at, updated_at, line_account_id, memo, version, updated_by, archived_at, replacement_run_id, valid_from, valid_until, fallback_value, expiry_behavior, status, stopped_at, expiry_notice_14_at, expiry_notice_3_at |
| conversion_anonymous_days | conversion_point_id, day, anonymous_count, updated_at |
| conversion_definition_operations | id, conversion_point_id, action, replacement_id, affected_usages, reason, performed_by, created_at |
| conversion_definition_revisions | id, conversion_point_id, from_version, to_version, before_config_json, after_config_json, affected_usages, reason, performed_by, created_at |
| conversion_definition_usages | id, conversion_point_id, definition_version, line_account_id, ref_kind, ref_id, ref_version_id, created_by, created_at, updated_at |
| conversion_event_dedup_claims | conversion_point_id, friend_id, mode, window_days, last_event_id, last_at, updated_at |
| conversion_event_reversals | id, conversion_event_id, kind, reason, actor_id, actor_name, created_at |
| conversion_events | id, conversion_point_id, friend_id, user_id, affiliate_code, metadata, affiliate_id, attributed_ref_code, approval_status, approved_at, point_name_snapshot, event_type_snapshot, value_snapshot, idempotency_key, created_at, point_version_snapshot, tenant_id, approval_amount_minor, approval_formula, approval_commission_rate, approval_base_amount, approval_fixed_reward, approval_reward_miles, approval_notified_generation, approval_revision |
| conversion_ingestion_events | id, conversion_point_id, result, reason, source_event_id, friend_id, payload_shape_json, signature_sha256, created_at, is_test |
| conversion_points | id, name, event_type, value, created_at, status, stopped_at, updated_at, measure_method, target_url, count_repeat, attribution_days, line_account_id, version, source_config_json, deduplication_mode, deduplication_window_days, value_mode, reversal_policy, tenant_id, ingest_secret_encrypted, ingest_disabled_at, count_anonymous, folder_id |
| coupon_receipts | id, line_account_id, asset_id, friend_id, source, asset_name, payload_snapshot, created_at, received_at |
| coupon_redemptions | id, asset_id, friend_id, line_account_id, incoming_event_id, used_at, use_number, payload_snapshot, entry_route_coupon_receipt_id, revoked_at, revoked_by, coupon_receipt_id |
| customer_activity_daily | account_id, friend_id, basis, activity_count, amount, last_activity_at, r_bucket, f_bucket, m_bucket, computed_at |
| customer_activity_runs | account_id, computed_at, last_attempt_at, status |
| customer_notification_definitions | id, line_account_id, key, name, category, source_event_type, status, current_version_id, draft_config_json, transactional_only, version, created_by, updated_by, created_at, updated_at |
| customer_notification_versions | id, definition_id, version_number, config_json, line_template_json, aggregation_rule, email_fallback_policy, published_by, published_at |
| dashboard_default_preferences | line_account_id, version, cards, updated_by, created_at, updated_at |
| dashboard_preferences | staff_id, line_account_id, version, cards, created_at, updated_at |
| ec_action_execution_attempts | id, action_execution_id, attempt_number, trigger_kind, from_status, to_status, requested_by, idempotency_key, request_fingerprint, error_code, error_message_safe, created_at |
| ec_action_executions | id, event_id, line_account_id, action_type, rule_version, idempotency_key, status, attempt_count, max_attempts, error_code, error_message_safe, last_attempted_at, next_retry_at, version, created_at, updated_at |
| ec_auto_line_attribution_events | id, account_id, send_id, friend_id, kind, external_event_id, order_id, amount, occurred_at, test_mode, request_json |
| ec_auto_line_cap_reservations | id, tenant_id, user_id, account_id, friend_id, candidate_id, mode, canonical_product_id, source_product_id, day_jst, reserved_at, state, release_actor, release_reason, released_at |
| ec_auto_line_product_identities | tenant_id, account_id, product_id, canonical_product_id, evidence_ref, verified_at, revoked_at |
| ec_auto_line_rule_events | account_id, request_key, kind, actor_id, impersonation_id, reason, request_json, response_json, created_at |
| ec_auto_line_rules | account_id, kind, enabled, wait_minutes, messages_json, version, test_mode, updated_by |
| ec_auto_line_sends | id, account_id, rule_kind, friend_id, product_id, trigger_event_id, scheduled_at, original_due_at, messages_snapshot_json, status, sent_at, test_mode, claim_token |
| ec_behavior_events | id, account_id, friend_id, ec_customer_id, type, product_id, product_snapshot_json, occurred_at, received_at, dedupe_key |
| ec_connectors | id, line_account_id, provider, shop_domain, status, inbound_secret_encrypted, inbound_secret_last4, secret_updated_at, event_types_json, identity_rules_json, version, created_at, updated_at |
| ec_events | id, source, external_event_id, event_type, line_account_id, customer_id, line_user_id, friend_id, payload, status, error_message, received_at, processed_at, updated_at, identity_recovery_mode |
| ec_identity_links | id, tenant_id, candidate_id, source_key, shop_key, external_customer_id, line_account_id, friend_id, linked_by, linked_at, unlinked_by, unlinked_at, unlink_reason |
| ec_notification_account_settings | line_account_id, event_type, is_enabled, title_override, intro_text, outro_text, button_label, button_url, image_url, created_at, updated_at |
| ec_notification_settings | event_type, is_enabled, title_override, created_at, updated_at, intro_text, outro_text, category, button_label, button_url, image_url, display_order |
| ec_order_lines | id, order_id, line_index, external_product_id, product_name, quantity, unit_amount_minor, line_amount_minor, product_url, created_at |
| ec_orders | id, line_account_id, source_key, external_order_id, customer_id, friend_id, order_number, normalized_status, provider_status, currency, total_amount_minor, refunded_amount_minor, ordered_at, detail_url, last_event_id, version, created_at, updated_at |
| ec_v6_dispatches | event_id, subscriber, status, attempt_count, last_error, idempotency_key, updated_at |
| engagement_events | id, program_id, idempotency_key, event_type, source, source_event_id, actor_user_id, actor_friend_id, subject_user_id, subject_friend_id, identity_provider, identity_subject, metadata, occurred_at, created_at |
| entry_route_coupon_receipts | id, entry_route_id, asset_id, friend_id, line_account_id, status, asset_name, payload_snapshot, created_at, received_at |
| entry_route_genres | id, name, created_at, updated_at |
| entry_route_stop_suppressions | id, line_account_id, line_user_id, friend_id, ref_code, source, occurred_at, expires_at, created_at |
| entry_routes | id, ref_code, name, tag_id, scenario_id, redirect_url, is_active, created_at, updated_at, pool_id, intro_template_id, run_account_friend_add_scenarios, genre, tenant_id, line_account_id, stopped_at, stopped_reason, coupon_asset_id, coupon_enabled, coupon_audience |
| error_messages | code, message, next_action_kind, next_action_target, source, version, created_at, updated_at |
| event_booking_entitlement_uses | event_booking_id, event_booking_id_history, line_account_id, event_id, slot_id, starts_at, entitlement_id, period_start, period_end, consumed_at, returned_at, makeup_credit_id, operation_key, version, created_at, updated_at |
| event_booking_idempotency_keys | key, line_account_id, friend_id, response_status, response_body, created_at, expires_at |
| event_booking_reminders | id, booking_id, kind, scheduled_at, sent_at, status, retry_count, last_error, booking_version |
| event_booking_transition_runs | id, line_account_id, event_id, booking_id, booking_id_history, expected_booking_version, booking_version, event_version, operation_key, action, status, input_snapshot, steps_json, before_json, after_json, created_at, updated_at |
| event_bookings | id, line_account_id, event_id, slot_id, friend_id, status, customer_note, internal_note, requested_at, decided_at, decided_by_staff_id, cancelled_at, cancelled_by, created_at, updated_at, identity_key, party_size, answer_snapshot_json, first_participation, first_participation_attended_count, first_participation_checked_at, event_version_id, event_snapshot_json, approval_expires_at, participation_mode, absence_reported_at, lock_version, confirmation_revision |
| event_change_logs | id, line_account_id, event_id, slot_id, actor_id, actor_role, action, reason, before_json, after_json, affected_confirmed, affected_waiting, affected_reminders, notify_planned, notify_sent, idempotency_key, created_at |
| event_occurrence_applicant_snapshots | id, line_account_id, occurrence_id, staff_id, payload_json, expires_at, created_at |
| event_payment_settings | event_id, line_account_id, mode, unit_price, version, updated_by, updated_at |
| event_slots | id, event_id, starts_at, ends_at, capacity, is_active, sort_order, deleted_at, created_at, updated_at, version, client_key, instructor_id, classroom_capacity, online_capacity |
| event_versions | id, event_id, line_account_id, version_number, snapshot_json, approval_deadline_hours, published_at, created_at |
| event_waitlist | id, line_account_id, event_id, slot_id, friend_id, identity_key, status, party_size, answer_snapshot_json, first_participation, first_participation_attended_count, first_participation_checked_at, offered_at, offer_expires_at, offer_token_hash, notified_at, version, created_at, updated_at, event_version_id, event_snapshot_json, sort_order, participation_mode |
| event_waitlist_promotion_jobs | id, line_account_id, event_id, slot_id, source_key, status, attempts, available_at, last_error, created_at, updated_at, completed_at |
| events | id, line_account_id, name, venue_name, venue_url, image_url, description, description_centered, max_bookings_per_friend, requires_approval, cancel_deadline_hours_before, reminder_day_before_enabled, reminder_hours_before, is_published, folder_id, sort_order, deleted_at, created_at, updated_at, target_type, account_ids, dedup_priority, failed_account_ids, confirmation_message_extra, reminder_message_extra, og_title, og_description, og_image_url, visible_tag_id, waitlist_enabled, entry_cutoff_hours_before, version, current_published_version_id, version_write_token, approval_deadline_hours, questions_json, lifecycle_status, lifecycle_changed_at, lifecycle_change_reason, venue_address, is_trial, makeup_rule_json |
| field_migration_items | run_id, friend_id, source_value, converted_value, status, reason, migrated_at |
| field_migration_runs | id, tenant_id, line_account_id, source_field_id, target_field_id, source_version, target_version, preview_token_hash, preview_snapshot_hash, preview_expires_at, idempotency_key, status, usage_targets_json, total_count, convertible_count, review_count, invalid_count, processed_count, succeeded_count, failed_count, error_message, created_by, created_at, started_at, completed_at, rollback_deadline, updated_at |
| file_scan_configs | line_account_id, external_provider, external_endpoint_url, external_secret_ref, external_timeout_ms, max_bytes_override, max_pixels_override, stopped_notified_at, updated_by, updated_at, confirmation_revision |
| folders | id, kind, name, parent_id, display_order, created_at, updated_at, color, account_id, revision |
| form_accounts | form_id, line_account_id, created_at |
| form_capacity_claims | form_id, slot_key, submission_id, created_at |
| form_opens | id, form_id, friend_id, friend_name, opened_at, is_test |
| form_submission_files | id, line_account_id, form_id, form_version_id, block_id, friend_id, submission_id, file_kind, side, r2_key, filename, mime_type, size_bytes, scan_id, created_at, expires_at, deleted_at, deletion_reason |
| form_submissions | id, form_id, friend_id, data, created_at, destination_write_status, destination_write_attempted, destination_write_succeeded, destination_write_failed, destination_write_completed_at, form_version_id, is_test |
| form_submit_claims | tenant_id, line_account_id, form_id, friend_id, idempotency_key, request_hash, status, steps, webhook, submission_id, owner, version, lease_generation, effect_stats, created_at, updated_at, expires_at, step_completed_at_json |
| form_submit_outbox | tenant_id, line_account_id, form_id, friend_id, idempotency_key, kind, event_id, status, payload, created_at, updated_at |
| form_test_tokens | id, form_id, token_hash, created_by_staff_id, expires_at, created_at |
| form_versions | id, form_id, version_number, source_content_revision, name, description, fields, layout, on_submit_tag_id, on_submit_scenario_id, on_submit_message_type, on_submit_message_content, on_submit_webhook_url, on_submit_webhook_headers, on_submit_webhook_fail_message, save_to_metadata, og_title, og_description, og_image_url, status, published_at, created_at |
| forms | id, name, description, fields, on_submit_tag_id, on_submit_scenario_id, save_to_metadata, is_active, submit_count, created_at, updated_at, on_submit_message_type, on_submit_message_content, on_submit_webhook_url, on_submit_webhook_headers, on_submit_webhook_fail_message, og_title, og_description, og_image_url, layout, status, archived_at, revision, content_revision, current_published_version_id, folder_id |
| friend_add_action_runs | id, event_id, action_stable_id, idempotency_key, status, attempt_count, next_retry_at, last_error_code, created_at, updated_at, action_type, action_snapshot, started_at, completed_at |
| friend_add_attribution_candidates | id, line_account_id, friend_id, ref_code, entry_route_id, source, status, occurred_at, consumed_by_event_id, expires_at, created_at |
| friend_add_events | id, line_account_id, friend_id, webhook_event_id, friend_kind, is_unblocked_hint, attribution_status, ref_code, entry_route_id, candidate_id, routing_rule_id, routing_status, occurred_at, processed_at, created_at, winning_rule_version_id, error_code, scenario_enrollment_id, delivery_count, first_delivery_sent_at, action_base_status, action_base_error_code |
| friend_add_routing_versions | id, line_account_id, version_number, definition_snapshot, status, last_test_status, last_tested_at, last_tested_by_staff_id, published_at, published_by_staff_id, publish_idempotency_key, created_at, updated_at |
| friend_add_rule_folders | id, line_account_id, name, create_idempotency_key, created_by_staff_id, created_at, updated_at, color |
| friend_add_rule_versions | id, rule_id, version_number, definition_snapshot, status, last_test_status, last_tested_at, last_tested_by_staff_id, draft_save_idempotency_key, published_at, published_by_staff_id, publish_idempotency_key, created_at, updated_at |
| friend_add_rules | id, line_account_id, friend_kind, name, folder_name, priority, is_unknown_route_fallback, status, current_version_id, create_idempotency_key, archived_at, created_at, updated_at, lock_version, stop_idempotency_key, stopped_at, stopped_by_staff_id, created_from_recipe_id, recipe_clone_run_id, folder_id |
| friend_add_send_claims | line_account_id, friend_id, event_id, generation, claimed_at, dispatched_at |
| friend_bulk_message_approval_events | id, run_id, actor_staff_id, action, created_at |
| friend_bulk_message_approvals | run_id, status, recipient_count, threshold, requested_by, requested_at, decided_by, decided_at, confirmed_count |
| friend_bulk_run_items | id, run_id, friend_id, line_account_id, ordinal, status, attempt_count, idempotency_key, before_json, after_json, error_code, error_message, retry_at, lease_expires_at, started_at, completed_at, updated_at |
| friend_bulk_runs | id, tenant_id, created_by, selection_json, operation_json, execution_plan_json, status, target_count, excluded_count, success_count, skipped_count, temporary_failure_count, permanent_failure_count, reversible, idempotency_key, scheduled_at, undo_of_run_id, error_message, created_at, started_at, completed_at, updated_at |
| friend_daily_snapshots | date, line_account_id, active, total, blocked_by_them, hidden_by_us, added, blocked, created_at, updated_at |
| friend_delivery_consent_events | id, line_account_id, friend_id, purpose, operation, before_json, after_json, created_at |
| friend_delivery_consents | line_account_id, friend_id, purpose, state, reason, source, updated_by, updated_at, version |
| friend_export_jobs | id, line_account_id, filter_json, columns_json, encoding, status, row_count, created_by, created_by_name, created_at, expires_at, failure_reason |
| friend_field_create_requests | id, line_account_id, idempotency_key, request_fingerprint, field_id, response_json, created_at |
| friend_field_reminder_scan_states | reminder_id, cursor, updated_at |
| friend_field_scopes | field_id, tenant_id, line_account_id, created_at |
| friend_field_values | friend_id, field_id, value, updated_by, updated_at, value_text, value_number, value_date, value_datetime, value_json, media_id, source_type, source_id, version |
| friend_fields | id, folder_id, name, field_key, type, options_json, default_value, source, ec_field_path, ec_is_master, is_personal, is_starred, display_order, created_at, updated_at, status, version, type_v6, type_v8 |
| friend_fixed_fields | fixed_key, field_id |
| friend_identity_links | id, tenant_id, candidate_id, user_id, friend_id, link_method, evidence_snapshot_json, confidence_score, linked_by, linked_at, unlinked_by, unlinked_at, unlink_reason |
| friend_import_jobs | id, line_account_id, source_filename, source_checksum, rows_json, result_json, status, total_count, add_count, update_count, unchanged_count, conflict_count, error_count, created_by, created_by_name, created_at, executed_at, failure_reason |
| friend_reminder_deliveries | id, friend_reminder_id, reminder_step_id, delivered_at |
| friend_reminders | id, friend_id, reminder_id, target_date, status, created_at, updated_at, reminder_version_id, source_kind, source_id, source_event_id, timezone, cancel_reason, completed_at, lock_version, template_version_snapshot |
| friend_scenario_op_keys | op_idempotency_key, friend_scenario_id, op, response_json, created_at, request_fingerprint |
| friend_scenarios | id, friend_id, scenario_id, current_step_order, status, started_at, next_delivery_at, updated_at, previous_scenario_id, published_version_id, pause_reason, confirmation_revision |
| friend_scores | id, friend_id, scoring_rule_id, score_change, reason, created_at, line_account_id, event_type, source, source_event_id, subject_key, frequency_key, rule_key, rule_version_id, idempotency_key, operation, score_before, score_after, occurred_at, executed_by_staff_id, executed_by_staff_name |
| friend_tag_side_effect_runs | friend_id, tag_id, step_key, assigned_at, status, attempt_count, last_error, last_attempt_at, created_at, updated_at |
| friend_tags | friend_id, tag_id, assigned_at |
| friends | id, line_user_id, display_name, picture_url, status_message, is_following, user_id, ig_igsid, score, last_ref_code, last_ref_at, first_followed_at, current_follow_started_at, last_followed_at, last_unfollowed_at, unfollow_count, created_at, updated_at, ref_code, metadata, line_account_id, first_tracked_link_id, support_mark_id, is_hidden, real_name, system_display_name, private_memo, photo_watch_required, member_number, line_platform_user_id |
| funnel_steps | id, funnel_id, step_order, label, kind, match_json |
| funnels | id, name, segment_json, window_days, created_at, line_account_id, status, confirmation_revision |
| google_calendar_connections | id, calendar_id, line_account_id, staff_id, access_token, refresh_token, api_key, auth_type, is_active, last_verified_at, last_error, created_at, updated_at |
| google_sheets_integrations | id, line_account_id, tenant_id, google_account_email, refresh_token_enc, status, spreadsheet_id, spreadsheet_title, sync_cursor_json, last_synced_at, last_sync_status, last_sync_error, consecutive_failures, connected_by_staff_id, connected_at, created_at, updated_at |
| google_sheets_oauth_states | state, line_account_id, staff_id, mode, code_verifier_enc, expires_at, used_at, created_at |
| google_sheets_sync_runs | id, integration_id, kind, data_type, status, rows_written, cursor_json, error, started_at, finished_at, created_at, run_date, spreadsheet_id |
| hq_banner_folders | id, tenant_id, kind, name, color, display_order, revision, archived_at, created_at, updated_at |
| hq_broadcast_audit | id, run_id, line_account_id, actor_id, action, created_at |
| hq_broadcast_folders | id, tenant_id, name, revision, archived_at, created_at, updated_at, color, display_order |
| hq_broadcast_runs | id, tenant_id, request_id, actor_id, input_json, status, version, scheduled_at, dispatch_token, created_at, updated_at, approval_json |
| hq_broadcast_saved_views | id, tenant_id, staff_id, scope, name, conditions_json, revision, created_at, updated_at, archived_at |
| hq_broadcast_targets | run_id, line_account_id, account_name, tag_id, excluded, broadcast_id, preflight_json |
| hq_form_test_tokens | id, tenant_id, template_id, template_version_id, token_hash, created_by_staff_id, expires_at, revoked_at, created_at |
| hq_media | id, tenant_id, media_id, folder_id, source, archived_at, created_by, created_at |
| hq_media_deliveries | hq_media_id, line_account_id, media_id, delivered_by, created_at |
| hq_media_groups | id, tenant_id, name, color, display_order, created_at, updated_at |
| hq_media_publications | id, tenant_id, media_id, r2_key, source_key, size_bytes, created_at, state |
| hq_media_readonly_copies | media_id |
| hq_media_storage_quotas | tenant_id, limit_bytes |
| hq_media_storage_reservations | id, tenant_id, r2_key, size_bytes, expires_at, last_error |
| hq_media_trash | hq_media_id, tenant_id, deleted_at, reason |
| hq_store_comparison_export_jobs | id, tenant_id, requested_by, request_key, filters_json, account_ids_json, status, csv_text, row_count, error_code, created_at, expires_at, completed_at |
| hq_store_daily_metrics | account_id, date, friends_added, friends_blocked, friends_at_start, broadcast_recipients, broadcast_clicks, bookings, visits, no_shows, first_response_median_minutes, first_response_count, state, computed_at |
| hq_store_response_samples | account_id, chat_id, pending_since, responded_at, minutes |
| hq_support_messages | id, request_id, author_kind, author_staff_id, author_name, body, attachment_keys, ai_assisted, delivered_via, created_at |
| hq_support_reply_drafts | request_id, body, ai_generated, generated_at, author_staff_id, updated_at, knowledge_references |
| hq_support_requests | id, tenant_id, staff_id, staff_name, staff_email, kind, subject, body, line_account_id, attachment_keys, status, notified_at, created_at, updated_at, ticket_no, stage, priority, channel, subject_auto, assignee_staff_id, first_replied_at, last_message_at, resolved_at, closed_at, knowledge_revision |
| hq_template_distribution_results | run_id, tenant_id, template_id, template_version_id, target_account_id, preflight_id, idempotency_fingerprint, snapshot_token, status, error_code, attempt_count, started_at, finished_at, created_name, target_asset_id |
| hq_template_distribution_runs | id, tenant_id, template_id, template_version_id, idempotency_fingerprint, status, created_by, created_at, finished_at |
| hq_template_folders | id, tenant_id, name, revision, archived_at, created_at, updated_at, color, display_order |
| hq_template_owned_r2_keys | run_id, tenant_id, target_account_id, object_key, owner_token, state, created_at, updated_at |
| hq_template_preflight_resolutions | preflight_id, tenant_id, template_id, template_version_id, target_account_id, idempotency_fingerprint, snapshot_token, source_id, item_kind, resolution_mode, target_id, alias_name, expected_revision, created_at, friend_attribute_mode |
| hq_template_preflights | id, tenant_id, template_id, template_version_id, target_account_id, distribution_mode, idempotency_fingerprint, snapshot_token, status, created_by, created_at, expires_at, text_override, initial_insert |
| hq_template_saved_views | id, tenant_id, owner_staff_id, name, filters_json, scope, revision, created_at, updated_at, archived_at |
| hq_template_versions | id, tenant_id, template_id, version, definition_json, content_hash, created_by, created_at |
| hq_templates | id, tenant_id, template_type, name, description, current_version_id, revision, created_by, created_at, updated_at, archived_at, folder_id, extended_type, friend_attribute_type, delivery_type, catalog_type |
| identity_candidate_decisions | id, candidate_id, candidate_version, from_status, to_status, actor_staff_id, actor_name, reason, evidence_fingerprint, impact_snapshot_json, reprocess_scope_json, decided_at |
| identity_candidates | id, tenant_id, kind, status, version, confidence_score, detector_version, left_subject_kind, left_subject_id, left_line_account_id, left_shop_key, left_snapshot_json, right_subject_kind, right_subject_id, right_line_account_id, right_shop_key, right_snapshot_json, source_key, external_customer_id, evidence_fingerprint, evidence_json, impact_json, detected_at, reviewed_by, reviewed_at, reason, created_at, updated_at |
| identity_events | id, tenant_id, user_id, candidate_id, event_type, summary, before_json, after_json, actor_staff_id, actor_name, occurred_at, correlation_id |
| imagemap_images | id, line_account_id, r2_key, created_at |
| impersonation_sessions | id, staff_id, tenant_id, mode, write_reason, pii_revealed, started_at, write_started_at, ended_at |
| inbox_assignment_logs | id, account_id, chat_id, staff_id, strategy, decided_at, mutation_token |
| inbox_assignment_settings | account_id, strategy, targets_json |
| inbox_conversation_events | id, channel, conversation_id, event_type, before_json, after_json, actor_staff_id, reason, correlation_id, created_at |
| inbox_notes | id, channel, conversation_id, body, created_by_staff_id, correction_of_note_id, invalidation_reason, created_at |
| inbox_reply_leases | channel, conversation_id, staff_id, acquired_at, expires_at, conversation_revision |
| inbox_routing_settings | account_id, strategy, sla_enabled, sla_first_response_minutes, sla_business_hours_only, notify_before_minutes, escalate_after_minutes, escalate_team_id, version, updated_by, updated_at, mutation_token |
| inbox_staff_reads | staff_id, channel, conversation_id, last_read_at, updated_at |
| incoming_webhook_receipts | webhook_id, signature_hash, source_event_id, status, lease_owner, lease_expires_at, attempt_count, completed_at, last_error_code, received_at, config_version, identity_match_json, action_refs_json, body_hash |
| incoming_webhook_steps | source_event_id, step_key, status, result_json |
| incoming_webhook_unmatched_events | id, webhook_id, line_account_id, source_event_id, kind, status, identity_attempts_json, masked_shape_json, candidate_friend_ids_json, resolved_friend_id, resolved_by, resolved_at, received_at, created_at, updated_at |
| incoming_webhooks | id, name, source_type, secret, line_account_id, is_active, created_at, updated_at, version, identity_match_json, action_refs_json, latest_masked_sample_json, latest_received_at, secret_encrypted, deleted_at, deleted_by_staff_id, secret_previous_encrypted, secret_rotated_at, folder_id, confirmation_revision |
| instagram_connections | id, line_account_id, page_id, instagram_id, page_name, username, page_token_encrypted, user_token_encrypted, expires_at, data_access_expires_at, profile_json, posts_json, refreshed_at, synced_at, connected_by, version, scopes, sort_order |
| instagram_inbox_reads | staff_id, line_account_id, sender_id, last_read_at |
| instagram_messages | id, line_account_id, instagram_id, sender_id, recipient_id, content, attachments_json, received_at, created_at, connection_id |
| instagram_oauth_states | state_hash, line_account_id, staff_id, phase, candidates_encrypted, expires_at, created_at, connection_id |
| instagram_outbound_messages | idempotency_key, line_account_id, instagram_id, sender_id, staff_id, content, status, meta_message_id, created_at, sent_at, resolved_by_staff_id, resolved_at, resolution_kind, resolution_evidence |
| instagram_sender_profiles | line_account_id, instagram_id, sender_id, username, name, picture_url, picture_fetched_at, last_failed_at, updated_at |
| integration_api_tokens | id, line_account_id, name, token_hash, token_prefix, scopes, created_by, last_used_at, revoked_at, revoked_by, rotated_from_id, created_at, updated_at |
| lesson_memberships | id, line_account_id, friend_id, plan_name, joined_at, ended_at, withdrawal_reason, expires_at, remaining_uses, updated_by, version, updated_at |
| line_account_connection_checks | id, line_account_id, check_kind, result, expected_url, registered_url, webhook_active, http_status, checked_by, checked_at, correlation_id, idempotency_key, account_revision |
| line_account_hq_admin_memberships | line_account_id, staff_id, created_at |
| line_account_tag_links | line_account_id, tag_id, tenant_id |
| line_account_tags | id, tenant_id, name, color, display_order, created_at, updated_at |
| line_accounts | id, channel_id, name, channel_access_token, channel_secret, channel_access_token_encrypted, channel_secret_encrypted, channel_access_token_updated_at, channel_secret_updated_at, login_channel_secret_updated_at, is_active, is_default, archived_at, archived_by, archived_reason, country, role, display_order, og_site_name, og_default_image_url, og_default_description, official_profile_url, created_at, updated_at, login_channel_id, login_channel_secret, liff_id, token_expires_at, friend_capacity, capacity_warn_at, icon_url, parent_line_account_id, tenant_id, timezone, provider_id, revision, line_display_name, line_picture_url, line_basic_id, line_profile_synced_at, inactive_reason, inactive_reason_detail, inactivated_at, login_channel_secret_encrypted, last_webhook_received_at, webhook_silence_exempt, folder_id, created_by_staff_id |
| line_message_unsends | line_message_account_key, line_message_id, source_user_id, unsent_at, created_at |
| line_senders | id, account_id, name, icon_media_id, icon_url, visibility, owner_staff_id, status, version, created_by, updated_at, idempotency_key, request_json |
| line_webhook_events | webhook_event_id, line_account_id, event_type, status, attempts, last_error, received_at, updated_at |
| link_clicks | id, tracked_link_id, friend_id, clicked_at |
| manual_link_check_history | id, link_key, status, http_status, error_code, checked_by, checked_at |
| manual_links | key, key_kind, name, url, status, last_checked_at, last_error, updated_by, updated_at, version, last_http_status |
| mcp_call_logs | id, connection_id, tool, account_id, kind, result, refused_reason, target_type, target_id, summary, at |
| mcp_connections | id, organization_id, name, level, account_ids_json, key_hash, key_prefix, previous_key_hash, previous_key_expires_at, expires_at, status, created_by, stopped_by, last_used_at, version, created_at |
| measurement_domain_rejections | site_id, host, rejected_count, last_seen_at |
| measurement_site_domains | site_id, host, created_at |
| measurement_sites | id, line_account_id, label, created_at, updated_at, stopped_at, stopped_reason, last_received_at |
| media | id, folder_id, kind, filename, mime_type, size_bytes, width, height, duration_ms, r2_key, public_url, uploaded_by, created_at, line_account_id, archived_at, archived_by, archive_reason, usage_expires_at, usage_consent_note, revision |
| media_upload_sessions | id, line_account_id, target_media_id, result_media_id, folder_id, filename, kind, expected_mime, expected_size, r2_key, status, failure_code, etag, expires_at, created_by, created_at, completed_at, width, height, duration_ms, page_count, codec |
| media_usages | media_id, ref_kind, ref_id, scanned_at |
| media_versions | id, media_id, version_no, r2_key, mime_type, size_bytes, width, height, duration_ms, page_count, codec, content_hash, etag, scan_status, scan_result, scanned_at, change_reason, uploaded_by, created_at, published_at |
| meet_callback_receipts | session_id, payload_hash, received_at |
| meet_consultation_notification_runs | id, consultation_id, schedule_revision, booking_id, booking_version, line_account_id, friend_id, recipient_id, starts_at, ends_at, meet_url, kind, scheduled_at, retry_key, status, retry_count, next_at, call_state, result_json, sent_at, last_error, created_at, updated_at |
| meet_consultation_reminders | id, consultation_id, kind, scheduled_at, status, retry_count, sent_at, last_error, created_at, updated_at |
| meet_consultations | id, external_event_id, friend_id, title, starts_at, ends_at, meet_url, status, created_at, updated_at, booking_id, booking_version, cancel_claim_id, staff_id, attendance, consultation_outcome, outcome_recorded_at, outcome_recorded_by, schedule_revision, confirmation_revision |
| member_rank_history | id, account_id, friend_id, from_tier_id, to_tier_id, reason, notified, at |
| member_rank_mutations | account_id, request_key, request_json, response_json |
| member_rank_notices | id, account_id, friend_id, change_key, kind, tier_id, purpose, messages_json, base_messages_json, scheduled_at, status, processed_at, test_mode |
| member_rank_programs | account_id, metric, window_months, status, version, activated_at, updated_at, initial_version, evaluation_token, notify_upgrade, notify_downgrade |
| member_rank_tiers | id, account_id, sort, name, threshold, mile_multiplier, tag_id, coupon_code, upgrade_message_json, downgrade_message_json, benefit_descriptions_json |
| member_ranks | account_id, friend_id, tier_id, since, downgrade_due_at |
| menu_versions | id, menu_id, version_number, name, category_label, description, duration_minutes, buffer_after_minutes, base_price, price_mode, sort_order, is_active, rules_json, created_by_staff_id, created_at, folder_id, folder_name |
| menus | id, line_account_id, name, category_label, description, duration_minutes, buffer_after_minutes, base_price, sort_order, is_active, deleted_at, auto_tag_id, created_at, updated_at, concurrent_capacity, booking_window_days, cutoff_hours_before, cancel_deadline_hours_before, intake_question, price_mode, version, meeting_mode, meeting_location, fixed_meeting_url, audience_mode, audience_tag_ids_json, customer_recurring_enabled, recurring_freqs_json, recurring_max_count, max_party_size, addon_menu_ids_json, addon_only, hq_template_id, hq_template_version_id, hq_customized, image_url, photo_media_id, folder_id |
| message_templates | id, name, message_type, message_content, created_at, updated_at |
| messages_log | id, friend_id, direction, message_type, content, broadcast_id, scenario_step_id, template_id_at_send, delivery_type, source, line_account_id, sent_by_staff_id, line_event_at, created_at, origin_kind, origin_id, scenario_version_step_id, line_message_id, line_message_account_key, unsent_at, quote_token, quoted_message_id, search_content, correction_of_message_id, sender_id, sender_snapshot_json |
| mileage_adjustment_approval_events | request_id_history, id, request_id, actor_staff_id, action, reason, created_at |
| mileage_adjustment_approval_requests | id, line_account_id, program_id, friend_id, direction, amount, reason_category, reason, source_reference_id, expires_at, notify_friend, idempotency_key, status, requested_by_staff_id, requested_by_staff_name, decided_by_staff_id, decided_by_staff_name, decided_at, decision_reason, ledger_entry_id, created_at, updated_at |
| mileage_adjustment_notifications | id, line_account_id, friend_id, ledger_entry_id, idempotency_key, message_text, status, attempt_count, line_request_id, error_code, first_failed_at, sent_at, created_at, updated_at |
| mileage_earning_rule_drafts | rule_id, line_account_id, version, draft_json, updated_by_staff_id, created_at, updated_at |
| mileage_earning_rule_published_versions | id, rule_id, version_number, content_json, status, publish_idempotency_key, published_at, published_by_staff_id, created_at |
| mileage_event_queue | engagement_event_id, status, attempts, available_at, processing_started_at, processed_at, last_error, created_at, updated_at, applied_published_snapshot |
| mileage_grant_lots | ledger_entry_id, program_id, beneficiary_key, original_amount, remaining_amount, available_at, expires_at, status, created_at |
| mileage_ledger | id, program_id, beneficiary_user_id, beneficiary_friend_id, engagement_event_id, mileage_rule_id, entry_type, status, amount, reason, source, source_event_id, idempotency_key, reverses_entry_id, metadata, occurred_at, created_at |
| mileage_programs | id, code, name, status, created_at, updated_at |
| mileage_redemption_attempts | id, redemption_id, attempt_number, status, error_code, error_message, started_at, completed_at |
| mileage_redemption_step_deliveries | redemption_id, step_key, idempotency_key, status, attempt_count, created_at, updated_at, owner, lease_expires_at, generation, fence_token, needs_reconcile |
| mileage_redemptions | id, line_account_id, program_id, beneficiary_key, beneficiary_user_id, beneficiary_friend_id, reward_id, reward_version_id, spend_ledger_entry_id, reward_code_id, idempotency_key, request_fingerprint, status, attempt_count, next_retry_at, failure_code, failure_message, delivered_at, refunded_at, created_at, updated_at, reward_name_snapshot, reward_kind_snapshot |
| mileage_reward_codes | id, reward_version_id, code_ciphertext, code_fingerprint, status, redemption_id, reserved_at, issued_at, created_at |
| mileage_reward_folders | id, line_account_id, name, display_order, created_at, updated_at |
| mileage_reward_versions | id, reward_id, version_number, status, required_miles, stock_limit, per_friend_limit, starts_at, ends_at, benefit_expires_days, common_action_version_id, failure_policy, customer_message, created_by, created_at, published_at, target_conditions, revision |
| mileage_rewards | id, line_account_id, program_id, name, description, image_url, reward_kind, status, sort_order, current_draft_version_id, current_published_version_id, created_by, created_at, updated_at, archived_at, folder_id |
| mileage_rules | id, program_id, name, event_type, source, amount, initial_status, conditions, line_account_id, is_active, valid_from, valid_until, created_at, updated_at, published_version_number |
| mileage_spend_allocations | id, redemption_id, spend_ledger_id, grant_lot_id, amount, created_at |
| mileage_wallets | program_id, beneficiary_key, beneficiary_user_id, beneficiary_friend_id, available, pending, version, updated_at |
| musubo_annual_renewal_notices | id, tenant_id, renewal_date, snapshot_json, created_at, delivered_at |
| musubo_final_line_notices | id, tenant_id, event, snapshot_json, created_at, delivered_at |
| musubo_individual_quotes | id, application_id, tenant_id, revision, status, final_prices_json, customer_summary_json, expires_at, created_by, created_at, send_claimed_at, sent_at, accepted_at, accepted_by, superseded_at |
| musubo_line_removal_notices | id, tenant_id, event, snapshot_json, created_at, delivered_at |
| musubo_line_removals | id, tenant_id, line_account_id, status, effective_at, requested_at, synced_at, ended_at, cancelled_at, updated_at |
| musubo_line_usage | line_account_id, tenant_id, status, activated_at, ended_at, google_business_count, instagram_count, friend_count_excluding_blocked, friend_count_measured_on, billed_linked_slots, linked_slots_reduction_at, updated_at, contracted_linked_slots |
| musubo_pending_additions | id, tenant_id, kind, line_account_id, status, amount_due_yen, price_snapshot_json, stripe_invoice_id, expires_at, paid_at, activated_at, payment_failed_at, activation_mail_sent_at, mail19_sent_at, mail20_sent_at, created_at, updated_at |
| musubo_pricing_conditions | id, condition_key, version, name, code_digest, company_name_key, valid_from, valid_until, status, trial_unit, trial_value, line_discount_percent, discount_ends_on, price_schedule_json, created_by, created_at, activated_at, disabled_at |
| musubo_tenant_billing | tenant_id, application_id, quote_id, pricing_snapshot_json, pricing_selection_json, pricing_consented_at, billing_interval, status, first_line_activated_at, trial_last_free_date, first_charge_date, trial_started_mail_sent_at, trial_ending_mail_sent_at, core_subscription_id, options_subscription_id, next_monthly_charge_at, next_annual_renewal_at, termination_requested_at, termination_effective_at, termination_synced_at, ended_at, resumption_generation, resumption_offer_json, resumption_consented_at, resumption_requested_at, resumption_line_account_id, resumption_friend_count, resumption_friend_measured_on, resumed_at, created_at, updated_at |
| nen_birthday_coupon_settings | id, is_enabled, code_prefix, benefit_label, discount_amount, validity_days, updated_at |
| nen_campaign_settings | campaign_key, label, category, trigger_event, delay_days, delivery_time, is_enabled, title, body_text, button_label, button_url, image_url, created_at, updated_at |
| nen_care_flags | id, pet_id, friend_id, flag_type, status, consecutive_days, advice_ready, detected_at, resolved_at, updated_at |
| nen_column_read_events | id, line_account_id, column_id, friend_id, event_kind, idempotency_key, occurred_at, created_at |
| nen_columns | id, external_id, slug, title, category, excerpt, article_url, image_url, published_at, delivery_status, delivery_at, line_account_id, created_at, updated_at, intro_text, target_mode, target_tag_id, completion_event_name, completion_tag_id, source_column_id |
| nen_consultation_logs | id, friend_id, pet_id, topic, answers_json, result_key, result_text, tag_name, created_at |
| nen_consultation_logs_v2 | id, friend_id, pet_id, animal_type, topic, question_text, answers_json, result_key, result_text, tag_name, tags_json, source_ids_json, safety_level, created_at |
| nen_coupon_issues | id, pet_id, friend_id, issue_year, coupon_code, benefit_label, expires_at, issued_at, used_at |
| nen_delivery_jobs | id, campaign_key, friend_id, line_account_id, source_key, payload, scheduled_at, status, attempts, last_error, sent_at, created_at, updated_at, campaign_snapshot, version, retry_generation, last_retry_reason, last_retry_requested_by, last_retry_requested_at, next_attempt_at, claim_token |
| nen_ec_member_snapshots | friend_id, customer_id, orders_json, subscription_json, purchase_count, purchase_amount, point_balance, member_rank, synced_at, annual_miles_yen, lifetime_miles_yen, member_rank_key, mile_rate_percent, rank_valid_until, mile_balance, miles_used_this_month, last_purchased_at, ec_member_rank_name |
| nen_feeding_products | id, line_account_id, name, kcal_per_100g, is_default, sort_order, created_at, updated_at, kind |
| nen_feeding_settings | line_account_id, treat_limit_percent, updated_at |
| nen_friend_add_coupon_issues | id, line_account_id, friend_id, coupon_code, discount_rate, valid_from, expires_at, status, last_error, issued_at, sent_at, created_at, updated_at |
| nen_health_logs | id, pet_id, friend_id, logged_on, weight_kg, stool_status, appetite, skin_status, tear_stain_status, note, care_flag, created_at, heart_rate_bpm, respiratory_rate_bpm |
| nen_knowledge_articles | id, source_name, source_url, title, animal_type, tags_json, body, fetched_at, is_active, created_at, updated_at, source_kind, authority_rank, language, reviewed_at |
| nen_lifetime_milestones | id, line_account_id, threshold_yen, title, benefit_kind, benefit_note, notify_on_reach, sort_order, created_at, updated_at |
| nen_member_rank_sync | id, operation_id, line_account_id, friend_id, customer_id, rank_key, actor, reason, expected_version, status, error_code, error_reason, result_version, duplicate, attempts, created_at, updated_at |
| nen_pet_profiles | id, external_id, friend_id, customer_id, name, animal_type, gender, birthday, created_at, updated_at, breed, weight_kg, concerns, recommended_daily_grams, recommended_daily_min_grams, recommended_daily_max_grams, venison_daily_grams, food_cycle_days, image_r2_key, image_url, neutered, activity_level, daily_kcal, feeding_product_id, weight_updated_at, archived_at |
| nen_photo_assessment_runs | photo_id_history, id, photo_id, line_account_id, requested_version, status, requested_by, idempotency_key, request_fingerprint, provider, model_version, error_message, created_at, started_at, completed_at |
| nen_photo_asset_jobs | id, photo_id, line_account_id, operation, requested_version, status, requested_by, idempotency_key, request_fingerprint, error_message, created_at, started_at, completed_at |
| nen_photo_bulk_decision_receipts | id, line_account_id, requested_by, idempotency_key, request_fingerprint, result_json, created_at |
| nen_photo_derivatives | id, photo_id, line_account_id, kind, source_version, r2_key, content_type, byte_size, width, height, created_at |
| nen_photo_original_download_audit | photo_id_history, id, photo_id, line_account_id, requested_by, event, created_at |
| nen_photo_original_download_grants | photo_id_history, token_hash, photo_id, line_account_id, requested_by, requested_version, idempotency_key, request_fingerprint, expires_at, consumed_at, created_at |
| nen_photo_publication_daily_views | publication_id, line_account_id, view_date, placement_label, view_count, updated_at |
| nen_photo_publication_placements | id, publication_id, line_account_id, placement_type, placement_label, view_count, active, created_at, removed_at |
| nen_photo_publication_reward_outbox | id, photo_id, line_account_id, friend_id, customer_id, provider_award_key, policy_version, points, status, attempt_count, last_error, next_attempt_at, synced_at, created_at, updated_at |
| nen_photo_publications | id, photo_id, line_account_id, status, show_owner_name, view_count, version, last_idempotency_key, published_at, withdrawn_at, withdrawn_by, updated_at, sort_order, reward_policy_key, reward_points |
| nen_photo_review_events | photo_id_history, id, photo_id, line_account_id, from_status, to_status, reason_code, reason_note, awarded_points, reviewed_by, reviewed_by_name, notification_status, notification_error, notification_attempt_count, notification_first_failed_at, notification_sent_at, notification_lease_id, notification_lease_expires_at, notification_generation, created_at, updated_at, idempotency_key, resubmit_invite |
| nen_photo_reward_outbox | id, photo_id, line_account_id, friend_id, customer_id, provider_award_key, policy_version, points, status, attempt_count, last_error, next_attempt_at, synced_at, created_at, updated_at |
| nen_photo_risk_assessments | photo_id_history, id, photo_id, line_account_id, flag, confidence, note, provider, model_version, assessed_at, created_at |
| nen_photo_submissions | id, friend_id, pet_id, r2_key, image_url, content_type, caption, status, awarded_points, point_transaction_id, created_at, reviewed_at, updated_at, line_account_id, publication_consent_version, publication_consent_at, publication_withdrawn_at, public_pet_name, review_reason_code, review_reason_note, reviewed_by, reviewed_by_name, review_notification_status, review_image_url, public_image_url, image_width, image_height, image_byte_size, captured_device, review_version, display_rotation, rotation_idempotency_key, notification_retry_key, content_hash, review_r2_key, public_r2_key |
| nen_point_ledger | id, friend_id, amount, balance_after, reason, external_ref, created_at |
| nen_rank_rules | line_account_id, year_start_month, apply_on_reach, keep_until, count_orders, version, sync_status, sync_error, synced_at, updated_at |
| nen_rank_settings | id, line_account_id, rank_key, name, annual_threshold_yen, mile_rate_percent, tag_id, sort_order, created_at, updated_at |
| nen_rich_menu_jobs | id, line_account_id, status, rich_menu_id, attempts, last_error, created_at, updated_at, completed_at |
| nen_tag_refresh_state | id, last_friend_id, cycle_started_at, updated_at |
| notification_aggregate_metrics | id, line_account_id, definition_id, metric_date, aggregation_unit, accepted_count, display_count, click_count, state, reason, updated_at |
| notification_deliveries | id, line_account_id, instance_id, audience_type, recipient_type, recipient_id, channel, idempotency_key, status, retryable, attempts, next_retry_at, provider_request_id, provider_status, error_code, error_message_safe, queued_at, accepted_at, failed_at, execution_mode, version, updated_at, source |
| notification_delivery_attempts | id, delivery_id, attempt_number, retry_key, outcome, provider_request_id, error_code, error_message_safe, attempted_at |
| notification_instances | id, line_account_id, audience_type, definition_id, definition_version_id, source_event_type, source_event_id, source_metadata_json, dedupe_key, occurrence_count, grouped_count, status, created_at, updated_at |
| notification_interactions | id, delivery_id, link_key, clicked_at |
| notification_rules | id, name, event_type, conditions, channels, line_account_id, is_active, created_at, updated_at, version |
| notifications | id, rule_id, event_type, title, body, channel, status, metadata, line_account_id, category, created_at |
| onboarding_guide_progress | staff_id, line_account_id, phase, step_key, procedure_index, created_at, updated_at |
| operation_alert_events | id, alert_id, line_account_id, source_run_id, action, severity, summary, actor_id, note, alert_version, notification_enqueued_at, notification_recipient_count, notification_missing_contact_count, created_at |
| operation_alert_notification_outbox | id, event_id, line_account_id, staff_id, channel, status, attempt_count, next_attempt_at, last_error, sent_at, created_at, updated_at |
| operation_alerts | id, line_account_id, check_key, status, severity, summary, source_run_id, first_detected_at, last_detected_at, acknowledged_at, acknowledged_by_id, acknowledgement_note, resolved_at, version, reopened_count, created_at, updated_at |
| operation_control_sets | scope_key, line_account_id, version, states_json, active_incident_id, reason, actor_id, stopped_at, updated_at |
| operation_deployment_events | id, deployment_id, phase, environment, from_commit, to_commit, version, migration_json, rollback_available, downtime_seconds, pull_request, release_summary, actor, smoke_check_json, occurred_at, received_at |
| operation_dispatcher_heartbeats | job_name, last_started_at, last_completed_at, last_status, updated_at |
| operation_health_results | id, run_id, check_key, status, summary, value_json, threshold_json, source, observed_at |
| operation_health_runs | id, scope_key, line_account_id, window_started_at, source, status, overall_status, actor_id, started_at, completed_at, error_message |
| operation_incidents | id, scope_key, line_account_id, status, capabilities_json, reason, detail, actor_id, resolved_by_actor_id, control_version, before_snapshot_json, stopped_snapshot_json, restored_snapshot_json, error_message, stopped_at, resolved_at, created_at, updated_at, stopped_definitions_json, restore_report_json |
| operation_infra_probes | id, kind, payload, created_at |
| operation_notification_outbox | id, incident_id, event_kind, channel, status, payload_json, attempt_count, next_attempt_at, last_error, sent_at, created_at, updated_at |
| operation_request_receipts | action, actor_id, idempotency_key, request_hash, resource_id, created_at |
| operator_notification_occurrences | rule_id, line_account_id, source_event_id, instance_id |
| operator_notification_teams | id, line_account_id, name, staff_ids, version, archived_at, created_at, updated_at |
| operators | id, name, email, role, is_active, created_at, updated_at |
| outgoing_webhook_deliveries | id, line_account_id, webhook_id, event_type, body_json, idempotency_key, status, attempts, max_attempts, next_retry_at, lease_token, lease_until, last_response_status, error_code, error_message_safe, queued_at, delivered_at, failed_at, updated_at |
| outgoing_webhooks | id, name, url, event_types, secret, is_active, created_at, updated_at, max_retries, consecutive_failures, last_failed_at, line_account_id, secret_encrypted, auto_stopped_at, deleted_at, deleted_by_staff_id, folder_id, version, updated_by_staff_id, confirmation_revision |
| photo_reward_policies | id, version_number, policy_key, points, summary, effective_from, created_by_staff_id, idempotency_key, created_at, publication_points |
| photo_safety_recheck_events | id, photo_id, photo_id_history, line_account_id, actor_id, action, outcome, reason, interrupted_actor_id, interrupted_at, revision, scan_id, scan_revision, original_etag, original_sha256, review_etag, public_etag, created_at |
| photo_safety_rechecks | photo_id, line_account_id, status, revision, lock_token, lock_acquired_at, lock_actor_id, scan_id, scan_revision, original_key, original_etag, original_sha256, review_key, review_etag, public_key, public_etag, updated_at |
| pii_reveal_logs | id, impersonation_session_id, staff_id, tenant_id, reason, created_at |
| platform_admin_invites | id, staff_id, email, token_hash, invited_by, expires_at, consumed_at, created_at |
| platform_admins | staff_id, is_active, approved_by, created_at, updated_at, activation_state, invited_by, invited_at, activated_at |
| platform_ai_calls | id, purpose, request_id, staff_id, model, ok, duration_ms, created_at |
| platform_announcement_recipients | id, announcement_id, tenant_id, staff_id, channels, line_sent_at, line_error, mail_sent_at, mail_error, screen_read_at, created_at |
| platform_announcements | id, subject, body, audience_kind, audience_plans, audience_tenant_ids, channels, status, publish_at, sent_at, recipients_total, line_sent, line_failed, mail_sent, mail_failed, last_error, created_by_staff_id, created_by_name, created_at, updated_at |
| platform_audit_logs | id, staff_id, staff_name, tenant_id, tenant_name, action, reason, detail, ip, visible_to_tenant, created_at, security_created_at_jd |
| platform_knowledge_articles | id, source_request_id, source_revision, title, question, answer, kind, keywords, visibility, review_state, status, evidence, review_reason, version, approved_by_staff_id, approved_at, used_count, helpful_count, unhelpful_count, created_at, updated_at, article_kind |
| platform_knowledge_jobs | id, request_id, source_revision, status, attempts, lease_token, lease_until, error_code, created_at, updated_at |
| platform_knowledge_usage | id, article_id, article_version, request_id, staff_id, feedback, created_at |
| platform_settings | key, value, updated_by, updated_at |
| pool_accounts | id, pool_id, line_account_id, is_active, created_at |
| public_ingress_receipts | kind, scope_id, receipt_key, received_at |
| qa_entries | id, account_id, questions_json, answer_messages_json, tags_json, status, source, version, use_count, created_by, updated_at, idempotency_key |
| recipe_clone_items | id, run_id, kind, target_id, name, created_at |
| recipe_clone_runs | id, recipe_id, recipe_version, line_account_id, name_prefix, status, idempotency_key, request_fingerprint, created_count, failure_reason, created_by, created_at, finished_at |
| recipes | id, name, purpose, creates_summary, version, origin, required_features, items_json, item_count, display_order, created_at, updated_at, line_account_id, created_by_staff_id |
| ref_tracking | id, ref_code, friend_id, entry_route_id, source_url, created_at, fbclid, gclid, twclid, ttclid, utm_source, utm_medium, utm_campaign, user_agent, ip_address, line_account_id, ad_conversion_consent_at |
| registration_applications | id, company_name, contact_name, email, phone, referral_source, status, contact_note, contacted_by, contacted_at, approved_by, approved_at, invite_sent_at, tenant_id, ip_hash, device_marker, created_at, updated_at, pricing_condition_id, pricing_snapshot_json |
| reminder_delivery_runs | id, line_account_id, reminder_id, friend_reminder_id, friend_id, reminder_step_id, scheduled_at, idempotency_key, line_retry_key, status, attempt_count, retry_cycle_attempt_count, next_retry_at, lease_expires_at, last_error_code, last_error_message, line_request_id, message_log_id, manual_retry_key, started_at, completed_at, created_at, updated_at, sent_message_type, sent_message_content, sent_template_id, sent_template_version |
| reminder_steps | id, reminder_id, offset_minutes, message_type, message_content, offset_days, send_at_time, template_id, created_at |
| reminder_version_steps | id, reminder_version_id, stable_step_id, position, offset_minutes, message_type, message_content, offset_days, send_at_time, template_id, target_condition_json, action_json, created_at |
| reminder_versions | id, reminder_id, version_number, status, settings_snapshot, last_test_status, last_tested_at, last_tested_by_staff_id, published_at, published_by_staff_id, created_at, updated_at |
| reminders | id, name, description, is_active, line_account_id, trigger_type, trigger_offset_minutes, send_at_time, target_tag_id, folder_id, delivery_mode, trigger_field_id, repeat_yearly, created_at, updated_at, display_order, deleted_at, lifecycle_status, current_draft_version_id, current_published_version_id, created_from_recipe_id, recipe_clone_run_id, trigger_event_id, leap_year_policy |
| restaurant_booking_ack_operation_items | operation_id, booking_kind, booking_id |
| restaurant_booking_ack_operations | id, line_account_id, store_id, actor_id, operation_kind, requested_booking_id, state, acknowledged_count, created_at |
| restaurant_booking_acknowledgements | line_account_id, store_id, booking_kind, booking_id, acknowledged_at, actor_id, operation_id |
| restaurant_course_payment_settings | menu_id, line_account_id, store_id, mode, version, updated_by, updated_at |
| rfm_segment_names | account_id, r_bucket, f_bucket, name |
| rich_menu_area_taps | id, area_id, page_id, group_id, area_label, friend_id, line_account_id, tapped_at |
| rich_menu_areas | id, page_id, bounds_x, bounds_y, bounds_width, bounds_height, action_type, action_data, intent, label, tag_ids, score_change, template_id, form_id, tracked_link_id, created_at, updated_at |
| rich_menu_assignment_runs | id, version_id, friend_id, line_account_id, group_id, source_event_id, idempotency_key, previous_assignment_id, operation, status, attempt_count, next_retry_at, last_error_code, started_at, completed_at |
| rich_menu_assignments | id, friend_id, line_account_id, group_id, version_id, line_richmenu_id, reason_kind, reason_event_id, assigned_at, updated_at |
| rich_menu_device_confirmations | id, group_id, definition_fingerprint, version_id, staff_id, confirmed_at, created_at |
| rich_menu_duplicate_requests | id, account_id, source_group_id, created_group_id, idempotency_key, created_at |
| rich_menu_groups | id, account_id, name, chat_bar_text, size, default_page_id, is_default_for_all, status, publishing_at, targeting_condition, targeting_priority, targeting_enabled, folder_id, display_order, default_open, created_at, updated_at, publishing_owner, publishing_expires_at, publishing_generation, version, confirmation_revision |
| rich_menu_manual_publish_requests | id, group_id, account_id, definition_snapshot, request_fingerprint, idempotency_key, status, result_json, last_error_code, requested_by_staff_id, created_at, updated_at, execution_token |
| rich_menu_manual_publish_shells | request_id, page_id, order_index, new_richmenu_id, old_richmenu_id, created_at |
| rich_menu_pages | id, group_id, order_index, name, alias_id, line_richmenu_id, image_r2_key, image_content_type, created_at, updated_at |
| rich_menu_publish_run_pages | id, run_id, page_id, order_index, alias_id, old_line_richmenu_id, new_line_richmenu_id, create_status, image_status, alias_status, cleanup_status, last_error_code, created_at, updated_at |
| rich_menu_publish_runs | id, group_id, version_id, idempotency_key, mode, status, requested_by_staff_id, diffs_json, last_error_code, started_at, completed_at, created_at |
| rich_menu_schedule_publications | schedule_id, kind, page_id, line_richmenu_id, run_id, created_at |
| rich_menu_schedules | id, group_id, account_id, mode, starts_at, ends_at, restore_group_id, definition_snapshot, status, idempotency_key, requested_by_staff_id, started_run_id, ended_run_id, last_error_code, created_at, updated_at, attempt_count, next_retry_at, lease_expires_at, restore_default_state, restore_default_line_id |
| rich_menu_test_applies | id, group_id, account_id, staff_id, line_user_id, previous_richmenu_id, previous_captured, applied_richmenu_id, test_shell_ids, status, last_error_code, idempotency_key, revert_idempotency_key, created_at, updated_at |
| rich_menu_versions | id, group_id, version_number, definition_snapshot, definition_fingerprint, status, created_by_staff_id, published_at, created_at, updated_at |
| rt_approval_requests | id, organization_id, store_id, kind, title, status, payload_json, requested_by, reviewed_by, review_comment, scheduled_at, created_at, updated_at |
| rt_channel_close_tasks | id, store_id, slot_id, channel, status, reason, remaining_seats, recipient_ids_json, generation, created_at, updated_at, trigger_reservation_id, trigger_source, trigger_sources_json |
| rt_close_notification_settings | store_id, notify_reopen, recipient_mode, membership_ids_json, version |
| rt_closure_close_outbox | id, task_id, generation, membership_id, retry_key, sent_at, lease_until, lease_token |
| rt_closure_close_tasks | id, store_id, closure_id, closure_version, channel, kind, start_date, end_date, all_day, start_time, end_time, table_ids_json, starts_at, ends_at, status, generation, created_at, updated_at |
| rt_closures | id, store_id, start_date, end_date, all_day, start_time, end_time, kind, memo, table_ids_json, periods_json, created_by, created_by_name, version, created_at, updated_at, archived_at, notify_media |
| rt_connector_status | id, store_id, provider, mode, status, last_synced_at, last_error, updated_at |
| rt_customer_notice_outbox | id, store_id, reservation_id, customer_version, line_uid, message, retry_key, sent_at, lease_until, lease_token, created_at, valid |
| rt_delivery_dispatches | id, account_id, store_id, service, action, target_kind, target_id, status, error_code, attempts, next_attempt_at, requested_at, completed_at, version, created_at, updated_at |
| rt_delivery_events | id, account_id, service, external_event_id, event_type, external_order_id, status, payload_json, error_code, attempts, received_at, processed_at, version |
| rt_delivery_menu_items | id, account_id, store_id, name, category, price, sold_out, sold_out_at, sort_order, external_item_ids_json, version, created_at, updated_at |
| rt_delivery_order_items | id, order_id, position, name, note, quantity, amount, created_at |
| rt_delivery_orders | id, account_id, store_id, service, external_order_id, order_number, status, total_amount, currency, item_count, pickup_method, wanted_at, customer_note, urgency, urgency_reason, urgency_computed_at, cancel_reason_code, canceled_by, received_at, accepted_at, ready_at, handed_over_at, canceled_at, order_source, delivery_provider, delivery_tracking_id, delivery_fee_amount, coupon_id, friend_id, version, created_at, updated_at |
| rt_delivery_service_states | account_id, store_id, service, connection_status, intake_status, stop_until, stop_requested_at, stop_requested_by, resumed_at, version, created_at, updated_at |
| rt_delivery_uber_app_tokens | id, access_token_enc, access_token_expires_at, granted_scope, created_at, updated_at |
| rt_delivery_uber_connections | store_id, account_id, uber_store_id, uber_store_name, external_store_id, access_token_enc, access_token_expires_at, granted_scope, status, connected_by_staff_id, connected_at, disconnected_at, provisioned_at, last_error, version, created_at, updated_at |
| rt_delivery_uber_oauth_states | state, account_id, store_id, staff_id, mode, expires_at, used_at, created_at |
| rt_delivery_uber_store_candidates | id, store_id, uber_store_id, uber_store_name, external_store_id, address_text, created_at |
| rt_email_digests | id, store_id, media_id, target_date, reported_count, received_at, inbound_email_id |
| rt_floors | id, store_id, name, width, height, outline_json, fixtures_json, version, kind, parent_floor_id, sort_order, archived_at, archived_name |
| rt_gbp_posts | id, store_id, post_type, title, body, media_url, cta_type, cta_url, status, scheduled_at, created_at, updated_at |
| rt_gbp_reviews | id, store_id, external_review_id, author_name, rating, comment, reviewed_at, reply_status, reply_draft, sentiment, updated_at |
| rt_google_changes | id, store_id, kind, source, summary, target_json, before_json, after_json, input_text, reservation_impact_count, base_fingerprint, status, staff_id, staff_name, request_id, error, created_at, sent_at, applied_at, updated_at, connection_id |
| rt_google_connections | id, store_id, line_account_id, google_account_email, location_name, location_title, location_maps_url, refresh_token_enc, access_token_enc, access_token_expires_at, status, connected_by_staff_id, connected_at, disconnected_at, last_synced_at, last_sync_error, average_rating, total_review_count, created_at, updated_at, last_posts_synced_at, last_metrics_synced_at, confirmation_revision, sort_order |
| rt_google_location_candidates | id, store_id, connection_id, location_name, location_title, address_text, created_at |
| rt_google_metrics_daily | store_id, connection_id, date, impressions_desktop_maps, impressions_desktop_search, impressions_mobile_maps, impressions_mobile_search, direction_requests, call_clicks, website_clicks, menu_clicks, bookings, food_orders, fetched_at |
| rt_google_oauth_states | state, store_id, line_account_id, staff_id, mode, code_verifier_enc, expires_at, used_at, created_at, connection_id |
| rt_google_posts | id, store_id, kind, origin, summary, title, event_start_date, event_start_time, event_end_date, event_end_time, cta_type, cta_url, coupon_code, redeem_online_url, terms_conditions, media_json, publish_mode, publish_at, status, google_post_name, google_state, search_url, google_create_time, google_update_time, content_fingerprint, request_id, staff_id, staff_name, error, created_at, sent_at, published_at, checked_at, deleted_at, updated_at, instagram_enabled, instagram_caption, instagram_status, instagram_media_id, instagram_permalink, instagram_error, instagram_published_at, confirmation_revision, connection_id |
| rt_google_profiles | store_id, connection_id, location_name, profile_json, fingerprint, fetched_at, updated_at |
| rt_google_reviews | id, store_id, review_name, reviewer_display_name, star_rating, comment, create_time, update_time, needs_attention, reply_status, reply_draft, reply_draft_ai_generated, reply_draft_generated_at, reply_comment, reply_update_time, first_seen_at, updated_at, connection_id |
| rt_google_write_log | id, store_id, kind, target_name, staff_id, before_text, after_text, request_id, result, error, created_at, connection_id |
| rt_held_reservation_emails | inbound_email_id, store_id, media_id, sync_event_id, state, claim_token, claim_expires_at, last_error, held_at, expires_at, updated_at |
| rt_inbound_emails | id, message_id, store_id, r2_key, received_at, status, size_bytes, quarantine_reason, media_id, is_verification |
| rt_intake_addresses | id, local_part, store_id, status, created_at, revoked_at |
| rt_inventory_notification_outbox | id, task_id, generation, membership_id, retry_key, sent_at, lease_until, lease_token |
| rt_inventory_rule_log | id, store_id, slot_id, starts_at, before_line, after_line, before_same_day, after_same_day, cause, created_at |
| rt_inventory_rule_queue | store_id, generation, cause, updated_at |
| rt_inventory_rule_source_events | id, store_id, slot_id, reservation_id, source, event, created_at |
| rt_inventory_rules | store_id, threshold, stop_line, stop_same_day, notify, version, updated_at |
| rt_inventory_slots | id, store_id, starts_at, slot_minutes, total_capacity, ota_capacity, line_capacity, walk_in_capacity, reserved_count, updated_at, version, updated_by, same_day_capacity, auto_line_original, auto_same_day_original |
| rt_line_flows | id, organization_id, store_id, flow_type, title, body, timing_minutes, is_enabled, delivery_mode, updated_at |
| rt_media | id, code, name, sender_addresses, parser_key, is_active, accepts_reservations |
| rt_media_verifications | id, store_id, media_id, method, status, pin, url, inbound_email_id, received_at, expires_at, started_at, connected_at, updated_at |
| rt_memberships | id, organization_id, store_id, staff_name, email, role, line_uid, google_email, status, created_at, updated_at, staff_id |
| rt_menu_change_requests | id, approval_id, menu_id, store_id, before_price, after_price, requested_by, status, return_reason, failure_reason, created_at, updated_at, effective_at |
| rt_menu_items | id, store_id, kind, name, price, tax_mode, allergens_json, service_periods_json, duration_minutes, status, created_at, updated_at, published_once, publication_history_unknown, description, image_media_id, confirmation_revision, photo_gallery_json |
| rt_opening_hours_settings | store_id, hours_json, version, updated_by, updated_at, late_cancel_after_minutes, late_arrival_message |
| rt_organization_agreements | id, organization_id, document_key, document_version, agreed_by_staff_id, agreed_at |
| rt_organizations | id, account_id, name, status, created_at, updated_at, tenant_id |
| rt_reservation_close_outbox | id, task_id, generation, membership_id, retry_key, sent_at, lease_until, lease_token |
| rt_reservation_close_tasks | id, store_id, reservation_id, channel, starts_at, status, generation, created_at, updated_at, trigger_source |
| rt_reservation_confirmations | request_id, reservation_id, reservation_version, friend_id, response, requested_at, responded_at, expires_at |
| rt_reservation_departures | id, reservation_id, store_id, request_id, occurred_at, actor_id, undone_at, undone_by, undone_request_id, result_version, checkout_amount |
| rt_reservation_event_receipts | event_id, consumer_key, status, attempt_count, lease_until, lease_owner, next_attempt_at, result_ref |
| rt_reservation_events | id, reservation_id, store_id, event_type, reservation_version, occurred_at, request_id, line_account_id, friend_id, payload_json |
| rt_reservation_external_links | id, store_id, provider, external_id, reservation_id, origin_provider, provider_updated_at, last_event_id, version, unlinked_at, updated_by, created_at, updated_at |
| rt_reservation_links | store_id, token, created_at |
| rt_reservation_referrals | id, source_store_id, target_store_id, source_reservation_id, source_waitlist_id, offered_at, accepted_at |
| rt_reservation_table_links | reservation_id, table_id |
| rt_reservations | id, store_id, source, external_id, hub_source, customer_name, customer_phone, line_uid, guest_count, starts_at, ends_at, table_id, course_id, status, allergy_note, note, sync_direction, source_updated_at, created_at, updated_at, media_id, hold_expires_at, cancel_reason, stay_minutes, media_store_code, table_label, inbound_email_id, parser_key, parser_version, waitlist_entry_id, customer_version, customer_request_id, dining_snapshot_json, departed_at, staff_id, confirmation_revision, customer_anonymized, allergies_json, entry_point |
| rt_resource_locks | resource_key, owner_token, expires_at, created_at |
| rt_seat_visit_marks | id, reservation_id, store_id, kind, late_minutes, marked_by_staff_id, marked_by_name, marked_at, created_at, undone_at, undone_by, request_id, undone_request_id, result_version |
| rt_seat_waitlist | id, store_id, starts_at, guest_count, customer_name, customer_phone, line_uid, identity_key, status, hold_minutes, table_id, invited_at, hold_expires_at, notified_at, created_at, ends_at, finish_reason, notification_retry_key, notification_claim_until, last_processed_at, updated_at, confirmation_revision |
| rt_seat_waitlist_table_links | waitlist_id, table_id |
| rt_store_feature_flags | store_id, feature, enabled, config_json, updated_by, version, created_at, updated_at |
| rt_store_followup_preferences | store_id, not_using, decided_at, decided_by, version |
| rt_store_followup_rows | store_id, trigger, initial_key, step_id, version |
| rt_store_followup_step_bindings | store_id, trigger, step_id, offset_minutes, enabled, version, anniversary_time |
| rt_store_followup_targets | store_id, trigger, engine, reminder_id, automation_id, enabled, sending_status, approved_version_id, approved_content_hash, approval_id, version |
| rt_store_followup_templates | store_id, scenario_id, template_version, sending_status, approved_version_id, approval_id |
| rt_store_group_members | group_id, store_id, referral_enabled, max_distance, version |
| rt_store_groups | id, organization_id, name |
| rt_store_media_email_settings | store_id, media_id, enabled, version, updated_by, updated_at |
| rt_store_media_links | store_id, media_id, page_url, login_url, close_on_booking, version, updated_at |
| rt_stores | id, organization_id, name, code, area, capacity, timezone, status, line_status, google_status, created_at, updated_at, line_account_id, latitude, longitude |
| rt_sync_events | id, store_id, provider, external_event_id, direction, payload_json, status, error_message, received_at, processed_at |
| rt_tables | id, store_id, code, label, seat_type, min_capacity, max_capacity, floor_x, floor_y, join_group, is_active, created_at, updated_at, floor_id, shape, width, height, rotation, smoking_policy, partition_type, shoes_allowed, visible_on_map, chair_arrangement, chair_side, seat_detail_type, confirmation_revision |
| saved_search_references | saved_search_id, line_account_id, reference_kind, reference_id, reference_name, reference_mode, last_used_at, created_at, revision |
| saved_search_revisions | saved_search_id, line_account_id, revision, name, conditions_json, is_shared, display_order, updated_by, created_at |
| saved_search_usage_events | id, saved_search_id, line_account_id, revision, reference_kind, reference_id, used_by, used_at |
| saved_searches | id, name, scope, conditions_json, created_by, is_shared, display_order, created_at, line_account_id, condition_format, revision, updated_by, updated_at |
| scenario_action_fires | action_id, friend_id, fired_at |
| scenario_actions | id, scenario_id, hook, step_id, choice_index, sort_order, action_type, config_json, condition_json, repeat_on_refire, created_at |
| scenario_drafts | scenario_id, line_account_id, version, after_actions_json, updated_by, created_at, updated_at |
| scenario_edit_drafts | line_account_id, draft_key, content_json, scenario_id, step_id, version, updated_by, updated_at, expires_at |
| scenario_pinned_action_fires | action_key, friend_id, fired_at |
| scenario_publish_keys | publish_idempotency_key, scenario_id, version_id, content_snapshot, created_at |
| scenario_source_jobs | id, line_account_id, friend_id, scenario_version_id, step_id, source_kind, source_id, source_event_id, source_version, scheduled_at, status, attempt_count, lease_until, idempotency_key, message_log_id |
| scenario_steps | id, scenario_id, step_order, delay_minutes, message_type, message_content, message_bubbles_json, offset_days, offset_minutes, delivery_time, template_id, on_reach_tag_id, created_at, condition_type, condition_value, next_step_on_false, after_send, target_condition_json, question_json, is_draft |
| scenario_test_send_claims | claim_key, claimed_at |
| scenario_triggers | id, scenario_id, kind, tag_id, created_at |
| scenario_versions | id, scenario_id, version_number, delivery_mode, audience_condition_json, on_complete_mode, on_complete_scenario_id, steps_snapshot, actions_snapshot, status, published_at, published_by_staff_id, created_at, updated_at |
| scenarios | id, name, description, trigger_type, trigger_tag_id, is_active, delivery_mode, created_at, updated_at, line_account_id, folder_id, display_order, allow_concurrent, audience_condition_json, on_complete_mode, on_complete_scenario_id, created_from_recipe_id, recipe_clone_run_id, current_published_version_id, stopped_reason, stopped_by, stopped_at, content_revision |
| scheduled_chat_sends | id, friend_id, line_account_id, staff_id, message_type, content, quoted_message_id, idempotency_key, scheduled_at, status, lease_token, lease_expires_at, attempt_count, last_error_code, last_error, sent_message_id, sent_at, failed_at, cancelled_by_staff_id, cancelled_at, created_at, updated_at, cancellation_reason, sender_id, sender_snapshot_json |
| scoring_rules | id, name, event_type, score_value, is_active, created_at, updated_at |
| security_alerts | id, tenant_id, line_account_id, scope_key, rule_key, observed_count, threshold_count, status, version, first_detected_at, last_detected_at, latest_event_at, reviewed_at, slack_sent_version, notification_id, slack_lease_until, slack_lease_token, slack_last_error |
| security_monitor_state | id, lease_until, lease_token, last_started_at, window_started_at, last_completed_at, last_error |
| site_consent_days | line_account_id, day, suppressed, granted, declined |
| site_events | id, visitor_id, friend_id, event_type, path, label, value_num, referrer, occurred_at, line_account_id, host |
| site_tracking_keys | id, line_account_id, tracking_key, created_at |
| site_visitors | id, friend_id, first_seen_at, last_seen_at, linked_at, linked_by, line_account_id, consent_state, consent_at |
| staff | id, line_account_id, name, display_name, role, profile_image_url, bio, sort_order, is_designation_optional, is_active, deleted_at, created_at, updated_at, staff_member_id, fixed_meeting_url, meeting_url_version, nomination_fee, photo_media_id, photo_version |
| stripe_events | id, stripe_event_id, event_type, friend_id, amount, currency, metadata, processed_at |
| style_analytics_results | id, line_account_id, style, selection_json, created_at, expires_at |
| style_change_logs | id, line_account_id, actor_id, action, before_json, after_json, created_at |
| style_holidays | line_account_id, date, name |
| style_starter_catalog_items | line_account_id, template_id, template_version_id, tenant_id, set_id, set_version, style, kind, initiated_by, approved_by, state, distribution_run_id, error_code, lease_token, lease_until, created_at, updated_at |
| style_starter_catalog_resources | tenant_id, line_account_id, resource_kind, target_id, source_snapshot, updated_at |
| style_starter_items | line_account_id, style, item_key, kind, target_id, is_sample, feature, set_id, set_version, applied_at, source_snapshot, pending_update |
| style_starter_sets | id, tenant_id, style, name, definition_json, version, archived_at, updated_at, updated_by, auto_insert |
| style_targets | line_account_id, metric, period, value |
| support_email_messages | id, thread_id, direction, sender_email, sender_name, recipient_email, subject, body_text, message_id, in_reply_to, references_header, sent_by_staff_id, created_at |
| support_email_sync_state | mailbox, uid_validity, last_uid, last_checked_at, last_error, updated_at |
| support_email_threads | id, customer_email, customer_name, subject, normalized_subject, status, assigned_staff_id, last_message_at, last_incoming_at, last_outgoing_at, resolved_at, created_at, updated_at, notes, revision, last_customer_message_at, last_operator_message_at, next_response_due_at |
| support_mark_archive_requests | id, line_account_id, mark_id, idempotency_key, request_fingerprint, response_json, created_at |
| support_mark_create_requests | id, line_account_id, idempotency_key, request_fingerprint, mark_id, response_json, created_at |
| support_mark_rule_create_requests | id, line_account_id, mark_id, idempotency_key, request_fingerprint, rule_id, response_json, created_at |
| support_mark_scopes | mark_id, tenant_id, line_account_id, created_at |
| support_marks | id, name, color, is_default, auto_on_inbound, display_order, created_at, archived_at, version, updated_at, created_by, updated_by, display_locations_json |
| tag_groups | id, name, sort_order, created_at, updated_at |
| tag_update_requests | id, tag_id, idempotency_key, request_fingerprint, resulting_version, response_json, created_at |
| tags | id, name, color, mileage_reward, referral_mileage_reward, mileage_multiplier_bps, mileage_multiplier_priority, created_at, group_id, folder_id, is_starred, display_order, line_account_id, description, normalized_name, manual_assignment_allowed, reapply_policy, linked_enabled, status, version, created_by, updated_by, updated_at, created_from_recipe_id, recipe_clone_run_id |
| template_publish_keys | template_id, idempotency_key, published_version, draft_revision, created_at, draft_fingerprint, message_type, message_content |
| template_references | id, template_id, template_version_number, consumer_kind, consumer_id, reference_mode, created_at |
| template_versions | id, template_id, version_number, message_type, message_content, carousel_actions_json, carousel_tap_limit_mode, carousel_tap_limit_text, question_json, question_status, effective_from, created_by_staff_id, created_at, message_bubbles_json, hq_template_version_id |
| templates | id, name, category, message_type, message_content, carousel_actions_json, carousel_tap_limit_mode, carousel_tap_limit_text, question_json, question_status, created_at, updated_at, folder_id, display_order, line_account_id, created_from_recipe_id, recipe_clone_run_id, published_version, published_at, draft_message_type, draft_message_content, draft_carousel_actions_json, draft_carousel_tap_limit_mode, draft_carousel_tap_limit_text, draft_question_json, draft_question_status, publish_idempotency_key, draft_revision, message_bubbles_json, draft_message_bubbles_json, deleted_at, confirmation_revision |
| tenant_data_purge_audit | id, tenant_id, reason, retention_anchor_at, started_at, finished_at, deleted_rows, deleted_rows_by_table, deleted_objects, created_at |
| tenant_purge_guard | tenant_id, table_name |
| tenants | id, name, status, created_at, updated_at, feature_packs, plan_key, plan_status, trial_ends_at, stripe_customer_id, stripe_subscription_id, current_period_ends_at, plan_updated_at, signup_device_marker, retention_anchor_at, purge_requested_at, data_purged_at, login_display_name, logo_media_id, logo_background_color, company_settings_version, legal_company_name, company_postal_code, company_address, company_building, company_phone, contact_name, contact_email, invoice_addressee |
| tiktok_pnl_order_lines | line_key, line_account_id, tiktok_order_id, line_index, order_date_jst, paid_at, order_status, sku, product_name, quantity, unit_price_yen, line_amount_yen, buyer_key, source_updated_at, fetched_at, sheet_dirty, created_at, updated_at |
| tiktok_pnl_settings | line_account_id, enabled, spreadsheet_id, spreadsheet_url, status, sync_started_at, template_filled_at, import_cursor, last_import_at, last_sheet_sync_at, last_error, consecutive_failures, created_at, updated_at |
| tracked_links | id, name, original_url, tag_id, scenario_id, is_active, click_count, created_at, updated_at, intro_template_id, reward_template_id, og_title, og_description, og_image_url, line_account_id, short_code, dedup_key, template_id |
| traffic_pools | id, slug, name, active_account_id, is_active, created_at, updated_at, confirmation_revision |
| uid_migration_delivery_consents | item_id, purpose, source_state, before_json, after_json |
| uid_migration_items | id, run_id, old_uid, new_uid, old_friend_id, new_friend_id, candidate_name, evidence_type, evidence_json, classification, conflict_reason, decision, decided_by, decided_at, result, before_json, after_json, error_message, created_at, updated_at |
| uid_migration_runs | id, from_account_id, to_account_id, purpose, source_kind, source_filename, source_checksum, status, dry_run_revision, total_count, auto_count, review_count, unmatched_count, conflict_count, applied_count, failed_count, created_by, approved_by, created_at, reviewed_at, executed_at, completed_at, rolled_back_at, failure_reason |
| update_history | id, started_at, completed_at, from_version, to_version, status, snapshot_worker_url, snapshot_admin_deployment, snapshot_liff_deployment, events_jsonl, error, rollback_of, rollback_expires_at |
| user_delivery_priorities | id, tenant_id, user_id, purpose, friend_id, priority, is_active, reason, selected_by, selected_at, retired_at, created_at, updated_at |
| user_profile_values | id, tenant_id, user_id, field_key, field_label, value_json, value_preview, source_type, source_id, source_label, source_friend_id, verified_at, selected_by, selected_by_name, selected_at, update_mode, is_active, created_at, updated_at |
| users | id, email, phone, external_id, display_name, created_at, updated_at, tenant_id, status, primary_display_name, revision, created_by, archived_at |
| visit_stamp_card_accounts | card_id, line_account_id |
| visit_stamp_cards | id, tenant_id, name, settings_json, active, write_token, version, created_at, updated_at |
| visit_stamp_checkouts | kind, visit_id, line_account_id, amount, recorded_by, created_at |
| visit_stamp_entries | id, card_id, friend_id, line_account_id, kind, delta, actor_id, reason, idempotency_key, original_id, visit_key, expires_at, occurred_at, created_at |
| visit_stamp_paper_photos | id, card_id, friend_id, line_account_id, object_key, content_type, size, created_at |
| visit_stamp_paper_requests | id, card_id, friend_id, line_account_id, photo_url, stamps, status, reason, reviewed_by, reviewed_at, created_at, submitted_friend_id |
| visit_stamp_pin_attempts | line_account_id, attempts, locked_until |
| visit_stamp_qr_codes | id, card_id, line_account_id, kind, token, issued_by, issued_at, expires_at, card_version, base_count, amount, status, consumed_friend_id, consumed_at, consumed_entry_id, request_id, session_id, generation, rotation_key |
| visit_stamp_redemptions | id, card_id, friend_id, line_account_id, reward_id, reward_name, stamps, status, request_id, used_by, used_at, cancelled_at, created_at |
| visit_stamp_staff_pins | line_account_id, staff_id, salt, hash, attempts, locked_until, updated_at |
| visit_stamp_visit_queue | kind, visit_id, generation, updated_at |
| visit_stamp_wallets | card_id, friend_id, version, balance, earned_total, visit_count, expires_at, last_visit_at |
| webhook_interaction_logs | id, line_account_id, direction, webhook_id, webhook_name, event_type, trigger_summary, status, request_body_json, response_status, attempt_count, duration_ms, failure_reason, idempotency_key, retry_of_id, started_at, completed_at, created_at, confirmation_revision |
| webinar_action_executions | id, webinar_action_id, webinar_id, friend_id, session_start_at, trigger, status, attempt, idempotency_key, last_error, created_at, updated_at |
| webinar_actions | id, webinar_id, trigger, action_type, config_json, position, version, enabled, created_at, updated_at |
| webinar_comments | id, webinar_id, at_seconds, author_name, body, created_at |
| webinar_ctas | id, webinar_id, at_seconds, kind, title, body, button_label, auto_open, form_id, url, created_at, updated_at |
| webinar_editor_settings | webinar_id, version, delivery_kind, viewing_condition_json, public_description, registration_form_id, notification_messages_json, notification_test_json, action_template_body, missing_result_policy, public_page_test_json, published_version, published_at, created_at, updated_at |
| webinar_followup_configs | webinar_id, enabled_at, first_delay_minutes, second_delay_minutes, is_active, stage_enabled_at, picker_delay_minutes, no_show_delay_minutes, booking_delay_minutes, booking_second_delay_minutes, booking_menu_id, booking_url |
| webinar_followups | id, webinar_id, friend_id, kind, retry_key, status, sent_at, last_error, created_at, updated_at |
| webinar_funnel_events | id, webinar_id, friend_id, session_start_at, event_type, cta_id, form_id, field_name, created_at |
| webinar_heartbeat_rejects | id, webinar_id, friend_id, session_start_at, reason, position_seconds, received_at |
| webinar_journey_followups | id, webinar_id, friend_id, kind, retry_key, status, sent_at, last_error, created_at, updated_at |
| webinar_notification_jobs | id, webinar_id, registration_id, friend_id, session_start_at, settings_version, kind, scheduled_at, status, attempt_count, next_retry_at, lease_expires_at, line_retry_key, line_request_id, sent_at, cancelled_at, last_error_code, last_error_message, created_at, updated_at |
| webinar_notification_settings | webinar_id, version, registration_enabled, day_before_enabled, day_before_time_minutes, hour_before_enabled, hour_before_minutes, start_enabled, missed_enabled, missed_time_minutes, completed_enabled, created_at, updated_at, missed_window_days |
| webinar_picker_opens | id, webinar_id, friend_id, opened_at |
| webinar_registrations | id, webinar_id, friend_id, session_start_at, notified_at, created_at, status, cancelled_at |
| webinar_sessions | id, webinar_id, session_start_at, capacity, reserved_count, state, created_at, updated_at |
| webinar_user_comments | id, webinar_id, friend_id, session_start_at, at_seconds, body, created_at |
| webinar_versions | id, webinar_id, version, state, snapshot_json, created_at, published_at |
| webinar_video_assets | id, webinar_id, stage, provider, duration_seconds, checksum, error_code, expires_at, purged_at, created_at, updated_at |
| webinar_view_segments | id, webinar_id, friend_id, session_start_at, start_seconds, end_seconds, received_at, idempotency_key, playback_rate, client_at_ms |
| webinar_viewers | id, webinar_id, friend_id, session_start_at, joined_at, last_position_seconds, cta_clicked_at, last_heartbeat_at |
| webinars | id, account_id, title, slug, status, video_prefix, duration_seconds, schedule_json, cta_json, tag_on_attend, tag_on_cta_click, created_at, updated_at, folder_id, publication_starts_at, publication_ends_at, video_asset_id, cta_version, cta_updated_by, cta_updated_at, cta_write_token |
| workflow_steps | scope_id, process_kind, subject_id, step_key, status, lease_owner, lease_expires_at, attempt_count, max_attempts, next_attempt_at, retry_key, input_json, result_json, error_code, first_attempt_at, created_at, updated_at, customer_redaction_requested_at |

media/media_versions/shop_media_trashの削除、所有者の変更、復元、公開履歴の変更にも専用の保護を置く。
