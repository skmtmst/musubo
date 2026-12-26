-- 退会済み会社の個人列を空にする更新だけを許す。通常更新・INSERT・DELETEの守りは維持する。

DROP TRIGGER IF EXISTS ab_block_active_edit;

CREATE TRIGGER ab_block_active_edit BEFORE UPDATE OF message_content,message_bubbles_json,message_options_json ON broadcasts
WHEN (EXISTS(SELECT 1 FROM broadcast_ab_tests WHERE broadcast_id=NEW.id AND status!='draft')) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='broadcasts' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM broadcasts WHERE broadcasts.rowid=OLD.rowid AND (broadcasts.id IN (
      WITH target(tenant_id) AS (SELECT g.tenant_id)
      SELECT b.id FROM broadcasts b WHERE b.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id=(SELECT tenant_id FROM target))
        AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(b.account_ids) THEN b.account_ids ELSE '[]' END) purge_listed
    JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
    WHERE purge_listed_store.tenant_id IS NOT (SELECT tenant_id FROM target)
      AND NOT EXISTS (SELECT 1 FROM (SELECT purge_listed_owner_t.id FROM tenants purge_listed_owner_t WHERE (purge_listed_owner_t.data_purged_at IS NOT NULL
    AND (purge_listed_owner_t.plan_status = 'canceled'
      OR (purge_listed_owner_t.plan_status = 'trialing' AND julianday(purge_listed_owner_t.trial_ends_at) <= julianday(purge_listed_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_listed_owner_t_contract
      WHERE purge_listed_owner_t_contract.tenant_id = purge_listed_owner_t.id AND purge_listed_owner_t_contract.status IS NOT 'ended'))) purge_listed_owner WHERE purge_listed_owner.id = purge_listed_store.tenant_id))
      UNION ALL
      SELECT b.id FROM broadcasts b WHERE b.target_type='multi-account-dedup' AND b.line_account_id IS NULL
        AND json_type(b.account_ids)='array'
        AND EXISTS (SELECT 1 FROM json_each(b.account_ids) a JOIN line_accounts l ON l.id=a.value WHERE l.tenant_id=(SELECT tenant_id FROM target))
        AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(b.account_ids) THEN b.account_ids ELSE '[]' END) purge_listed
    JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
    WHERE purge_listed_store.tenant_id IS NOT (SELECT tenant_id FROM target)
      AND NOT EXISTS (SELECT 1 FROM (SELECT purge_listed_owner_t.id FROM tenants purge_listed_owner_t WHERE (purge_listed_owner_t.data_purged_at IS NOT NULL
    AND (purge_listed_owner_t.plan_status = 'canceled'
      OR (purge_listed_owner_t.plan_status = 'trialing' AND julianday(purge_listed_owner_t.trial_ends_at) <= julianday(purge_listed_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_listed_owner_t_contract
      WHERE purge_listed_owner_t_contract.tenant_id = purge_listed_owner_t.id AND purge_listed_owner_t_contract.status IS NOT 'ended'))) purge_listed_owner WHERE purge_listed_owner.id = purge_listed_store.tenant_id))
      UNION ALL
      SELECT b.id FROM broadcasts b WHERE (b.line_account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM line_accounts purge_main
      WHERE purge_main.id = b.line_account_id
        AND (purge_main.tenant_id IS (SELECT tenant_id FROM target) OR NOT EXISTS (SELECT 1 FROM (SELECT purge_main_owner_t.id FROM tenants purge_main_owner_t WHERE (purge_main_owner_t.data_purged_at IS NOT NULL
    AND (purge_main_owner_t.plan_status = 'canceled'
      OR (purge_main_owner_t.plan_status = 'trialing' AND julianday(purge_main_owner_t.trial_ends_at) <= julianday(purge_main_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_main_owner_t_contract
      WHERE purge_main_owner_t_contract.tenant_id = purge_main_owner_t.id AND purge_main_owner_t_contract.status IS NOT 'ended'))) purge_main_owner
          WHERE purge_main_owner.id = purge_main.tenant_id))))
        AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(b.account_ids) THEN b.account_ids ELSE '[]' END) purge_listed
      JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
      WHERE purge_listed_store.tenant_id = (SELECT tenant_id FROM target))
        AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(b.account_ids) THEN b.account_ids ELSE '[]' END) purge_listed
    JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
    WHERE purge_listed_store.tenant_id IS NOT (SELECT tenant_id FROM target)
      AND NOT EXISTS (SELECT 1 FROM (SELECT purge_listed_owner_t.id FROM tenants purge_listed_owner_t WHERE (purge_listed_owner_t.data_purged_at IS NOT NULL
    AND (purge_listed_owner_t.plan_status = 'canceled'
      OR (purge_listed_owner_t.plan_status = 'trialing' AND julianday(purge_listed_owner_t.trial_ends_at) <= julianday(purge_listed_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_listed_owner_t_contract
      WHERE purge_listed_owner_t_contract.tenant_id = purge_listed_owner_t.id AND purge_listed_owner_t_contract.status IS NOT 'ended'))) purge_listed_owner WHERE purge_listed_owner.id = purge_listed_store.tenant_id)))))) AND NEW.id IS OLD.id AND (NEW.title IS OLD.title OR NEW.title IS '') AND NEW.message_type IS OLD.message_type AND (NEW.message_content IS OLD.message_content OR NEW.message_content IS '') AND NEW.target_type IS OLD.target_type AND NEW.target_tag_id IS OLD.target_tag_id AND NEW.status IS OLD.status AND NEW.scheduled_at IS OLD.scheduled_at AND NEW.sent_at IS OLD.sent_at AND NEW.total_count IS OLD.total_count AND NEW.success_count IS OLD.success_count AND NEW.created_at IS OLD.created_at AND NEW.line_account_id IS OLD.line_account_id AND (NEW.alt_text IS OLD.alt_text OR NEW.alt_text IS NULL) AND (NEW.line_request_id IS OLD.line_request_id OR NEW.line_request_id IS NULL) AND (NEW.aggregation_unit IS OLD.aggregation_unit OR NEW.aggregation_unit IS NULL) AND NEW.batch_offset IS OLD.batch_offset AND (NEW.segment_conditions IS OLD.segment_conditions OR NEW.segment_conditions IS NULL) AND (NEW.account_ids IS OLD.account_ids OR NEW.account_ids IS NULL) AND (NEW.dedup_priority IS OLD.dedup_priority OR NEW.dedup_priority IS NULL) AND (NEW.failed_account_ids IS OLD.failed_account_ids OR NEW.failed_account_ids IS NULL) AND (NEW.dedup_progress IS OLD.dedup_progress OR NEW.dedup_progress IS NULL) AND NEW.batch_lock_at IS OLD.batch_lock_at AND NEW.track_links IS OLD.track_links AND (NEW.message_bubbles_json IS OLD.message_bubbles_json OR NEW.message_bubbles_json IS NULL) AND NEW.stealth_spread_minutes IS OLD.stealth_spread_minutes AND NEW.folder_id IS OLD.folder_id AND NEW.measure_opens IS OLD.measure_opens AND (NEW.internal_memo IS OLD.internal_memo OR NEW.internal_memo IS NULL) AND NEW.draft_step IS OLD.draft_step AND (NEW.draft_payload_json IS OLD.draft_payload_json OR NEW.draft_payload_json IS NULL) AND (NEW.message_options_json IS OLD.message_options_json OR NEW.message_options_json IS NULL) AND NEW.after_action_version_id IS OLD.after_action_version_id AND NEW.lock_version IS OLD.lock_version AND NEW.stopped_at IS OLD.stopped_at AND (NEW.stopped_by IS OLD.stopped_by OR NEW.stopped_by IS NULL) AND NEW.send_attempt_no IS OLD.send_attempt_no AND (NEW.common_var_snapshot IS OLD.common_var_snapshot OR NEW.common_var_snapshot IS NULL) AND NEW.common_var_snapshot_at IS OLD.common_var_snapshot_at AND (NEW.approval_status IS OLD.approval_status OR NEW.approval_status IS '') AND (NEW.approval_requested_by_staff_id IS OLD.approval_requested_by_staff_id OR NEW.approval_requested_by_staff_id IS NULL) AND NEW.approval_requested_at IS OLD.approval_requested_at AND (NEW.approval_approver_staff_id IS OLD.approval_approver_staff_id OR NEW.approval_approver_staff_id IS NULL) AND (NEW.approval_note IS OLD.approval_note OR NEW.approval_note IS NULL) AND (NEW.approval_decided_by_staff_id IS OLD.approval_decided_by_staff_id OR NEW.approval_decided_by_staff_id IS NULL) AND NEW.approval_decided_at IS OLD.approval_decided_at AND (NEW.approval_reject_reason IS OLD.approval_reject_reason OR NEW.approval_reject_reason IS NULL) AND NEW.approval_confirmed_count IS OLD.approval_confirmed_count AND NEW.hq_run_id IS OLD.hq_run_id AND NEW.correction_of_broadcast_id IS OLD.correction_of_broadcast_id AND NEW.sender_id IS OLD.sender_id AND (NEW.sender_snapshot_json IS OLD.sender_snapshot_json OR NEW.sender_snapshot_json IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'ab_test_active'); END;

DROP TRIGGER IF EXISTS ab_block_standard_send;

CREATE TRIGGER ab_block_standard_send BEFORE UPDATE OF status ON broadcasts
WHEN (NEW.status IN('sending','scheduled') AND EXISTS(SELECT 1 FROM broadcast_ab_tests WHERE broadcast_id=NEW.id)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='broadcasts' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM broadcasts WHERE broadcasts.rowid=OLD.rowid AND (broadcasts.id IN (
      WITH target(tenant_id) AS (SELECT g.tenant_id)
      SELECT b.id FROM broadcasts b WHERE b.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id=(SELECT tenant_id FROM target))
        AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(b.account_ids) THEN b.account_ids ELSE '[]' END) purge_listed
    JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
    WHERE purge_listed_store.tenant_id IS NOT (SELECT tenant_id FROM target)
      AND NOT EXISTS (SELECT 1 FROM (SELECT purge_listed_owner_t.id FROM tenants purge_listed_owner_t WHERE (purge_listed_owner_t.data_purged_at IS NOT NULL
    AND (purge_listed_owner_t.plan_status = 'canceled'
      OR (purge_listed_owner_t.plan_status = 'trialing' AND julianday(purge_listed_owner_t.trial_ends_at) <= julianday(purge_listed_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_listed_owner_t_contract
      WHERE purge_listed_owner_t_contract.tenant_id = purge_listed_owner_t.id AND purge_listed_owner_t_contract.status IS NOT 'ended'))) purge_listed_owner WHERE purge_listed_owner.id = purge_listed_store.tenant_id))
      UNION ALL
      SELECT b.id FROM broadcasts b WHERE b.target_type='multi-account-dedup' AND b.line_account_id IS NULL
        AND json_type(b.account_ids)='array'
        AND EXISTS (SELECT 1 FROM json_each(b.account_ids) a JOIN line_accounts l ON l.id=a.value WHERE l.tenant_id=(SELECT tenant_id FROM target))
        AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(b.account_ids) THEN b.account_ids ELSE '[]' END) purge_listed
    JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
    WHERE purge_listed_store.tenant_id IS NOT (SELECT tenant_id FROM target)
      AND NOT EXISTS (SELECT 1 FROM (SELECT purge_listed_owner_t.id FROM tenants purge_listed_owner_t WHERE (purge_listed_owner_t.data_purged_at IS NOT NULL
    AND (purge_listed_owner_t.plan_status = 'canceled'
      OR (purge_listed_owner_t.plan_status = 'trialing' AND julianday(purge_listed_owner_t.trial_ends_at) <= julianday(purge_listed_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_listed_owner_t_contract
      WHERE purge_listed_owner_t_contract.tenant_id = purge_listed_owner_t.id AND purge_listed_owner_t_contract.status IS NOT 'ended'))) purge_listed_owner WHERE purge_listed_owner.id = purge_listed_store.tenant_id))
      UNION ALL
      SELECT b.id FROM broadcasts b WHERE (b.line_account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM line_accounts purge_main
      WHERE purge_main.id = b.line_account_id
        AND (purge_main.tenant_id IS (SELECT tenant_id FROM target) OR NOT EXISTS (SELECT 1 FROM (SELECT purge_main_owner_t.id FROM tenants purge_main_owner_t WHERE (purge_main_owner_t.data_purged_at IS NOT NULL
    AND (purge_main_owner_t.plan_status = 'canceled'
      OR (purge_main_owner_t.plan_status = 'trialing' AND julianday(purge_main_owner_t.trial_ends_at) <= julianday(purge_main_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_main_owner_t_contract
      WHERE purge_main_owner_t_contract.tenant_id = purge_main_owner_t.id AND purge_main_owner_t_contract.status IS NOT 'ended'))) purge_main_owner
          WHERE purge_main_owner.id = purge_main.tenant_id))))
        AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(b.account_ids) THEN b.account_ids ELSE '[]' END) purge_listed
      JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
      WHERE purge_listed_store.tenant_id = (SELECT tenant_id FROM target))
        AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(b.account_ids) THEN b.account_ids ELSE '[]' END) purge_listed
    JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
    WHERE purge_listed_store.tenant_id IS NOT (SELECT tenant_id FROM target)
      AND NOT EXISTS (SELECT 1 FROM (SELECT purge_listed_owner_t.id FROM tenants purge_listed_owner_t WHERE (purge_listed_owner_t.data_purged_at IS NOT NULL
    AND (purge_listed_owner_t.plan_status = 'canceled'
      OR (purge_listed_owner_t.plan_status = 'trialing' AND julianday(purge_listed_owner_t.trial_ends_at) <= julianday(purge_listed_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_listed_owner_t_contract
      WHERE purge_listed_owner_t_contract.tenant_id = purge_listed_owner_t.id AND purge_listed_owner_t_contract.status IS NOT 'ended'))) purge_listed_owner WHERE purge_listed_owner.id = purge_listed_store.tenant_id)))))) AND NEW.id IS OLD.id AND (NEW.title IS OLD.title OR NEW.title IS '') AND NEW.message_type IS OLD.message_type AND (NEW.message_content IS OLD.message_content OR NEW.message_content IS '') AND NEW.target_type IS OLD.target_type AND NEW.target_tag_id IS OLD.target_tag_id AND NEW.status IS OLD.status AND NEW.scheduled_at IS OLD.scheduled_at AND NEW.sent_at IS OLD.sent_at AND NEW.total_count IS OLD.total_count AND NEW.success_count IS OLD.success_count AND NEW.created_at IS OLD.created_at AND NEW.line_account_id IS OLD.line_account_id AND (NEW.alt_text IS OLD.alt_text OR NEW.alt_text IS NULL) AND (NEW.line_request_id IS OLD.line_request_id OR NEW.line_request_id IS NULL) AND (NEW.aggregation_unit IS OLD.aggregation_unit OR NEW.aggregation_unit IS NULL) AND NEW.batch_offset IS OLD.batch_offset AND (NEW.segment_conditions IS OLD.segment_conditions OR NEW.segment_conditions IS NULL) AND (NEW.account_ids IS OLD.account_ids OR NEW.account_ids IS NULL) AND (NEW.dedup_priority IS OLD.dedup_priority OR NEW.dedup_priority IS NULL) AND (NEW.failed_account_ids IS OLD.failed_account_ids OR NEW.failed_account_ids IS NULL) AND (NEW.dedup_progress IS OLD.dedup_progress OR NEW.dedup_progress IS NULL) AND NEW.batch_lock_at IS OLD.batch_lock_at AND NEW.track_links IS OLD.track_links AND (NEW.message_bubbles_json IS OLD.message_bubbles_json OR NEW.message_bubbles_json IS NULL) AND NEW.stealth_spread_minutes IS OLD.stealth_spread_minutes AND NEW.folder_id IS OLD.folder_id AND NEW.measure_opens IS OLD.measure_opens AND (NEW.internal_memo IS OLD.internal_memo OR NEW.internal_memo IS NULL) AND NEW.draft_step IS OLD.draft_step AND (NEW.draft_payload_json IS OLD.draft_payload_json OR NEW.draft_payload_json IS NULL) AND (NEW.message_options_json IS OLD.message_options_json OR NEW.message_options_json IS NULL) AND NEW.after_action_version_id IS OLD.after_action_version_id AND NEW.lock_version IS OLD.lock_version AND NEW.stopped_at IS OLD.stopped_at AND (NEW.stopped_by IS OLD.stopped_by OR NEW.stopped_by IS NULL) AND NEW.send_attempt_no IS OLD.send_attempt_no AND (NEW.common_var_snapshot IS OLD.common_var_snapshot OR NEW.common_var_snapshot IS NULL) AND NEW.common_var_snapshot_at IS OLD.common_var_snapshot_at AND (NEW.approval_status IS OLD.approval_status OR NEW.approval_status IS '') AND (NEW.approval_requested_by_staff_id IS OLD.approval_requested_by_staff_id OR NEW.approval_requested_by_staff_id IS NULL) AND NEW.approval_requested_at IS OLD.approval_requested_at AND (NEW.approval_approver_staff_id IS OLD.approval_approver_staff_id OR NEW.approval_approver_staff_id IS NULL) AND (NEW.approval_note IS OLD.approval_note OR NEW.approval_note IS NULL) AND (NEW.approval_decided_by_staff_id IS OLD.approval_decided_by_staff_id OR NEW.approval_decided_by_staff_id IS NULL) AND NEW.approval_decided_at IS OLD.approval_decided_at AND (NEW.approval_reject_reason IS OLD.approval_reject_reason OR NEW.approval_reject_reason IS NULL) AND NEW.approval_confirmed_count IS OLD.approval_confirmed_count AND NEW.hq_run_id IS OLD.hq_run_id AND NEW.correction_of_broadcast_id IS OLD.correction_of_broadcast_id AND NEW.sender_id IS OLD.sender_id AND (NEW.sender_snapshot_json IS OLD.sender_snapshot_json OR NEW.sender_snapshot_json IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'ab_test_requires_test_transport'); END;

DROP TRIGGER IF EXISTS affiliate_offers_folder_update;

CREATE TRIGGER affiliate_offers_folder_update BEFORE UPDATE OF folder_id,line_account_id ON affiliate_offers
WHEN (NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM folders WHERE id=NEW.folder_id AND kind='affiliate_offer' AND account_id=NEW.line_account_id)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='affiliate_offers' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM affiliate_offers WHERE affiliate_offers.rowid=OLD.rowid AND (affiliate_offers.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND NEW.reward_amount IS OLD.reward_amount AND NEW.reward_miles IS OLD.reward_miles AND NEW.mileage_program_id IS OLD.mileage_program_id AND NEW.line_account_id IS OLD.line_account_id AND NEW.tag_id IS OLD.tag_id AND NEW.scenario_id IS OLD.scenario_id AND NEW.is_active IS OLD.is_active AND NEW.created_at IS OLD.created_at AND (NEW.operation_id IS OLD.operation_id OR NEW.operation_id IS NULL) AND NEW.folder_id IS OLD.folder_id),0)
BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

DROP TRIGGER IF EXISTS affiliates_folder_update;

CREATE TRIGGER affiliates_folder_update BEFORE UPDATE OF folder_id,line_account_id ON affiliates
WHEN (NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM folders WHERE id=NEW.folder_id AND kind='affiliate' AND account_id=NEW.line_account_id)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='affiliates' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM affiliates WHERE affiliates.rowid=OLD.rowid AND (affiliates.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.code IS OLD.code OR (NEW.code GLOB 'purged:*' AND length(NEW.code)=39 AND substr(NEW.code,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.commission_rate IS OLD.commission_rate AND NEW.is_active IS OLD.is_active AND NEW.friend_id IS OLD.friend_id AND NEW.created_at IS OLD.created_at AND (NEW.email IS OLD.email OR NEW.email IS NULL) AND NEW.hold_days IS OLD.hold_days AND (NEW.payout_cycle IS OLD.payout_cycle OR NEW.payout_cycle IS NULL) AND NEW.notify_on_conversion IS OLD.notify_on_conversion AND NEW.tenant_id IS OLD.tenant_id AND NEW.line_account_id IS OLD.line_account_id AND NEW.lifecycle_status IS OLD.lifecycle_status AND NEW.archived_at IS OLD.archived_at AND (NEW.operation_id IS OLD.operation_id OR NEW.operation_id IS NULL) AND NEW.reward_mode IS OLD.reward_mode AND NEW.folder_id IS OLD.folder_id),0)
BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

DROP TRIGGER IF EXISTS automation_definitions_folder_update;

CREATE TRIGGER automation_definitions_folder_update BEFORE UPDATE OF folder_id, line_account_id ON automation_definitions
WHEN (NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.folder_id AND kind = 'automation' AND account_id = NEW.line_account_id
)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='automation_definitions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM automation_definitions WHERE automation_definitions.rowid=OLD.rowid AND (automation_definitions.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND NEW.status IS OLD.status AND NEW.priority IS OLD.priority AND NEW.current_draft_version_id IS OLD.current_draft_version_id AND NEW.current_published_version_id IS OLD.current_published_version_id AND (NEW.legacy_automation_id IS OLD.legacy_automation_id OR NEW.legacy_automation_id IS NULL) AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.archived_at IS OLD.archived_at AND NEW.folder_id IS OLD.folder_id AND NEW.confirmation_revision IS OLD.confirmation_revision),0)
BEGIN SELECT RAISE(ABORT, 'folder_assignment_invalid'); END;

DROP TRIGGER IF EXISTS banner_images_folder_update;

CREATE TRIGGER banner_images_folder_update BEFORE UPDATE OF folder_id,tenant_id ON banner_images
WHEN (NEW.folder_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hq_banner_folders WHERE id=NEW.folder_id AND tenant_id=NEW.tenant_id AND kind='image' AND archived_at IS NULL)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='banner_images' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM banner_images WHERE banner_images.rowid=OLD.rowid AND (banner_images.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.project_id IS OLD.project_id AND NEW.generation_id IS OLD.generation_id AND NEW.media_id IS OLD.media_id AND NEW.sequence IS OLD.sequence AND NEW.source IS OLD.source AND (NEW.parent_image_id IS OLD.parent_image_id OR NEW.parent_image_id IS NULL) AND NEW.is_favorite IS OLD.is_favorite AND NEW.deleted_at IS OLD.deleted_at AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.folder_id IS OLD.folder_id),0)
BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

DROP TRIGGER IF EXISTS banner_projects_folder_update;

CREATE TRIGGER banner_projects_folder_update BEFORE UPDATE OF folder_id,tenant_id ON banner_projects
WHEN (NEW.folder_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hq_banner_folders WHERE id=NEW.folder_id AND tenant_id=NEW.tenant_id AND kind='project' AND archived_at IS NULL)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='banner_projects' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM banner_projects WHERE banner_projects.rowid=OLD.rowid AND (banner_projects.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS '') AND NEW.is_favorite IS OLD.is_favorite AND NEW.archived_at IS OLD.archived_at AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.folder_id IS OLD.folder_id),0)
BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

DROP TRIGGER IF EXISTS booking_entitlement_month_change;

CREATE TRIGGER booking_entitlement_month_change BEFORE UPDATE OF starts_at ON bookings
WHEN (EXISTS(SELECT 1 FROM booking_entitlement_uses u JOIN booking_entitlements e ON e.id=u.entitlement_id WHERE u.booking_id=NEW.id AND e.kind='monthly' AND (julianday(NEW.starts_at)<julianday(u.period_start) OR julianday(NEW.starts_at)>=julianday(u.period_end)))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='bookings' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM bookings WHERE bookings.rowid=OLD.rowid AND (bookings.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.friend_id IS OLD.friend_id AND NEW.booking_customer_id IS OLD.booking_customer_id AND NEW.staff_id IS OLD.staff_id AND NEW.menu_id IS OLD.menu_id AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.block_ends_at IS OLD.block_ends_at AND NEW.status IS OLD.status AND (NEW.customer_note IS OLD.customer_note OR NEW.customer_note IS NULL) AND (NEW.internal_note IS OLD.internal_note OR NEW.internal_note IS NULL) AND NEW.price_at_booking IS OLD.price_at_booking AND NEW.requested_at IS OLD.requested_at AND NEW.decided_at IS OLD.decided_at AND (NEW.decided_by_staff_id IS OLD.decided_by_staff_id OR NEW.decided_by_staff_id IS NULL) AND (NEW.external_event_id IS OLD.external_event_id OR NEW.external_event_id IS NULL) AND (NEW.external_calendar_id IS OLD.external_calendar_id OR NEW.external_calendar_id IS NULL) AND NEW.source IS OLD.source AND NEW.created_by_staff_id IS OLD.created_by_staff_id AND NEW.updated_by_staff_id IS OLD.updated_by_staff_id AND NEW.lock_version IS OLD.lock_version AND (NEW.notification_policy_snapshot IS OLD.notification_policy_snapshot OR NEW.notification_policy_snapshot IS '') AND NEW.cancelled_at IS OLD.cancelled_at AND NEW.completed_at IS OLD.completed_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.menu_version_number IS OLD.menu_version_number AND (NEW.menu_snapshot_json IS OLD.menu_snapshot_json OR NEW.menu_snapshot_json IS NULL) AND (NEW.cancel_claim_id IS OLD.cancel_claim_id OR NEW.cancel_claim_id IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.meeting_mode IS OLD.meeting_mode AND (NEW.meeting_url IS OLD.meeting_url OR NEW.meeting_url IS NULL) AND (NEW.meeting_location IS OLD.meeting_location OR NEW.meeting_location IS NULL) AND NEW.consultation_outcome IS OLD.consultation_outcome AND NEW.outcome_recorded_at IS OLD.outcome_recorded_at AND (NEW.outcome_recorded_by IS OLD.outcome_recorded_by OR NEW.outcome_recorded_by IS NULL) AND (NEW.cancellation_reason IS OLD.cancellation_reason OR NEW.cancellation_reason IS NULL) AND NEW.designation IS OLD.designation AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.policy_snapshot_json IS OLD.policy_snapshot_json OR NEW.policy_snapshot_json IS NULL) AND NEW.meeting_url_source IS OLD.meeting_url_source AND NEW.nominated IS OLD.nominated AND NEW.nomination_fee_at_booking IS OLD.nomination_fee_at_booking AND NEW.series_id IS OLD.series_id AND NEW.series_index IS OLD.series_index AND NEW.routing_rule_index IS OLD.routing_rule_index AND NEW.routing_form_version_id IS OLD.routing_form_version_id AND NEW.group_id IS OLD.group_id AND (NEW.person_label IS OLD.person_label OR NEW.person_label IS NULL) AND NEW.group_index IS OLD.group_index AND (NEW.deposit_snapshot_json IS OLD.deposit_snapshot_json OR NEW.deposit_snapshot_json IS NULL) AND NEW.booking_payment_method_id IS OLD.booking_payment_method_id AND NEW.confirmation_revision IS OLD.confirmation_revision),0)
BEGIN  SELECT RAISE(ABORT,'entitlement_month_change'); END;

DROP TRIGGER IF EXISTS booking_entitlement_reschedule;

CREATE TRIGGER booking_entitlement_reschedule BEFORE UPDATE OF starts_at,menu_id,friend_id,line_account_id ON bookings
WHEN (EXISTS(SELECT 1 FROM booking_entitlement_uses u JOIN booking_entitlements e ON e.id=u.entitlement_id WHERE u.booking_id=NEW.id AND (NEW.line_account_id<>e.line_account_id OR NEW.friend_id IS NOT NULL AND NEW.friend_id IS NOT e.friend_id OR e.menu_id IS NOT NULL AND NEW.menu_id<>e.menu_id OR julianday(NEW.starts_at)<julianday(e.valid_from) OR julianday(NEW.starts_at)>=julianday(e.expires_at)))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='bookings' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM bookings WHERE bookings.rowid=OLD.rowid AND (bookings.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.friend_id IS OLD.friend_id AND NEW.booking_customer_id IS OLD.booking_customer_id AND NEW.staff_id IS OLD.staff_id AND NEW.menu_id IS OLD.menu_id AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.block_ends_at IS OLD.block_ends_at AND NEW.status IS OLD.status AND (NEW.customer_note IS OLD.customer_note OR NEW.customer_note IS NULL) AND (NEW.internal_note IS OLD.internal_note OR NEW.internal_note IS NULL) AND NEW.price_at_booking IS OLD.price_at_booking AND NEW.requested_at IS OLD.requested_at AND NEW.decided_at IS OLD.decided_at AND (NEW.decided_by_staff_id IS OLD.decided_by_staff_id OR NEW.decided_by_staff_id IS NULL) AND (NEW.external_event_id IS OLD.external_event_id OR NEW.external_event_id IS NULL) AND (NEW.external_calendar_id IS OLD.external_calendar_id OR NEW.external_calendar_id IS NULL) AND NEW.source IS OLD.source AND NEW.created_by_staff_id IS OLD.created_by_staff_id AND NEW.updated_by_staff_id IS OLD.updated_by_staff_id AND NEW.lock_version IS OLD.lock_version AND (NEW.notification_policy_snapshot IS OLD.notification_policy_snapshot OR NEW.notification_policy_snapshot IS '') AND NEW.cancelled_at IS OLD.cancelled_at AND NEW.completed_at IS OLD.completed_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.menu_version_number IS OLD.menu_version_number AND (NEW.menu_snapshot_json IS OLD.menu_snapshot_json OR NEW.menu_snapshot_json IS NULL) AND (NEW.cancel_claim_id IS OLD.cancel_claim_id OR NEW.cancel_claim_id IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.meeting_mode IS OLD.meeting_mode AND (NEW.meeting_url IS OLD.meeting_url OR NEW.meeting_url IS NULL) AND (NEW.meeting_location IS OLD.meeting_location OR NEW.meeting_location IS NULL) AND NEW.consultation_outcome IS OLD.consultation_outcome AND NEW.outcome_recorded_at IS OLD.outcome_recorded_at AND (NEW.outcome_recorded_by IS OLD.outcome_recorded_by OR NEW.outcome_recorded_by IS NULL) AND (NEW.cancellation_reason IS OLD.cancellation_reason OR NEW.cancellation_reason IS NULL) AND NEW.designation IS OLD.designation AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.policy_snapshot_json IS OLD.policy_snapshot_json OR NEW.policy_snapshot_json IS NULL) AND NEW.meeting_url_source IS OLD.meeting_url_source AND NEW.nominated IS OLD.nominated AND NEW.nomination_fee_at_booking IS OLD.nomination_fee_at_booking AND NEW.series_id IS OLD.series_id AND NEW.series_index IS OLD.series_index AND NEW.routing_rule_index IS OLD.routing_rule_index AND NEW.routing_form_version_id IS OLD.routing_form_version_id AND NEW.group_id IS OLD.group_id AND (NEW.person_label IS OLD.person_label OR NEW.person_label IS NULL) AND NEW.group_index IS OLD.group_index AND (NEW.deposit_snapshot_json IS OLD.deposit_snapshot_json OR NEW.deposit_snapshot_json IS NULL) AND NEW.booking_payment_method_id IS OLD.booking_payment_method_id AND NEW.confirmation_revision IS OLD.confirmation_revision),0)
BEGIN SELECT RAISE(ABORT,'entitlement_unavailable'); END;

DROP TRIGGER IF EXISTS booking_hq_origin_update;

CREATE TRIGGER booking_hq_origin_update BEFORE UPDATE OF hq_template_id,hq_template_version_id ON menus
WHEN (NEW.hq_template_id IS NOT NULL
AND NOT EXISTS(SELECT 1 FROM hq_templates t JOIN hq_template_versions v ON v.template_id=t.id AND v.tenant_id=t.tenant_id JOIN line_accounts a ON a.tenant_id=t.tenant_id WHERE t.id=NEW.hq_template_id AND v.id=NEW.hq_template_version_id AND a.id=NEW.line_account_id)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='menus' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM menus WHERE menus.rowid=OLD.rowid AND (menus.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.name IS OLD.name AND NEW.category_label IS OLD.category_label AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND NEW.duration_minutes IS OLD.duration_minutes AND NEW.buffer_after_minutes IS OLD.buffer_after_minutes AND NEW.base_price IS OLD.base_price AND NEW.sort_order IS OLD.sort_order AND NEW.is_active IS OLD.is_active AND NEW.deleted_at IS OLD.deleted_at AND NEW.auto_tag_id IS OLD.auto_tag_id AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.concurrent_capacity IS OLD.concurrent_capacity AND NEW.booking_window_days IS OLD.booking_window_days AND NEW.cutoff_hours_before IS OLD.cutoff_hours_before AND NEW.cancel_deadline_hours_before IS OLD.cancel_deadline_hours_before AND (NEW.intake_question IS OLD.intake_question OR NEW.intake_question IS NULL) AND NEW.price_mode IS OLD.price_mode AND NEW.version IS OLD.version AND NEW.meeting_mode IS OLD.meeting_mode AND (NEW.meeting_location IS OLD.meeting_location OR NEW.meeting_location IS NULL) AND (NEW.fixed_meeting_url IS OLD.fixed_meeting_url OR NEW.fixed_meeting_url IS NULL) AND NEW.audience_mode IS OLD.audience_mode AND (NEW.audience_tag_ids_json IS OLD.audience_tag_ids_json OR NEW.audience_tag_ids_json IS '[]') AND NEW.customer_recurring_enabled IS OLD.customer_recurring_enabled AND (NEW.recurring_freqs_json IS OLD.recurring_freqs_json OR NEW.recurring_freqs_json IS '{}') AND NEW.recurring_max_count IS OLD.recurring_max_count AND NEW.max_party_size IS OLD.max_party_size AND (NEW.addon_menu_ids_json IS OLD.addon_menu_ids_json OR NEW.addon_menu_ids_json IS '[]') AND NEW.addon_only IS OLD.addon_only AND (NEW.hq_template_id IS OLD.hq_template_id OR NEW.hq_template_id IS NULL) AND (NEW.hq_template_version_id IS OLD.hq_template_version_id OR NEW.hq_template_version_id IS NULL) AND NEW.hq_customized IS OLD.hq_customized AND (NEW.image_url IS OLD.image_url OR NEW.image_url IS NULL) AND (NEW.photo_media_id IS OLD.photo_media_id OR NEW.photo_media_id IS NULL) AND NEW.folder_id IS OLD.folder_id),0)
BEGIN SELECT RAISE(ABORT,'hq_origin_account_mismatch'); END;

DROP TRIGGER IF EXISTS booking_makeup_entitlement_update_guard;

CREATE TRIGGER booking_makeup_entitlement_update_guard
BEFORE UPDATE OF source_event_booking_id ON booking_makeup_credits
WHEN (NEW.source_event_booking_id IS NOT NULL AND (EXISTS(
 SELECT 1 FROM event_booking_entitlement_uses
 WHERE (event_booking_id=NEW.source_event_booking_id OR event_booking_id_history=NEW.source_event_booking_id)
 AND (consumed_at IS NULL OR returned_at IS NOT NULL OR (makeup_credit_id IS NOT NULL AND makeup_credit_id<>NEW.id)))
 OR EXISTS(SELECT 1 FROM booking_makeup_credits WHERE used_event_booking_id=NEW.source_event_booking_id)
 OR EXISTS(SELECT 1 FROM event_bookings WHERE id=NEW.source_event_booking_id AND json_extract(event_snapshot_json,'$.makeupCreditId') IS NOT NULL))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='booking_makeup_credits' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM booking_makeup_credits WHERE booking_makeup_credits.rowid=OLD.rowid AND (booking_makeup_credits.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.friend_id IS OLD.friend_id AND NEW.source_event_booking_id IS OLD.source_event_booking_id AND NEW.source_event_id IS OLD.source_event_id AND NEW.entitlement_id IS OLD.entitlement_id AND NEW.expires_at IS OLD.expires_at AND NEW.status IS OLD.status AND NEW.used_event_booking_id IS OLD.used_event_booking_id AND (NEW.reason IS OLD.reason OR NEW.reason IS NULL) AND (NEW.granted_by IS OLD.granted_by OR NEW.granted_by IS '') AND NEW.version IS OLD.version AND NEW.created_at IS OLD.created_at AND (NEW.rule_snapshot_json IS OLD.rule_snapshot_json OR NEW.rule_snapshot_json IS '{}') AND (NEW.use_idempotency_key IS OLD.use_idempotency_key OR NEW.use_idempotency_key IS NULL) AND (NEW.use_request_json IS OLD.use_request_json OR NEW.use_request_json IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'makeup_entitlement_conflict'); END;

DROP TRIGGER IF EXISTS booking_menu_photo_guard_update;

CREATE TRIGGER booking_menu_photo_guard_update BEFORE UPDATE ON menus
WHEN (1) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='menus' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM menus WHERE menus.rowid=OLD.rowid AND (menus.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.name IS OLD.name AND NEW.category_label IS OLD.category_label AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND NEW.duration_minutes IS OLD.duration_minutes AND NEW.buffer_after_minutes IS OLD.buffer_after_minutes AND NEW.base_price IS OLD.base_price AND NEW.sort_order IS OLD.sort_order AND NEW.is_active IS OLD.is_active AND NEW.deleted_at IS OLD.deleted_at AND NEW.auto_tag_id IS OLD.auto_tag_id AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.concurrent_capacity IS OLD.concurrent_capacity AND NEW.booking_window_days IS OLD.booking_window_days AND NEW.cutoff_hours_before IS OLD.cutoff_hours_before AND NEW.cancel_deadline_hours_before IS OLD.cancel_deadline_hours_before AND (NEW.intake_question IS OLD.intake_question OR NEW.intake_question IS NULL) AND NEW.price_mode IS OLD.price_mode AND NEW.version IS OLD.version AND NEW.meeting_mode IS OLD.meeting_mode AND (NEW.meeting_location IS OLD.meeting_location OR NEW.meeting_location IS NULL) AND (NEW.fixed_meeting_url IS OLD.fixed_meeting_url OR NEW.fixed_meeting_url IS NULL) AND NEW.audience_mode IS OLD.audience_mode AND (NEW.audience_tag_ids_json IS OLD.audience_tag_ids_json OR NEW.audience_tag_ids_json IS '[]') AND NEW.customer_recurring_enabled IS OLD.customer_recurring_enabled AND (NEW.recurring_freqs_json IS OLD.recurring_freqs_json OR NEW.recurring_freqs_json IS '{}') AND NEW.recurring_max_count IS OLD.recurring_max_count AND NEW.max_party_size IS OLD.max_party_size AND (NEW.addon_menu_ids_json IS OLD.addon_menu_ids_json OR NEW.addon_menu_ids_json IS '[]') AND NEW.addon_only IS OLD.addon_only AND (NEW.hq_template_id IS OLD.hq_template_id OR NEW.hq_template_id IS NULL) AND (NEW.hq_template_version_id IS OLD.hq_template_version_id OR NEW.hq_template_version_id IS NULL) AND NEW.hq_customized IS OLD.hq_customized AND (NEW.image_url IS OLD.image_url OR NEW.image_url IS NULL) AND (NEW.photo_media_id IS OLD.photo_media_id OR NEW.photo_media_id IS NULL) AND NEW.folder_id IS OLD.folder_id),0)
BEGIN SELECT CASE WHEN NEW.photo_media_id IS NOT NULL AND NEW.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM media WHERE id = NEW.photo_media_id AND line_account_id = NEW.line_account_id AND kind = 'image' AND (archived_at IS NULL OR NEW.photo_media_id IS OLD.photo_media_id)) THEN RAISE(ABORT, 'booking_photo_media_unavailable') END; END;

DROP TRIGGER IF EXISTS booking_monthly_attempt_identity;

CREATE TRIGGER booking_monthly_attempt_identity BEFORE UPDATE ON booking_monthly_attempts
WHEN (NEW.cycle_id IS NOT OLD.cycle_id OR NEW.tenant_id IS NOT OLD.tenant_id OR NEW.account_id IS NOT OLD.account_id  OR NEW.attempt_no IS NOT OLD.attempt_no OR NEW.scheduled_at IS NOT OLD.scheduled_at OR NEW.request_key IS NOT OLD.request_key  OR NEW.payment_method_id IS NOT OLD.payment_method_id OR NEW.payment_method_version IS NOT OLD.payment_method_version  OR NEW.version!=OLD.version+1 OR OLD.state IN('succeeded','failed','canceled') AND NEW.state!=OLD.state) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='booking_monthly_attempts' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM booking_monthly_attempts WHERE booking_monthly_attempts.rowid=OLD.rowid AND (booking_monthly_attempts.account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.cycle_id IS OLD.cycle_id AND NEW.tenant_id IS OLD.tenant_id AND NEW.account_id IS OLD.account_id AND NEW.attempt_no IS OLD.attempt_no AND NEW.scheduled_at IS OLD.scheduled_at AND (NEW.payment_method_id IS OLD.payment_method_id OR NEW.payment_method_id IS '') AND NEW.payment_method_version IS OLD.payment_method_version AND (NEW.request_key IS OLD.request_key OR (NEW.request_key GLOB 'purged:*' AND length(NEW.request_key)=39 AND substr(NEW.request_key,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.state IS OLD.state AND (NEW.error_code IS OLD.error_code OR NEW.error_code IS NULL) AND NEW.started_at IS OLD.started_at AND NEW.finished_at IS OLD.finished_at AND NEW.version IS OLD.version),0)
BEGIN SELECT RAISE(ABORT,'monthly_attempt_conflict'); END;

DROP TRIGGER IF EXISTS booking_monthly_contract_identity;

CREATE TRIGGER booking_monthly_contract_identity BEFORE UPDATE ON booking_monthly_contracts
WHEN (NEW.id IS NOT OLD.id OR NEW.tenant_id IS NOT OLD.tenant_id OR NEW.account_id IS NOT OLD.account_id  OR NEW.friend_id IS NOT OLD.friend_id OR NEW.class_kind IS NOT OLD.class_kind OR NEW.class_id IS NOT OLD.class_id  OR NEW.plan_id IS NOT OLD.plan_id OR NEW.plan_version IS NOT OLD.plan_version OR NEW.amount IS NOT OLD.amount  OR NEW.monthly_limit IS NOT OLD.monthly_limit OR NEW.timezone IS NOT OLD.timezone OR NEW.connected_account IS NOT OLD.connected_account  OR NEW.connection_identity IS NOT OLD.connection_identity OR NEW.consent_version IS NOT OLD.consent_version  OR NEW.consented_at IS NOT OLD.consented_at OR NEW.request_key IS NOT OLD.request_key OR NEW.request_json IS NOT OLD.request_json  OR (OLD.customer_id IS NOT NULL AND NEW.customer_id IS NOT OLD.customer_id)  OR NEW.version!=OLD.version+1  OR (OLD.state='expired' AND NEW.state!=OLD.state)  OR (OLD.state='stopped' AND NEW.state!=OLD.state AND NOT(NEW.state='active' AND OLD.stop_reason='unpaid'    AND NEW.stop_reason IS NULL AND NEW.stop_effective_at IS NULL AND EXISTS(SELECT 1 FROM booking_monthly_cycles y      WHERE y.contract_id=NEW.id AND y.state='paid' AND julianday(y.service_start)<=julianday('now') AND julianday(y.service_end)>julianday('now'))))  OR (OLD.state IN('active','stop_scheduled') AND NEW.state IN('applying','expired'))  OR (OLD.stop_reason IN('member_request','store_request','store_immediate') AND    (NEW.stop_reason IS NOT OLD.stop_reason AND NOT(NEW.stop_reason IS 'store_immediate' AND julianday(NEW.stop_effective_at)<=julianday(OLD.stop_effective_at))     OR NEW.stop_effective_at IS NULL OR julianday(NEW.stop_effective_at)>julianday(OLD.stop_effective_at)))  OR (NEW.state IN('active','stop_scheduled') AND NOT EXISTS(SELECT 1 FROM booking_monthly_active_slots s WHERE s.contract_id=NEW.id))  OR (OLD.state='applying' AND NEW.state IN('active','stop_scheduled') AND NOT EXISTS(SELECT 1 FROM booking_monthly_cycles y WHERE y.contract_id=NEW.id AND y.kind='initial' AND y.state='paid'))  OR (NEW.payment_method_id IS NOT OLD.payment_method_id AND NEW.payment_method_version!=OLD.payment_method_version+1)  OR (OLD.attention_started_at IS NOT NULL AND NEW.attention_started_at IS NOT NULL AND julianday(NEW.attention_started_at)>julianday(OLD.attention_started_at))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='booking_monthly_contracts' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM booking_monthly_contracts WHERE booking_monthly_contracts.rowid=OLD.rowid AND (booking_monthly_contracts.account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.account_id IS OLD.account_id AND NEW.friend_id IS OLD.friend_id AND NEW.class_kind IS OLD.class_kind AND NEW.class_id IS OLD.class_id AND NEW.plan_id IS OLD.plan_id AND NEW.plan_version IS OLD.plan_version AND (NEW.name IS OLD.name OR NEW.name IS '') AND NEW.amount IS OLD.amount AND NEW.currency IS OLD.currency AND NEW.monthly_limit IS OLD.monthly_limit AND NEW.timezone IS OLD.timezone AND NEW.consent_version IS OLD.consent_version AND NEW.consented_at IS OLD.consented_at AND NEW.connected_account IS OLD.connected_account AND NEW.connection_identity IS OLD.connection_identity AND (NEW.customer_id IS OLD.customer_id OR NEW.customer_id IS NULL) AND (NEW.payment_method_id IS OLD.payment_method_id OR NEW.payment_method_id IS NULL) AND NEW.payment_method_version IS OLD.payment_method_version AND (NEW.setup_session_id IS OLD.setup_session_id OR NEW.setup_session_id IS NULL) AND NEW.setup_expires_at IS OLD.setup_expires_at AND NEW.state IS OLD.state AND NEW.stop_reason IS OLD.stop_reason AND NEW.stop_effective_at IS OLD.stop_effective_at AND NEW.service_state IS OLD.service_state AND (NEW.service_reason IS OLD.service_reason OR NEW.service_reason IS '消去済み') AND NEW.attention_episode_id IS OLD.attention_episode_id AND NEW.attention_started_at IS OLD.attention_started_at AND (NEW.request_key IS OLD.request_key OR (NEW.request_key GLOB 'purged:*' AND length(NEW.request_key)=39 AND substr(NEW.request_key,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.request_json IS OLD.request_json OR NEW.request_json IS '{}') AND NEW.test_mode IS OLD.test_mode AND NEW.version IS OLD.version AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT,'monthly_contract_conflict'); END;

DROP TRIGGER IF EXISTS booking_monthly_event_bounds;

CREATE TRIGGER booking_monthly_event_bounds BEFORE UPDATE OF event_booking_id,line_account_id,event_id,slot_id,starts_at,period_start,period_end ON event_booking_entitlement_uses
WHEN (NEW.event_booking_id IS NOT NULL AND EXISTS(SELECT 1 FROM booking_monthly_rights WHERE entitlement_id=NEW.entitlement_id)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='event_booking_entitlement_uses' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM event_booking_entitlement_uses WHERE event_booking_entitlement_uses.rowid=OLD.rowid AND (event_booking_entitlement_uses.entitlement_id IN (SELECT booking_entitlements.id FROM booking_entitlements WHERE booking_entitlements.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.event_booking_id IS OLD.event_booking_id AND NEW.event_booking_id_history IS OLD.event_booking_id_history AND NEW.line_account_id IS OLD.line_account_id AND NEW.event_id IS OLD.event_id AND NEW.slot_id IS OLD.slot_id AND NEW.starts_at IS OLD.starts_at AND NEW.entitlement_id IS OLD.entitlement_id AND NEW.period_start IS OLD.period_start AND NEW.period_end IS OLD.period_end AND NEW.consumed_at IS OLD.consumed_at AND NEW.returned_at IS OLD.returned_at AND NEW.makeup_credit_id IS OLD.makeup_credit_id AND (NEW.operation_key IS OLD.operation_key OR (NEW.operation_key GLOB 'purged:*' AND length(NEW.operation_key)=39 AND substr(NEW.operation_key,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.version IS OLD.version AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM event_bookings b JOIN event_slots s ON s.id=b.slot_id  JOIN booking_monthly_bound_rights v ON v.entitlement_id=NEW.entitlement_id  WHERE b.id=NEW.event_booking_id AND b.line_account_id=NEW.line_account_id AND v.account_id=b.line_account_id AND v.friend_id=b.friend_id  AND v.class_kind='event' AND v.class_id=b.event_id AND NEW.event_id=b.event_id AND NEW.slot_id=s.id  AND julianday(NEW.starts_at)=julianday(s.starts_at) AND julianday(NEW.starts_at)>=julianday(v.service_start) AND julianday(NEW.starts_at)<julianday(v.service_end)  AND julianday(NEW.period_start)=julianday(v.period_start) AND julianday(NEW.period_end)=julianday(v.service_end))  THEN RAISE(ABORT,'entitlement_unavailable') END; END;

DROP TRIGGER IF EXISTS booking_monthly_event_consume;

CREATE TRIGGER booking_monthly_event_consume BEFORE UPDATE OF consumed_at ON event_booking_entitlement_uses
WHEN (EXISTS(SELECT 1 FROM booking_monthly_rights WHERE entitlement_id=NEW.entitlement_id) AND OLD.consumed_at IS NULL AND NEW.consumed_at IS NOT NULL) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='event_booking_entitlement_uses' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM event_booking_entitlement_uses WHERE event_booking_entitlement_uses.rowid=OLD.rowid AND (event_booking_entitlement_uses.entitlement_id IN (SELECT booking_entitlements.id FROM booking_entitlements WHERE booking_entitlements.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.event_booking_id IS OLD.event_booking_id AND NEW.event_booking_id_history IS OLD.event_booking_id_history AND NEW.line_account_id IS OLD.line_account_id AND NEW.event_id IS OLD.event_id AND NEW.slot_id IS OLD.slot_id AND NEW.starts_at IS OLD.starts_at AND NEW.entitlement_id IS OLD.entitlement_id AND NEW.period_start IS OLD.period_start AND NEW.period_end IS OLD.period_end AND NEW.consumed_at IS OLD.consumed_at AND NEW.returned_at IS OLD.returned_at AND NEW.makeup_credit_id IS OLD.makeup_credit_id AND (NEW.operation_key IS OLD.operation_key OR (NEW.operation_key GLOB 'purged:*' AND length(NEW.operation_key)=39 AND substr(NEW.operation_key,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.version IS OLD.version AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM event_bookings b JOIN event_slots s ON s.id=b.slot_id WHERE b.id=NEW.event_booking_id AND EXISTS(  SELECT 1 FROM booking_monthly_available_rights v WHERE v.entitlement_id=NEW.entitlement_id  AND v.account_id=b.line_account_id AND v.friend_id=b.friend_id AND v.class_kind='event' AND v.class_id=b.event_id  AND julianday(s.starts_at)>=julianday(v.service_start) AND julianday(s.starts_at)<julianday(v.service_end)  AND julianday(NEW.period_start)=julianday(v.period_start) AND julianday(NEW.period_end)=julianday(v.service_end)  AND (v.stop_effective_at IS NULL OR julianday(s.starts_at)<julianday(v.stop_effective_at))))  THEN RAISE(ABORT,'entitlement_unavailable') END; END;

DROP TRIGGER IF EXISTS booking_monthly_event_identity;

CREATE TRIGGER booking_monthly_event_identity BEFORE UPDATE ON booking_monthly_event_applications
WHEN (1) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='booking_monthly_event_applications' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM booking_monthly_event_applications WHERE booking_monthly_event_applications.rowid=OLD.rowid AND (booking_monthly_event_applications.account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.source IS OLD.source AND NEW.connected_account IS OLD.connected_account AND NEW.provider_event_id IS OLD.provider_event_id AND (NEW.receipt_id IS OLD.receipt_id OR (NEW.receipt_id GLOB 'purged:*' AND length(NEW.receipt_id)=39 AND substr(NEW.receipt_id,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.payload_digest IS OLD.payload_digest OR (NEW.payload_digest GLOB 'purged:*' AND length(NEW.payload_digest)=64 AND substr(NEW.payload_digest,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.contract_id IS OLD.contract_id AND NEW.cycle_id IS OLD.cycle_id AND NEW.tenant_id IS OLD.tenant_id AND NEW.account_id IS OLD.account_id AND NEW.outcome IS OLD.outcome AND NEW.applied_at IS OLD.applied_at),0)
BEGIN SELECT RAISE(ABORT,'monthly_event_immutable'); END;

DROP TRIGGER IF EXISTS booking_monthly_event_transfer;

CREATE TRIGGER booking_monthly_event_transfer BEFORE UPDATE OF event_booking_id,slot_id,starts_at,period_start,period_end ON event_booking_entitlement_uses
WHEN (NEW.event_booking_id IS NOT OLD.event_booking_id AND NEW.event_booking_id IS NOT NULL  AND EXISTS(SELECT 1 FROM booking_monthly_rights WHERE entitlement_id=NEW.entitlement_id)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='event_booking_entitlement_uses' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM event_booking_entitlement_uses WHERE event_booking_entitlement_uses.rowid=OLD.rowid AND (event_booking_entitlement_uses.entitlement_id IN (SELECT booking_entitlements.id FROM booking_entitlements WHERE booking_entitlements.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.event_booking_id IS OLD.event_booking_id AND NEW.event_booking_id_history IS OLD.event_booking_id_history AND NEW.line_account_id IS OLD.line_account_id AND NEW.event_id IS OLD.event_id AND NEW.slot_id IS OLD.slot_id AND NEW.starts_at IS OLD.starts_at AND NEW.entitlement_id IS OLD.entitlement_id AND NEW.period_start IS OLD.period_start AND NEW.period_end IS OLD.period_end AND NEW.consumed_at IS OLD.consumed_at AND NEW.returned_at IS OLD.returned_at AND NEW.makeup_credit_id IS OLD.makeup_credit_id AND (NEW.operation_key IS OLD.operation_key OR (NEW.operation_key GLOB 'purged:*' AND length(NEW.operation_key)=39 AND substr(NEW.operation_key,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.version IS OLD.version AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM event_bookings b JOIN event_slots s ON s.id=b.slot_id WHERE b.id=NEW.event_booking_id AND EXISTS(  SELECT 1 FROM booking_monthly_available_rights v WHERE v.entitlement_id=NEW.entitlement_id  AND v.account_id=b.line_account_id AND v.friend_id=b.friend_id AND v.class_kind='event' AND v.class_id=b.event_id  AND julianday(s.starts_at)>=julianday(v.service_start) AND julianday(s.starts_at)<julianday(v.service_end)  AND julianday(NEW.period_start)=julianday(v.period_start) AND julianday(NEW.period_end)=julianday(v.service_end)  AND (v.stop_effective_at IS NULL OR julianday(s.starts_at)<julianday(v.stop_effective_at))))  THEN RAISE(ABORT,'entitlement_unavailable') END; END;

DROP TRIGGER IF EXISTS booking_monthly_event_use_identity;

CREATE TRIGGER booking_monthly_event_use_identity BEFORE UPDATE OF entitlement_id ON event_booking_entitlement_uses
WHEN (NEW.entitlement_id IS NOT OLD.entitlement_id AND EXISTS(SELECT 1 FROM booking_monthly_rights WHERE entitlement_id IN(OLD.entitlement_id,NEW.entitlement_id))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='event_booking_entitlement_uses' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM event_booking_entitlement_uses WHERE event_booking_entitlement_uses.rowid=OLD.rowid AND (event_booking_entitlement_uses.entitlement_id IN (SELECT booking_entitlements.id FROM booking_entitlements WHERE booking_entitlements.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.event_booking_id IS OLD.event_booking_id AND NEW.event_booking_id_history IS OLD.event_booking_id_history AND NEW.line_account_id IS OLD.line_account_id AND NEW.event_id IS OLD.event_id AND NEW.slot_id IS OLD.slot_id AND NEW.starts_at IS OLD.starts_at AND NEW.entitlement_id IS OLD.entitlement_id AND NEW.period_start IS OLD.period_start AND NEW.period_end IS OLD.period_end AND NEW.consumed_at IS OLD.consumed_at AND NEW.returned_at IS OLD.returned_at AND NEW.makeup_credit_id IS OLD.makeup_credit_id AND (NEW.operation_key IS OLD.operation_key OR (NEW.operation_key GLOB 'purged:*' AND length(NEW.operation_key)=39 AND substr(NEW.operation_key,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.version IS OLD.version AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT,'entitlement_unavailable'); END;

DROP TRIGGER IF EXISTS booking_monthly_slot_reschedule;

CREATE TRIGGER booking_monthly_slot_reschedule BEFORE UPDATE OF starts_at,event_id ON event_slots
WHEN (EXISTS(SELECT 1 FROM event_booking_entitlement_uses u JOIN booking_monthly_rights r ON r.entitlement_id=u.entitlement_id WHERE u.slot_id=NEW.id AND u.returned_at IS NULL)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='event_slots' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM event_slots WHERE event_slots.rowid=OLD.rowid AND (event_slots.event_id IN (SELECT events.id FROM events WHERE events.rowid IN (
      WITH target(id) AS (SELECT g.tenant_id)
      SELECT purge_own_events.rowid FROM events purge_own_events
      WHERE (purge_own_events.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = (SELECT id FROM target))
          OR ((purge_own_events.line_account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM line_accounts purge_main
      WHERE purge_main.id = purge_own_events.line_account_id
        AND (purge_main.tenant_id IS (SELECT id FROM target) OR NOT EXISTS (SELECT 1 FROM (SELECT purge_main_owner_t.id FROM tenants purge_main_owner_t WHERE (purge_main_owner_t.data_purged_at IS NOT NULL
    AND (purge_main_owner_t.plan_status = 'canceled'
      OR (purge_main_owner_t.plan_status = 'trialing' AND julianday(purge_main_owner_t.trial_ends_at) <= julianday(purge_main_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_main_owner_t_contract
      WHERE purge_main_owner_t_contract.tenant_id = purge_main_owner_t.id AND purge_main_owner_t_contract.status IS NOT 'ended'))) purge_main_owner
          WHERE purge_main_owner.id = purge_main.tenant_id)))) AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(purge_own_events.account_ids) THEN purge_own_events.account_ids ELSE '[]' END) purge_listed
      JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
      WHERE purge_listed_store.tenant_id = (SELECT id FROM target))))
        AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(purge_own_events.account_ids) THEN purge_own_events.account_ids ELSE '[]' END) purge_listed
    JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
    WHERE purge_listed_store.tenant_id IS NOT (SELECT id FROM target)
      AND NOT EXISTS (SELECT 1 FROM (SELECT purge_listed_owner_t.id FROM tenants purge_listed_owner_t WHERE (purge_listed_owner_t.data_purged_at IS NOT NULL
    AND (purge_listed_owner_t.plan_status = 'canceled'
      OR (purge_listed_owner_t.plan_status = 'trialing' AND julianday(purge_listed_owner_t.trial_ends_at) <= julianday(purge_listed_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_listed_owner_t_contract
      WHERE purge_listed_owner_t_contract.tenant_id = purge_listed_owner_t.id AND purge_listed_owner_t_contract.status IS NOT 'ended'))) purge_listed_owner WHERE purge_listed_owner.id = purge_listed_store.tenant_id))))))) AND NEW.id IS OLD.id AND NEW.event_id IS OLD.event_id AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.capacity IS OLD.capacity AND NEW.is_active IS OLD.is_active AND NEW.sort_order IS OLD.sort_order AND NEW.deleted_at IS OLD.deleted_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.version IS OLD.version AND (NEW.client_key IS OLD.client_key OR NEW.client_key IS NULL) AND NEW.instructor_id IS OLD.instructor_id AND NEW.classroom_capacity IS OLD.classroom_capacity AND NEW.online_capacity IS OLD.online_capacity),0)
BEGIN SELECT CASE WHEN EXISTS(SELECT 1 FROM event_booking_entitlement_uses u  WHERE u.slot_id=NEW.id AND u.returned_at IS NULL AND EXISTS(SELECT 1 FROM booking_monthly_rights WHERE entitlement_id=u.entitlement_id)  AND NOT EXISTS(SELECT 1 FROM booking_monthly_bound_rights v WHERE v.entitlement_id=u.entitlement_id  AND v.class_kind='event' AND v.class_id=NEW.event_id AND julianday(NEW.starts_at)>=julianday(v.service_start)  AND julianday(NEW.starts_at)<julianday(v.service_end)))  THEN RAISE(ABORT,'entitlement_unavailable') END; END;

DROP TRIGGER IF EXISTS booking_monthly_use_reschedule;

CREATE TRIGGER booking_monthly_use_reschedule BEFORE UPDATE OF starts_at,menu_id,friend_id,line_account_id ON bookings
WHEN (EXISTS(SELECT 1 FROM booking_entitlement_uses u JOIN booking_monthly_rights r ON r.entitlement_id=u.entitlement_id WHERE u.booking_id=NEW.id AND u.returned_at IS NULL)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='bookings' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM bookings WHERE bookings.rowid=OLD.rowid AND (bookings.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.friend_id IS OLD.friend_id AND NEW.booking_customer_id IS OLD.booking_customer_id AND NEW.staff_id IS OLD.staff_id AND NEW.menu_id IS OLD.menu_id AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.block_ends_at IS OLD.block_ends_at AND NEW.status IS OLD.status AND (NEW.customer_note IS OLD.customer_note OR NEW.customer_note IS NULL) AND (NEW.internal_note IS OLD.internal_note OR NEW.internal_note IS NULL) AND NEW.price_at_booking IS OLD.price_at_booking AND NEW.requested_at IS OLD.requested_at AND NEW.decided_at IS OLD.decided_at AND (NEW.decided_by_staff_id IS OLD.decided_by_staff_id OR NEW.decided_by_staff_id IS NULL) AND (NEW.external_event_id IS OLD.external_event_id OR NEW.external_event_id IS NULL) AND (NEW.external_calendar_id IS OLD.external_calendar_id OR NEW.external_calendar_id IS NULL) AND NEW.source IS OLD.source AND NEW.created_by_staff_id IS OLD.created_by_staff_id AND NEW.updated_by_staff_id IS OLD.updated_by_staff_id AND NEW.lock_version IS OLD.lock_version AND (NEW.notification_policy_snapshot IS OLD.notification_policy_snapshot OR NEW.notification_policy_snapshot IS '') AND NEW.cancelled_at IS OLD.cancelled_at AND NEW.completed_at IS OLD.completed_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.menu_version_number IS OLD.menu_version_number AND (NEW.menu_snapshot_json IS OLD.menu_snapshot_json OR NEW.menu_snapshot_json IS NULL) AND (NEW.cancel_claim_id IS OLD.cancel_claim_id OR NEW.cancel_claim_id IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.meeting_mode IS OLD.meeting_mode AND (NEW.meeting_url IS OLD.meeting_url OR NEW.meeting_url IS NULL) AND (NEW.meeting_location IS OLD.meeting_location OR NEW.meeting_location IS NULL) AND NEW.consultation_outcome IS OLD.consultation_outcome AND NEW.outcome_recorded_at IS OLD.outcome_recorded_at AND (NEW.outcome_recorded_by IS OLD.outcome_recorded_by OR NEW.outcome_recorded_by IS NULL) AND (NEW.cancellation_reason IS OLD.cancellation_reason OR NEW.cancellation_reason IS NULL) AND NEW.designation IS OLD.designation AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.policy_snapshot_json IS OLD.policy_snapshot_json OR NEW.policy_snapshot_json IS NULL) AND NEW.meeting_url_source IS OLD.meeting_url_source AND NEW.nominated IS OLD.nominated AND NEW.nomination_fee_at_booking IS OLD.nomination_fee_at_booking AND NEW.series_id IS OLD.series_id AND NEW.series_index IS OLD.series_index AND NEW.routing_rule_index IS OLD.routing_rule_index AND NEW.routing_form_version_id IS OLD.routing_form_version_id AND NEW.group_id IS OLD.group_id AND (NEW.person_label IS OLD.person_label OR NEW.person_label IS NULL) AND NEW.group_index IS OLD.group_index AND (NEW.deposit_snapshot_json IS OLD.deposit_snapshot_json OR NEW.deposit_snapshot_json IS NULL) AND NEW.booking_payment_method_id IS OLD.booking_payment_method_id AND NEW.confirmation_revision IS OLD.confirmation_revision),0)
BEGIN SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM booking_entitlement_uses u JOIN booking_monthly_bound_rights v ON v.entitlement_id=u.entitlement_id  WHERE u.booking_id=NEW.id AND v.account_id=NEW.line_account_id AND v.friend_id=NEW.friend_id AND v.class_kind='menu' AND v.class_id=NEW.menu_id  AND julianday(NEW.starts_at)>=julianday(v.service_start) AND julianday(NEW.starts_at)<julianday(v.service_end))  THEN RAISE(ABORT,'entitlement_unavailable') END; END;

DROP TRIGGER IF EXISTS booking_staff_photo_guard_update;

CREATE TRIGGER booking_staff_photo_guard_update BEFORE UPDATE ON staff
WHEN (1) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='staff' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM staff WHERE staff.rowid=OLD.rowid AND (staff.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.display_name IS OLD.display_name OR NEW.display_name IS '') AND NEW.role IS OLD.role AND (NEW.profile_image_url IS OLD.profile_image_url OR NEW.profile_image_url IS NULL) AND (NEW.bio IS OLD.bio OR NEW.bio IS NULL) AND NEW.sort_order IS OLD.sort_order AND NEW.is_designation_optional IS OLD.is_designation_optional AND NEW.is_active IS OLD.is_active AND NEW.deleted_at IS OLD.deleted_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.staff_member_id IS OLD.staff_member_id AND (NEW.fixed_meeting_url IS OLD.fixed_meeting_url OR NEW.fixed_meeting_url IS NULL) AND NEW.meeting_url_version IS OLD.meeting_url_version AND NEW.nomination_fee IS OLD.nomination_fee AND (NEW.photo_media_id IS OLD.photo_media_id OR NEW.photo_media_id IS NULL) AND NEW.photo_version IS OLD.photo_version),0)
BEGIN SELECT CASE WHEN NEW.photo_media_id IS NOT NULL AND NEW.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM media WHERE id = NEW.photo_media_id AND line_account_id = NEW.line_account_id AND kind = 'image' AND (archived_at IS NULL OR NEW.photo_media_id IS OLD.photo_media_id)) THEN RAISE(ABORT, 'booking_photo_media_unavailable') END; END;

DROP TRIGGER IF EXISTS booking_stripe_test_charge_balance_guard;

CREATE TRIGGER booking_stripe_test_charge_balance_guard BEFORE UPDATE OF status ON booking_charges
WHEN (NEW.status IN('processing','succeeded') AND EXISTS(
 SELECT 1 FROM booking_charges other WHERE other.booking_id=NEW.booking_id AND other.line_account_id=NEW.line_account_id
 AND other.id<>NEW.id AND other.status IN('processing','unknown','succeeded','refunded')
 AND (NEW.source_operation_id IS NOT NULL OR other.source_operation_id IS NOT NULL))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='booking_charges' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM booking_charges WHERE booking_charges.rowid=OLD.rowid AND (booking_charges.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.booking_id IS OLD.booking_id AND NEW.line_account_id IS OLD.line_account_id AND NEW.kind IS OLD.kind AND NEW.amount IS OLD.amount AND (NEW.policy_snapshot_json IS OLD.policy_snapshot_json OR NEW.policy_snapshot_json IS '{}') AND NEW.status IS OLD.status AND (NEW.reason IS OLD.reason OR NEW.reason IS NULL) AND (NEW.actor_staff_id IS OLD.actor_staff_id OR NEW.actor_staff_id IS NULL) AND NEW.stripe_payment_intent_id IS OLD.stripe_payment_intent_id AND (NEW.idempotency_key IS OLD.idempotency_key OR NEW.idempotency_key IS NULL) AND NEW.version IS OLD.version AND NEW.test_mode IS OLD.test_mode AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.confirmed_at IS OLD.confirmed_at AND NEW.scheduled_at IS OLD.scheduled_at AND NEW.notice_due_at IS OLD.notice_due_at AND NEW.notice_status IS OLD.notice_status AND NEW.source_operation_id IS OLD.source_operation_id),0)
BEGIN SELECT RAISE(ABORT,'stripe_test_booking_charge_conflict'); END;

DROP TRIGGER IF EXISTS booking_stripe_test_refund_guard;

CREATE TRIGGER booking_stripe_test_refund_guard BEFORE UPDATE OF status ON booking_charges
WHEN (OLD.source_operation_id IS NOT NULL AND NEW.status='refunded' AND OLD.status<>'refunded'
 AND NOT EXISTS(SELECT 1 FROM booking_stripe_test_operations o WHERE o.line_account_id=OLD.line_account_id
  AND o.kind='refund' AND o.target_id=OLD.id AND o.status='succeeded')) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='booking_charges' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM booking_charges WHERE booking_charges.rowid=OLD.rowid AND (booking_charges.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.booking_id IS OLD.booking_id AND NEW.line_account_id IS OLD.line_account_id AND NEW.kind IS OLD.kind AND NEW.amount IS OLD.amount AND (NEW.policy_snapshot_json IS OLD.policy_snapshot_json OR NEW.policy_snapshot_json IS '{}') AND NEW.status IS OLD.status AND (NEW.reason IS OLD.reason OR NEW.reason IS NULL) AND (NEW.actor_staff_id IS OLD.actor_staff_id OR NEW.actor_staff_id IS NULL) AND NEW.stripe_payment_intent_id IS OLD.stripe_payment_intent_id AND (NEW.idempotency_key IS OLD.idempotency_key OR NEW.idempotency_key IS NULL) AND NEW.version IS OLD.version AND NEW.test_mode IS OLD.test_mode AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.confirmed_at IS OLD.confirmed_at AND NEW.scheduled_at IS OLD.scheduled_at AND NEW.notice_due_at IS OLD.notice_due_at AND NEW.notice_status IS OLD.notice_status AND NEW.source_operation_id IS OLD.source_operation_id),0)
BEGIN SELECT RAISE(ABORT,'stripe_test_refund_requires_verified_operation'); END;

DROP TRIGGER IF EXISTS booking_waitlist_booking_update;

CREATE TRIGGER booking_waitlist_booking_update BEFORE UPDATE OF staff_id,menu_id,starts_at,block_ends_at,status ON bookings
WHEN (NEW.status IN ('requested','confirmed') AND ((NEW.waitlist_entry_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM booking_waitlist w JOIN bookings b ON b.waitlist_entry_id=w.id WHERE b.id=NEW.id AND w.id=NEW.waitlist_entry_id AND w.status='converted') AND NOT EXISTS(SELECT 1 FROM booking_waitlist w WHERE w.id=NEW.waitlist_entry_id AND w.line_account_id=NEW.line_account_id AND w.friend_id=NEW.friend_id AND w.staff_id=NEW.staff_id AND w.menu_id=NEW.menu_id AND julianday(w.starts_at)=julianday(NEW.starts_at) AND ((w.status='invited' AND julianday(w.hold_expires_at)>julianday('now')) OR (w.status='converted' AND EXISTS(SELECT 1 FROM bookings b WHERE b.id=NEW.id AND b.waitlist_entry_id=w.id))))) OR (EXISTS(SELECT 1 FROM booking_waitlist w WHERE w.line_account_id=NEW.line_account_id AND w.status='invited' AND julianday(w.hold_expires_at)>julianday('now')) AND (EXISTS(SELECT 1 FROM booking_slot_allocations a WHERE a.line_account_id=NEW.line_account_id AND a.id<>NEW.id AND (NEW.waitlist_entry_id IS NULL OR COALESCE(a.waitlist_id,'')<>NEW.waitlist_entry_id) AND a.staff_id=NEW.staff_id AND a.menu_id<>NEW.menu_id AND julianday(a.starts_at)<julianday(NEW.block_ends_at) AND julianday(a.block_ends_at)>julianday(NEW.starts_at)) OR (SELECT COUNT(*) FROM booking_slot_allocations a WHERE a.line_account_id=NEW.line_account_id AND a.id<>NEW.id AND (NEW.waitlist_entry_id IS NULL OR COALESCE(a.waitlist_id,'')<>NEW.waitlist_entry_id) AND a.staff_id=NEW.staff_id AND a.menu_id=NEW.menu_id AND julianday(a.starts_at)<julianday(NEW.block_ends_at) AND julianday(a.block_ends_at)>julianday(NEW.starts_at))>=COALESCE((SELECT concurrent_capacity FROM menus WHERE id=NEW.menu_id),1) OR EXISTS(SELECT 1 FROM booking_menu_resources mr JOIN booking_resources r ON r.id=mr.resource_id WHERE mr.menu_id=NEW.menu_id AND (r.is_active<>1 OR r.line_account_id<>NEW.line_account_id OR mr.quantity+(SELECT COALESCE(SUM(a.quantity),0) FROM booking_slot_resources a WHERE a.line_account_id=NEW.line_account_id AND a.id<>NEW.id AND (NEW.waitlist_entry_id IS NULL OR COALESCE(a.waitlist_id,'')<>NEW.waitlist_entry_id) AND a.resource_id=r.id AND julianday(a.starts_at)<julianday(NEW.block_ends_at) AND julianday(a.block_ends_at)>julianday(NEW.starts_at))>r.capacity)) OR EXISTS(SELECT 1 FROM json_each(COALESCE((SELECT json_group_array(json(value)) FROM booking_waitlist w,json_each(w.capacity_windows_json) WHERE w.line_account_id=NEW.line_account_id AND w.status='invited' AND julianday(w.hold_expires_at)>julianday('now') AND julianday(w.starts_at)<julianday(NEW.block_ends_at) AND julianday(w.block_ends_at)>julianday(NEW.starts_at)),'[]')) win WHERE EXISTS(SELECT 1 FROM (SELECT julianday(json_extract(win.value,'$.start')) point UNION ALL SELECT julianday(a.starts_at) FROM booking_slot_allocations a WHERE a.line_account_id=NEW.line_account_id AND a.id<>NEW.id AND (NEW.waitlist_entry_id IS NULL OR COALESCE(a.waitlist_id,'')<>NEW.waitlist_entry_id) AND julianday(a.starts_at)>julianday(json_extract(win.value,'$.start')) AND julianday(a.starts_at)<julianday(json_extract(win.value,'$.end'))) p WHERE (SELECT COUNT(*) FROM booking_slot_allocations a WHERE a.line_account_id=NEW.line_account_id AND a.id<>NEW.id AND (NEW.waitlist_entry_id IS NULL OR COALESCE(a.waitlist_id,'')<>NEW.waitlist_entry_id) AND julianday(a.starts_at)<=p.point AND julianday(a.block_ends_at)>p.point)>=json_extract(win.value,'$.capacity'))))))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='bookings' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM bookings WHERE bookings.rowid=OLD.rowid AND (bookings.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.friend_id IS OLD.friend_id AND NEW.booking_customer_id IS OLD.booking_customer_id AND NEW.staff_id IS OLD.staff_id AND NEW.menu_id IS OLD.menu_id AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.block_ends_at IS OLD.block_ends_at AND NEW.status IS OLD.status AND (NEW.customer_note IS OLD.customer_note OR NEW.customer_note IS NULL) AND (NEW.internal_note IS OLD.internal_note OR NEW.internal_note IS NULL) AND NEW.price_at_booking IS OLD.price_at_booking AND NEW.requested_at IS OLD.requested_at AND NEW.decided_at IS OLD.decided_at AND (NEW.decided_by_staff_id IS OLD.decided_by_staff_id OR NEW.decided_by_staff_id IS NULL) AND (NEW.external_event_id IS OLD.external_event_id OR NEW.external_event_id IS NULL) AND (NEW.external_calendar_id IS OLD.external_calendar_id OR NEW.external_calendar_id IS NULL) AND NEW.source IS OLD.source AND NEW.created_by_staff_id IS OLD.created_by_staff_id AND NEW.updated_by_staff_id IS OLD.updated_by_staff_id AND NEW.lock_version IS OLD.lock_version AND (NEW.notification_policy_snapshot IS OLD.notification_policy_snapshot OR NEW.notification_policy_snapshot IS '') AND NEW.cancelled_at IS OLD.cancelled_at AND NEW.completed_at IS OLD.completed_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.menu_version_number IS OLD.menu_version_number AND (NEW.menu_snapshot_json IS OLD.menu_snapshot_json OR NEW.menu_snapshot_json IS NULL) AND (NEW.cancel_claim_id IS OLD.cancel_claim_id OR NEW.cancel_claim_id IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.meeting_mode IS OLD.meeting_mode AND (NEW.meeting_url IS OLD.meeting_url OR NEW.meeting_url IS NULL) AND (NEW.meeting_location IS OLD.meeting_location OR NEW.meeting_location IS NULL) AND NEW.consultation_outcome IS OLD.consultation_outcome AND NEW.outcome_recorded_at IS OLD.outcome_recorded_at AND (NEW.outcome_recorded_by IS OLD.outcome_recorded_by OR NEW.outcome_recorded_by IS NULL) AND (NEW.cancellation_reason IS OLD.cancellation_reason OR NEW.cancellation_reason IS NULL) AND NEW.designation IS OLD.designation AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.policy_snapshot_json IS OLD.policy_snapshot_json OR NEW.policy_snapshot_json IS NULL) AND NEW.meeting_url_source IS OLD.meeting_url_source AND NEW.nominated IS OLD.nominated AND NEW.nomination_fee_at_booking IS OLD.nomination_fee_at_booking AND NEW.series_id IS OLD.series_id AND NEW.series_index IS OLD.series_index AND NEW.routing_rule_index IS OLD.routing_rule_index AND NEW.routing_form_version_id IS OLD.routing_form_version_id AND NEW.group_id IS OLD.group_id AND (NEW.person_label IS OLD.person_label OR NEW.person_label IS NULL) AND NEW.group_index IS OLD.group_index AND (NEW.deposit_snapshot_json IS OLD.deposit_snapshot_json OR NEW.deposit_snapshot_json IS NULL) AND NEW.booking_payment_method_id IS OLD.booking_payment_method_id AND NEW.confirmation_revision IS OLD.confirmation_revision),0)
BEGIN SELECT RAISE(ABORT,'waitlist_hold_conflict'); END;

DROP TRIGGER IF EXISTS common_actions_folder_update;

CREATE TRIGGER common_actions_folder_update BEFORE UPDATE OF folder_id, line_account_id ON common_actions
WHEN (NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.folder_id AND kind = 'common_action' AND account_id = NEW.line_account_id
)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='common_actions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM common_actions WHERE common_actions.rowid=OLD.rowid AND (common_actions.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND NEW.status IS OLD.status AND NEW.current_draft_version_id IS OLD.current_draft_version_id AND NEW.current_published_version_id IS OLD.current_published_version_id AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.archived_at IS OLD.archived_at AND (NEW.client_request_key IS OLD.client_request_key OR NEW.client_request_key IS NULL) AND NEW.folder_id IS OLD.folder_id),0)
BEGIN SELECT RAISE(ABORT, 'folder_assignment_invalid'); END;

DROP TRIGGER IF EXISTS conversion_points_folder_update;

CREATE TRIGGER conversion_points_folder_update BEFORE UPDATE OF folder_id, line_account_id ON conversion_points
WHEN (NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.folder_id AND kind = 'conversion' AND account_id = NEW.line_account_id
)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='conversion_points' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM conversion_points WHERE conversion_points.rowid=OLD.rowid AND (conversion_points.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND (NEW.name IS OLD.name OR NEW.name IS '') AND NEW.event_type IS OLD.event_type AND NEW.value IS OLD.value AND NEW.created_at IS OLD.created_at AND NEW.status IS OLD.status AND NEW.stopped_at IS OLD.stopped_at AND NEW.updated_at IS OLD.updated_at AND NEW.measure_method IS OLD.measure_method AND (NEW.target_url IS OLD.target_url OR NEW.target_url IS NULL) AND NEW.count_repeat IS OLD.count_repeat AND NEW.attribution_days IS OLD.attribution_days AND NEW.line_account_id IS OLD.line_account_id AND NEW.version IS OLD.version AND (NEW.source_config_json IS OLD.source_config_json OR NEW.source_config_json IS '{}') AND NEW.deduplication_mode IS OLD.deduplication_mode AND NEW.deduplication_window_days IS OLD.deduplication_window_days AND NEW.value_mode IS OLD.value_mode AND NEW.reversal_policy IS OLD.reversal_policy AND NEW.tenant_id IS OLD.tenant_id AND (NEW.ingest_secret_encrypted IS OLD.ingest_secret_encrypted OR NEW.ingest_secret_encrypted IS NULL) AND NEW.ingest_disabled_at IS OLD.ingest_disabled_at AND NEW.count_anonymous IS OLD.count_anonymous AND NEW.folder_id IS OLD.folder_id),0)
BEGIN SELECT RAISE(ABORT, 'folder_assignment_invalid'); END;

DROP TRIGGER IF EXISTS event_entitlement_consume_guard;

CREATE TRIGGER event_entitlement_consume_guard BEFORE UPDATE OF consumed_at ON event_booking_entitlement_uses
WHEN (OLD.consumed_at IS NULL AND NEW.consumed_at IS NOT NULL) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='event_booking_entitlement_uses' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM event_booking_entitlement_uses WHERE event_booking_entitlement_uses.rowid=OLD.rowid AND (event_booking_entitlement_uses.entitlement_id IN (SELECT booking_entitlements.id FROM booking_entitlements WHERE booking_entitlements.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.event_booking_id IS OLD.event_booking_id AND NEW.event_booking_id_history IS OLD.event_booking_id_history AND NEW.line_account_id IS OLD.line_account_id AND NEW.event_id IS OLD.event_id AND NEW.slot_id IS OLD.slot_id AND NEW.starts_at IS OLD.starts_at AND NEW.entitlement_id IS OLD.entitlement_id AND NEW.period_start IS OLD.period_start AND NEW.period_end IS OLD.period_end AND NEW.consumed_at IS OLD.consumed_at AND NEW.returned_at IS OLD.returned_at AND NEW.makeup_credit_id IS OLD.makeup_credit_id AND (NEW.operation_key IS OLD.operation_key OR (NEW.operation_key GLOB 'purged:*' AND length(NEW.operation_key)=39 AND substr(NEW.operation_key,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.version IS OLD.version AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM event_bookings b JOIN event_slots s ON s.id=b.slot_id JOIN events ev ON ev.id=b.event_id AND ev.line_account_id=b.line_account_id  JOIN booking_entitlements e ON e.id=NEW.entitlement_id JOIN booking_pass_plans p ON p.id=e.plan_id  WHERE b.id=NEW.event_booking_id AND b.line_account_id=NEW.line_account_id AND e.line_account_id=b.line_account_id AND p.line_account_id=b.line_account_id  AND e.friend_id=b.friend_id AND e.menu_id IS NULL AND e.status='active' AND (EXISTS(SELECT 1 FROM booking_monthly_rights mr WHERE mr.entitlement_id=e.id) OR (e.billing_status<>'stopped' AND NOT(e.billing_status='grace' AND julianday(e.grace_until)<=julianday('now'))))  AND b.party_size=1 AND b.event_id=NEW.event_id AND b.slot_id=NEW.slot_id AND julianday(s.starts_at)=julianday(NEW.starts_at)  AND julianday(s.starts_at)>=julianday(e.valid_from) AND julianday(s.starts_at)<julianday(e.expires_at)  AND julianday(s.starts_at)>=julianday(NEW.period_start) AND julianday(s.starts_at)<julianday(NEW.period_end)  AND (EXISTS(SELECT 1 FROM booking_monthly_rights mr WHERE mr.entitlement_id=e.id) OR (p.event_target_scope_json IS NOT NULL AND (json_array_length(p.event_target_scope_json)=0 OR EXISTS(SELECT 1 FROM json_each(p.event_target_scope_json) WHERE value=b.event_id)))) AND b.status='confirmed' AND (e.kind='ticket' AND e.remaining>0 OR e.kind='monthly' AND (COALESCE((SELECT allowance FROM booking_entitlement_month_limits ml WHERE ml.entitlement_id=e.id AND ml.period_start=NEW.period_start),e.monthly_limit) IS NULL OR ((SELECT COUNT(*) FROM booking_entitlement_uses u JOIN bookings b ON b.id=u.booking_id WHERE u.entitlement_id=e.id AND u.consumed_at IS NOT NULL AND u.returned_at IS NULL AND julianday(b.starts_at)>=julianday(NEW.period_start) AND julianday(b.starts_at)<julianday(NEW.period_end)) + (SELECT COUNT(*) FROM event_booking_entitlement_uses u WHERE u.entitlement_id=e.id AND u.consumed_at IS NOT NULL AND u.returned_at IS NULL AND julianday(u.starts_at)>=julianday(NEW.period_start) AND julianday(u.starts_at)<julianday(NEW.period_end)))<COALESCE((SELECT allowance FROM booking_entitlement_month_limits ml WHERE ml.entitlement_id=e.id AND ml.period_start=NEW.period_start),e.monthly_limit)))) THEN RAISE(ABORT,'entitlement_unavailable') END; END;

DROP TRIGGER IF EXISTS event_entitlement_deletion_guard;

CREATE TRIGGER event_entitlement_deletion_guard
BEFORE UPDATE OF consumed_at ON event_booking_entitlement_uses
WHEN (OLD.consumed_at IS NULL AND NEW.consumed_at IS NOT NULL
  AND EXISTS(SELECT 1 FROM operation_audit INDEXED BY booking_entitlement_deletions
    WHERE target_kind='customer_deletion' AND action IN ('deleting','retryable')
      AND id='customer-delete:friend_data:'||friend_id)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='event_booking_entitlement_uses' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM event_booking_entitlement_uses WHERE event_booking_entitlement_uses.rowid=OLD.rowid AND (event_booking_entitlement_uses.entitlement_id IN (SELECT booking_entitlements.id FROM booking_entitlements WHERE booking_entitlements.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.event_booking_id IS OLD.event_booking_id AND NEW.event_booking_id_history IS OLD.event_booking_id_history AND NEW.line_account_id IS OLD.line_account_id AND NEW.event_id IS OLD.event_id AND NEW.slot_id IS OLD.slot_id AND NEW.starts_at IS OLD.starts_at AND NEW.entitlement_id IS OLD.entitlement_id AND NEW.period_start IS OLD.period_start AND NEW.period_end IS OLD.period_end AND NEW.consumed_at IS OLD.consumed_at AND NEW.returned_at IS OLD.returned_at AND NEW.makeup_credit_id IS OLD.makeup_credit_id AND (NEW.operation_key IS OLD.operation_key OR (NEW.operation_key GLOB 'purged:*' AND length(NEW.operation_key)=39 AND substr(NEW.operation_key,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.version IS OLD.version AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM booking_entitlements e JOIN operation_audit d INDEXED BY booking_entitlement_deletions ON d.friend_id=e.friend_id
    WHERE e.id=NEW.entitlement_id AND d.target_kind='customer_deletion' AND d.action IN ('deleting','retryable')
      AND d.id='customer-delete:friend_data:'||d.friend_id
  ) THEN RAISE(ABORT,'entitlement_unavailable') END; END;

DROP TRIGGER IF EXISTS event_entitlement_makeup_update_guard;

CREATE TRIGGER event_entitlement_makeup_update_guard
BEFORE UPDATE OF returned_at,makeup_credit_id ON event_booking_entitlement_uses
WHEN ((NEW.makeup_credit_id IS NOT NULL AND (NEW.consumed_at IS NULL OR NEW.returned_at IS NOT NULL))
 OR (NEW.returned_at IS NOT NULL AND EXISTS(
  SELECT 1 FROM booking_makeup_credits WHERE source_event_booking_id IN(NEW.event_booking_id,NEW.event_booking_id_history)))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='event_booking_entitlement_uses' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM event_booking_entitlement_uses WHERE event_booking_entitlement_uses.rowid=OLD.rowid AND (event_booking_entitlement_uses.entitlement_id IN (SELECT booking_entitlements.id FROM booking_entitlements WHERE booking_entitlements.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.event_booking_id IS OLD.event_booking_id AND NEW.event_booking_id_history IS OLD.event_booking_id_history AND NEW.line_account_id IS OLD.line_account_id AND NEW.event_id IS OLD.event_id AND NEW.slot_id IS OLD.slot_id AND NEW.starts_at IS OLD.starts_at AND NEW.entitlement_id IS OLD.entitlement_id AND NEW.period_start IS OLD.period_start AND NEW.period_end IS OLD.period_end AND NEW.consumed_at IS OLD.consumed_at AND NEW.returned_at IS OLD.returned_at AND NEW.makeup_credit_id IS OLD.makeup_credit_id AND (NEW.operation_key IS OLD.operation_key OR (NEW.operation_key GLOB 'purged:*' AND length(NEW.operation_key)=39 AND substr(NEW.operation_key,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.version IS OLD.version AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT,'makeup_entitlement_conflict'); END;

DROP TRIGGER IF EXISTS event_entitlement_month_change;

CREATE TRIGGER event_entitlement_month_change BEFORE UPDATE OF starts_at ON event_slots
WHEN (EXISTS(SELECT 1 FROM event_booking_entitlement_uses u JOIN booking_entitlements e ON e.id=u.entitlement_id WHERE u.slot_id=NEW.id AND u.returned_at IS NULL AND (julianday(NEW.starts_at)<julianday(e.valid_from) OR julianday(NEW.starts_at)>=julianday(e.expires_at) OR e.kind='monthly' AND (julianday(NEW.starts_at)<julianday(u.period_start) OR julianday(NEW.starts_at)>=julianday(u.period_end))))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='event_slots' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM event_slots WHERE event_slots.rowid=OLD.rowid AND (event_slots.event_id IN (SELECT events.id FROM events WHERE events.rowid IN (
      WITH target(id) AS (SELECT g.tenant_id)
      SELECT purge_own_events.rowid FROM events purge_own_events
      WHERE (purge_own_events.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = (SELECT id FROM target))
          OR ((purge_own_events.line_account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM line_accounts purge_main
      WHERE purge_main.id = purge_own_events.line_account_id
        AND (purge_main.tenant_id IS (SELECT id FROM target) OR NOT EXISTS (SELECT 1 FROM (SELECT purge_main_owner_t.id FROM tenants purge_main_owner_t WHERE (purge_main_owner_t.data_purged_at IS NOT NULL
    AND (purge_main_owner_t.plan_status = 'canceled'
      OR (purge_main_owner_t.plan_status = 'trialing' AND julianday(purge_main_owner_t.trial_ends_at) <= julianday(purge_main_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_main_owner_t_contract
      WHERE purge_main_owner_t_contract.tenant_id = purge_main_owner_t.id AND purge_main_owner_t_contract.status IS NOT 'ended'))) purge_main_owner
          WHERE purge_main_owner.id = purge_main.tenant_id)))) AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(purge_own_events.account_ids) THEN purge_own_events.account_ids ELSE '[]' END) purge_listed
      JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
      WHERE purge_listed_store.tenant_id = (SELECT id FROM target))))
        AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(purge_own_events.account_ids) THEN purge_own_events.account_ids ELSE '[]' END) purge_listed
    JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
    WHERE purge_listed_store.tenant_id IS NOT (SELECT id FROM target)
      AND NOT EXISTS (SELECT 1 FROM (SELECT purge_listed_owner_t.id FROM tenants purge_listed_owner_t WHERE (purge_listed_owner_t.data_purged_at IS NOT NULL
    AND (purge_listed_owner_t.plan_status = 'canceled'
      OR (purge_listed_owner_t.plan_status = 'trialing' AND julianday(purge_listed_owner_t.trial_ends_at) <= julianday(purge_listed_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_listed_owner_t_contract
      WHERE purge_listed_owner_t_contract.tenant_id = purge_listed_owner_t.id AND purge_listed_owner_t_contract.status IS NOT 'ended'))) purge_listed_owner WHERE purge_listed_owner.id = purge_listed_store.tenant_id))))))) AND NEW.id IS OLD.id AND NEW.event_id IS OLD.event_id AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.capacity IS OLD.capacity AND NEW.is_active IS OLD.is_active AND NEW.sort_order IS OLD.sort_order AND NEW.deleted_at IS OLD.deleted_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.version IS OLD.version AND (NEW.client_key IS OLD.client_key OR NEW.client_key IS NULL) AND NEW.instructor_id IS OLD.instructor_id AND NEW.classroom_capacity IS OLD.classroom_capacity AND NEW.online_capacity IS OLD.online_capacity),0)
BEGIN SELECT RAISE(ABORT,'entitlement_month_change'); END;

DROP TRIGGER IF EXISTS event_entitlement_transfer;

CREATE TRIGGER event_entitlement_transfer BEFORE UPDATE OF event_booking_id,slot_id,starts_at,period_start,period_end ON event_booking_entitlement_uses
WHEN (NEW.event_booking_id IS NOT NULL AND NEW.event_booking_id IS NOT OLD.event_booking_id) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='event_booking_entitlement_uses' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM event_booking_entitlement_uses WHERE event_booking_entitlement_uses.rowid=OLD.rowid AND (event_booking_entitlement_uses.entitlement_id IN (SELECT booking_entitlements.id FROM booking_entitlements WHERE booking_entitlements.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.event_booking_id IS OLD.event_booking_id AND NEW.event_booking_id_history IS OLD.event_booking_id_history AND NEW.line_account_id IS OLD.line_account_id AND NEW.event_id IS OLD.event_id AND NEW.slot_id IS OLD.slot_id AND NEW.starts_at IS OLD.starts_at AND NEW.entitlement_id IS OLD.entitlement_id AND NEW.period_start IS OLD.period_start AND NEW.period_end IS OLD.period_end AND NEW.consumed_at IS OLD.consumed_at AND NEW.returned_at IS OLD.returned_at AND NEW.makeup_credit_id IS OLD.makeup_credit_id AND (NEW.operation_key IS OLD.operation_key OR (NEW.operation_key GLOB 'purged:*' AND length(NEW.operation_key)=39 AND substr(NEW.operation_key,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.version IS OLD.version AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM event_bookings b JOIN event_slots s ON s.id=b.slot_id JOIN events ev ON ev.id=b.event_id AND ev.line_account_id=b.line_account_id  JOIN booking_entitlements e ON e.id=NEW.entitlement_id JOIN booking_pass_plans p ON p.id=e.plan_id  WHERE b.id=NEW.event_booking_id AND b.line_account_id=NEW.line_account_id AND e.line_account_id=b.line_account_id AND p.line_account_id=b.line_account_id  AND e.friend_id=b.friend_id AND e.menu_id IS NULL AND e.status='active' AND (EXISTS(SELECT 1 FROM booking_monthly_rights mr WHERE mr.entitlement_id=e.id) OR (e.billing_status<>'stopped' AND NOT(e.billing_status='grace' AND julianday(e.grace_until)<=julianday('now'))))  AND b.party_size=1 AND b.event_id=NEW.event_id AND b.slot_id=NEW.slot_id AND julianday(s.starts_at)=julianday(NEW.starts_at)  AND julianday(s.starts_at)>=julianday(e.valid_from) AND julianday(s.starts_at)<julianday(e.expires_at)  AND julianday(s.starts_at)>=julianday(NEW.period_start) AND julianday(s.starts_at)<julianday(NEW.period_end)  AND (EXISTS(SELECT 1 FROM booking_monthly_rights mr WHERE mr.entitlement_id=e.id) OR (p.event_target_scope_json IS NOT NULL AND (json_array_length(p.event_target_scope_json)=0 OR EXISTS(SELECT 1 FROM json_each(p.event_target_scope_json) WHERE value=b.event_id)))) AND b.status IN('requested','confirmed') AND (e.kind='ticket' OR COALESCE((SELECT allowance FROM booking_entitlement_month_limits ml WHERE ml.entitlement_id=e.id AND ml.period_start=NEW.period_start),e.monthly_limit) IS NULL OR ((SELECT COUNT(*) FROM booking_entitlement_uses u JOIN bookings b ON b.id=u.booking_id WHERE u.entitlement_id=e.id AND u.consumed_at IS NOT NULL AND u.returned_at IS NULL AND julianday(b.starts_at)>=julianday(NEW.period_start) AND julianday(b.starts_at)<julianday(NEW.period_end)) + (SELECT COUNT(*) FROM event_booking_entitlement_uses u WHERE u.entitlement_id=e.id AND u.event_booking_id_history<>OLD.event_booking_id_history AND u.consumed_at IS NOT NULL AND u.returned_at IS NULL AND julianday(u.starts_at)>=julianday(NEW.period_start) AND julianday(u.starts_at)<julianday(NEW.period_end)))<COALESCE((SELECT allowance FROM booking_entitlement_month_limits ml WHERE ml.entitlement_id=e.id AND ml.period_start=NEW.period_start),e.monthly_limit))) THEN RAISE(ABORT,'entitlement_unavailable') END; END;

DROP TRIGGER IF EXISTS event_payment_scope_update;

CREATE TRIGGER event_payment_scope_update BEFORE UPDATE ON event_payment_settings
WHEN (NOT EXISTS(SELECT 1 FROM events e WHERE e.id=NEW.event_id AND e.line_account_id=NEW.line_account_id)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='event_payment_settings' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM event_payment_settings WHERE event_payment_settings.rowid=OLD.rowid AND (event_payment_settings.event_id IN (SELECT events.id FROM events WHERE events.rowid IN (
      WITH target(id) AS (SELECT g.tenant_id)
      SELECT purge_own_events.rowid FROM events purge_own_events
      WHERE (purge_own_events.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = (SELECT id FROM target))
          OR ((purge_own_events.line_account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM line_accounts purge_main
      WHERE purge_main.id = purge_own_events.line_account_id
        AND (purge_main.tenant_id IS (SELECT id FROM target) OR NOT EXISTS (SELECT 1 FROM (SELECT purge_main_owner_t.id FROM tenants purge_main_owner_t WHERE (purge_main_owner_t.data_purged_at IS NOT NULL
    AND (purge_main_owner_t.plan_status = 'canceled'
      OR (purge_main_owner_t.plan_status = 'trialing' AND julianday(purge_main_owner_t.trial_ends_at) <= julianday(purge_main_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_main_owner_t_contract
      WHERE purge_main_owner_t_contract.tenant_id = purge_main_owner_t.id AND purge_main_owner_t_contract.status IS NOT 'ended'))) purge_main_owner
          WHERE purge_main_owner.id = purge_main.tenant_id)))) AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(purge_own_events.account_ids) THEN purge_own_events.account_ids ELSE '[]' END) purge_listed
      JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
      WHERE purge_listed_store.tenant_id = (SELECT id FROM target))))
        AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(purge_own_events.account_ids) THEN purge_own_events.account_ids ELSE '[]' END) purge_listed
    JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
    WHERE purge_listed_store.tenant_id IS NOT (SELECT id FROM target)
      AND NOT EXISTS (SELECT 1 FROM (SELECT purge_listed_owner_t.id FROM tenants purge_listed_owner_t WHERE (purge_listed_owner_t.data_purged_at IS NOT NULL
    AND (purge_listed_owner_t.plan_status = 'canceled'
      OR (purge_listed_owner_t.plan_status = 'trialing' AND julianday(purge_listed_owner_t.trial_ends_at) <= julianday(purge_listed_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_listed_owner_t_contract
      WHERE purge_listed_owner_t_contract.tenant_id = purge_listed_owner_t.id AND purge_listed_owner_t_contract.status IS NOT 'ended'))) purge_listed_owner WHERE purge_listed_owner.id = purge_listed_store.tenant_id))))))) AND NEW.event_id IS OLD.event_id AND NEW.line_account_id IS OLD.line_account_id AND NEW.mode IS OLD.mode AND NEW.unit_price IS OLD.unit_price AND NEW.version IS OLD.version AND (NEW.updated_by IS OLD.updated_by OR NEW.updated_by IS '') AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT,'event_payment_scope_mismatch'); END;

DROP TRIGGER IF EXISTS fixed_friend_field_definition_guard;

CREATE TRIGGER fixed_friend_field_definition_guard BEFORE UPDATE ON friend_fields
WHEN (EXISTS(SELECT 1 FROM friend_fixed_fields WHERE field_id=OLD.id) AND (NEW.name IS NOT OLD.name OR NEW.field_key IS NOT OLD.field_key OR NEW.type IS NOT OLD.type OR NEW.type_v6 IS NOT OLD.type_v6 OR NEW.type_v8 IS NOT OLD.type_v8 OR NEW.folder_id IS NOT NULL OR NEW.is_personal<>1 OR NEW.ec_is_master<>0 OR NEW.status<>'active')) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='friend_fields' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM friend_fields WHERE friend_fields.rowid=OLD.rowid AND (friend_fields.folder_id IN (SELECT folders.id FROM folders WHERE folders.account_id IN (SELECT line_accounts.id FROM line_accounts WHERE line_accounts.tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.folder_id IS OLD.folder_id AND NEW.name IS OLD.name AND NEW.field_key IS OLD.field_key AND NEW.type IS OLD.type AND (NEW.options_json IS OLD.options_json OR NEW.options_json IS NULL) AND (NEW.default_value IS OLD.default_value OR NEW.default_value IS NULL) AND NEW.source IS OLD.source AND NEW.ec_field_path IS OLD.ec_field_path AND NEW.ec_is_master IS OLD.ec_is_master AND NEW.is_personal IS OLD.is_personal AND NEW.is_starred IS OLD.is_starred AND NEW.display_order IS OLD.display_order AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.status IS OLD.status AND NEW.version IS OLD.version AND NEW.type_v6 IS OLD.type_v6 AND NEW.type_v8 IS OLD.type_v8),0)
BEGIN SELECT RAISE(ABORT,'FIXED_FRIEND_FIELD_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS hq_media_account_immutable;

CREATE TRIGGER hq_media_account_immutable BEFORE UPDATE OF line_account_id ON media
WHEN (NEW.line_account_id IS NOT NULL AND EXISTS(SELECT 1 FROM hq_media WHERE media_id=OLD.id)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='media' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM media WHERE media.rowid=OLD.rowid AND (media.rowid IN (
    WITH target(id) AS (SELECT g.tenant_id)
    SELECT m.rowid FROM media m WHERE m.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id=(SELECT id FROM target))
    UNION SELECT m.rowid FROM hq_media h CROSS JOIN media m ON m.id=h.media_id
      WHERE h.tenant_id=(SELECT id FROM target) AND m.line_account_id IS NULL)))) AND NEW.id IS OLD.id AND NEW.folder_id IS OLD.folder_id AND NEW.kind IS OLD.kind AND (NEW.filename IS OLD.filename OR NEW.filename IS '') AND (NEW.mime_type IS OLD.mime_type OR NEW.mime_type IS '') AND NEW.size_bytes IS OLD.size_bytes AND NEW.width IS OLD.width AND NEW.height IS OLD.height AND NEW.duration_ms IS OLD.duration_ms AND (NEW.r2_key IS OLD.r2_key OR (NEW.r2_key GLOB 'purged:*' AND length(NEW.r2_key)=39 AND substr(NEW.r2_key,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.public_url IS OLD.public_url OR NEW.public_url IS NULL) AND (NEW.uploaded_by IS OLD.uploaded_by OR NEW.uploaded_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.line_account_id IS OLD.line_account_id AND NEW.archived_at IS OLD.archived_at AND (NEW.archived_by IS OLD.archived_by OR NEW.archived_by IS NULL) AND (NEW.archive_reason IS OLD.archive_reason OR NEW.archive_reason IS NULL) AND NEW.usage_expires_at IS OLD.usage_expires_at AND (NEW.usage_consent_note IS OLD.usage_consent_note OR NEW.usage_consent_note IS NULL) AND NEW.revision IS OLD.revision),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_OWNER_INVALID'); END;

DROP TRIGGER IF EXISTS hq_media_cleanup_banner_restore;

CREATE TRIGGER hq_media_cleanup_banner_restore BEFORE UPDATE OF deleted_at,media_id ON banner_images
WHEN (NEW.deleted_at IS NULL AND EXISTS(SELECT 1 FROM hq_media_cleanup_jobs WHERE media_id=NEW.media_id AND kind='media' AND (state='deleting' OR (state='manual' AND destructive_started=1)))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='banner_images' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM banner_images WHERE banner_images.rowid=OLD.rowid AND (banner_images.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.project_id IS OLD.project_id AND NEW.generation_id IS OLD.generation_id AND NEW.media_id IS OLD.media_id AND NEW.sequence IS OLD.sequence AND NEW.source IS OLD.source AND (NEW.parent_image_id IS OLD.parent_image_id OR NEW.parent_image_id IS NULL) AND NEW.is_favorite IS OLD.is_favorite AND NEW.deleted_at IS OLD.deleted_at AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.folder_id IS OLD.folder_id),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;

DROP TRIGGER IF EXISTS hq_media_cleanup_media_update;

CREATE TRIGGER hq_media_cleanup_media_update BEFORE UPDATE ON media
WHEN (EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j WHERE j.media_id=OLD.id AND (j.state='deleting' OR (j.state='manual' AND j.destructive_started=1)) AND NOT EXISTS(SELECT 1 FROM hq_media_cleanup_checks c WHERE c.job_id=j.id AND c.lease_token=j.lease_token AND c.code='COMMIT'))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='media' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM media WHERE media.rowid=OLD.rowid AND (media.rowid IN (
    WITH target(id) AS (SELECT g.tenant_id)
    SELECT m.rowid FROM media m WHERE m.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id=(SELECT id FROM target))
    UNION SELECT m.rowid FROM hq_media h CROSS JOIN media m ON m.id=h.media_id
      WHERE h.tenant_id=(SELECT id FROM target) AND m.line_account_id IS NULL)))) AND NEW.id IS OLD.id AND NEW.folder_id IS OLD.folder_id AND NEW.kind IS OLD.kind AND (NEW.filename IS OLD.filename OR NEW.filename IS '') AND (NEW.mime_type IS OLD.mime_type OR NEW.mime_type IS '') AND NEW.size_bytes IS OLD.size_bytes AND NEW.width IS OLD.width AND NEW.height IS OLD.height AND NEW.duration_ms IS OLD.duration_ms AND (NEW.r2_key IS OLD.r2_key OR (NEW.r2_key GLOB 'purged:*' AND length(NEW.r2_key)=39 AND substr(NEW.r2_key,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.public_url IS OLD.public_url OR NEW.public_url IS NULL) AND (NEW.uploaded_by IS OLD.uploaded_by OR NEW.uploaded_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.line_account_id IS OLD.line_account_id AND NEW.archived_at IS OLD.archived_at AND (NEW.archived_by IS OLD.archived_by OR NEW.archived_by IS NULL) AND (NEW.archive_reason IS OLD.archive_reason OR NEW.archive_reason IS NULL) AND NEW.usage_expires_at IS OLD.usage_expires_at AND (NEW.usage_consent_note IS OLD.usage_consent_note OR NEW.usage_consent_note IS NULL) AND NEW.revision IS OLD.revision),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;

DROP TRIGGER IF EXISTS hq_media_cleanup_media_versions_update;

CREATE TRIGGER hq_media_cleanup_media_versions_update BEFORE UPDATE ON media_versions
WHEN (EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j WHERE j.media_id=OLD.media_id AND (j.state='deleting' OR (j.state='manual' AND j.destructive_started=1)) AND NOT EXISTS(SELECT 1 FROM hq_media_cleanup_checks c WHERE c.job_id=j.id AND c.lease_token=j.lease_token AND c.code='COMMIT'))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='media_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM media_versions WHERE media_versions.rowid=OLD.rowid AND (media_versions.media_id IN (SELECT media.id FROM media WHERE media.rowid IN (
    WITH target(id) AS (SELECT g.tenant_id)
    SELECT m.rowid FROM media m WHERE m.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id=(SELECT id FROM target))
    UNION SELECT m.rowid FROM hq_media h CROSS JOIN media m ON m.id=h.media_id
      WHERE h.tenant_id=(SELECT id FROM target) AND m.line_account_id IS NULL))))) AND NEW.id IS OLD.id AND NEW.media_id IS OLD.media_id AND NEW.version_no IS OLD.version_no AND (NEW.r2_key IS OLD.r2_key OR (NEW.r2_key GLOB 'purged:*' AND length(NEW.r2_key)=39 AND substr(NEW.r2_key,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.mime_type IS OLD.mime_type OR NEW.mime_type IS '') AND NEW.size_bytes IS OLD.size_bytes AND NEW.width IS OLD.width AND NEW.height IS OLD.height AND NEW.duration_ms IS OLD.duration_ms AND NEW.page_count IS OLD.page_count AND (NEW.codec IS OLD.codec OR NEW.codec IS NULL) AND (NEW.content_hash IS OLD.content_hash OR NEW.content_hash IS NULL) AND (NEW.etag IS OLD.etag OR NEW.etag IS NULL) AND NEW.scan_status IS OLD.scan_status AND (NEW.scan_result IS OLD.scan_result OR NEW.scan_result IS NULL) AND NEW.scanned_at IS OLD.scanned_at AND (NEW.change_reason IS OLD.change_reason OR NEW.change_reason IS NULL) AND (NEW.uploaded_by IS OLD.uploaded_by OR NEW.uploaded_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.published_at IS OLD.published_at),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;

DROP TRIGGER IF EXISTS hq_media_copy_update;

CREATE TRIGGER hq_media_copy_update BEFORE UPDATE OF id,line_account_id,kind,filename,mime_type,size_bytes,width,height,duration_ms,r2_key,public_url,uploaded_by,created_at ON media
WHEN (EXISTS(SELECT 1 FROM hq_media_readonly_copies WHERE media_id=OLD.id)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='media' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM media WHERE media.rowid=OLD.rowid AND (media.rowid IN (
    WITH target(id) AS (SELECT g.tenant_id)
    SELECT m.rowid FROM media m WHERE m.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id=(SELECT id FROM target))
    UNION SELECT m.rowid FROM hq_media h CROSS JOIN media m ON m.id=h.media_id
      WHERE h.tenant_id=(SELECT id FROM target) AND m.line_account_id IS NULL)))) AND NEW.id IS OLD.id AND NEW.folder_id IS OLD.folder_id AND NEW.kind IS OLD.kind AND (NEW.filename IS OLD.filename OR NEW.filename IS '') AND (NEW.mime_type IS OLD.mime_type OR NEW.mime_type IS '') AND NEW.size_bytes IS OLD.size_bytes AND NEW.width IS OLD.width AND NEW.height IS OLD.height AND NEW.duration_ms IS OLD.duration_ms AND (NEW.r2_key IS OLD.r2_key OR (NEW.r2_key GLOB 'purged:*' AND length(NEW.r2_key)=39 AND substr(NEW.r2_key,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.public_url IS OLD.public_url OR NEW.public_url IS NULL) AND (NEW.uploaded_by IS OLD.uploaded_by OR NEW.uploaded_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.line_account_id IS OLD.line_account_id AND NEW.archived_at IS OLD.archived_at AND (NEW.archived_by IS OLD.archived_by OR NEW.archived_by IS NULL) AND (NEW.archive_reason IS OLD.archive_reason OR NEW.archive_reason IS NULL) AND NEW.usage_expires_at IS OLD.usage_expires_at AND (NEW.usage_consent_note IS OLD.usage_consent_note OR NEW.usage_consent_note IS NULL) AND NEW.revision IS OLD.revision),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_COPY_READ_ONLY'); END;

DROP TRIGGER IF EXISTS hq_media_copy_version_update;

CREATE TRIGGER hq_media_copy_version_update BEFORE UPDATE ON media_versions
WHEN (EXISTS(SELECT 1 FROM hq_media_readonly_copies WHERE media_id=OLD.media_id)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='media_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM media_versions WHERE media_versions.rowid=OLD.rowid AND (media_versions.media_id IN (SELECT media.id FROM media WHERE media.rowid IN (
    WITH target(id) AS (SELECT g.tenant_id)
    SELECT m.rowid FROM media m WHERE m.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id=(SELECT id FROM target))
    UNION SELECT m.rowid FROM hq_media h CROSS JOIN media m ON m.id=h.media_id
      WHERE h.tenant_id=(SELECT id FROM target) AND m.line_account_id IS NULL))))) AND NEW.id IS OLD.id AND NEW.media_id IS OLD.media_id AND NEW.version_no IS OLD.version_no AND (NEW.r2_key IS OLD.r2_key OR (NEW.r2_key GLOB 'purged:*' AND length(NEW.r2_key)=39 AND substr(NEW.r2_key,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.mime_type IS OLD.mime_type OR NEW.mime_type IS '') AND NEW.size_bytes IS OLD.size_bytes AND NEW.width IS OLD.width AND NEW.height IS OLD.height AND NEW.duration_ms IS OLD.duration_ms AND NEW.page_count IS OLD.page_count AND (NEW.codec IS OLD.codec OR NEW.codec IS NULL) AND (NEW.content_hash IS OLD.content_hash OR NEW.content_hash IS NULL) AND (NEW.etag IS OLD.etag OR NEW.etag IS NULL) AND NEW.scan_status IS OLD.scan_status AND (NEW.scan_result IS OLD.scan_result OR NEW.scan_result IS NULL) AND NEW.scanned_at IS OLD.scanned_at AND (NEW.change_reason IS OLD.change_reason OR NEW.change_reason IS NULL) AND (NEW.uploaded_by IS OLD.uploaded_by OR NEW.uploaded_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.published_at IS OLD.published_at),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_COPY_READ_ONLY'); END;

DROP TRIGGER IF EXISTS hq_media_folder_scope_update;

CREATE TRIGGER hq_media_folder_scope_update BEFORE UPDATE OF folder_id, tenant_id ON hq_media
WHEN (NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM hq_media_groups WHERE id = NEW.folder_id AND tenant_id = NEW.tenant_id)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_media' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_media WHERE hq_media.rowid=OLD.rowid AND (hq_media.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.media_id IS OLD.media_id AND NEW.folder_id IS OLD.folder_id AND NEW.source IS OLD.source AND NEW.archived_at IS OLD.archived_at AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at),0)
BEGIN SELECT RAISE(ABORT, 'HQ_MEDIA_FOLDER_SCOPE_INVALID'); END;

DROP TRIGGER IF EXISTS hq_media_owner_update;

CREATE TRIGGER hq_media_owner_update BEFORE UPDATE OF media_id,tenant_id ON hq_media
WHEN (1) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_media' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_media WHERE hq_media.rowid=OLD.rowid AND (hq_media.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.media_id IS OLD.media_id AND NEW.folder_id IS OLD.folder_id AND NEW.source IS OLD.source AND NEW.archived_at IS OLD.archived_at AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_OWNER_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS hq_media_refcheck_banner_images_id_media_id_parent_image_id_update;

CREATE TRIGGER "hq_media_refcheck_banner_images_id_media_id_parent_image_id_update" BEFORE UPDATE OF "id","media_id","parent_image_id" ON "banner_images"
WHEN (EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j WHERE (j.state='deleting' OR(j.state='manual' AND j.destructive_started=1)) AND (NEW.tenant_id=j.tenant_id) AND (EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."id") THEN NEW."id" ELSE json_quote(CAST(NEW."id" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."media_id") THEN NEW."media_id" ELSE json_quote(CAST(NEW."media_id" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."parent_image_id") THEN NEW."parent_image_id" ELSE json_quote(CAST(NEW."parent_image_id" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0)) AND NOT EXISTS(SELECT 1 FROM hq_media_cleanup_checks c WHERE c.job_id=j.id AND c.lease_token=j.lease_token AND c.code='COMMIT'))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='banner_images' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM banner_images WHERE banner_images.rowid=OLD.rowid AND (banner_images.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.project_id IS OLD.project_id AND NEW.generation_id IS OLD.generation_id AND NEW.media_id IS OLD.media_id AND NEW.sequence IS OLD.sequence AND NEW.source IS OLD.source AND (NEW.parent_image_id IS OLD.parent_image_id OR NEW.parent_image_id IS NULL) AND NEW.is_favorite IS OLD.is_favorite AND NEW.deleted_at IS OLD.deleted_at AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.folder_id IS OLD.folder_id),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;

DROP TRIGGER IF EXISTS hq_media_refcheck_form_versions_fields_layout_on_submit_message_content_og_image_url_update;

CREATE TRIGGER "hq_media_refcheck_form_versions_fields_layout_on_submit_message_content_og_image_url_update" BEFORE UPDATE OF "fields","layout","on_submit_message_content","og_image_url" ON "form_versions"
WHEN (EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j WHERE (j.state='deleting' OR(j.state='manual' AND j.destructive_started=1)) AND (NEW.form_id IN(SELECT fa.form_id FROM form_accounts fa JOIN line_accounts a ON a.id=fa.line_account_id WHERE a.tenant_id=j.tenant_id)) AND (EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."fields") THEN NEW."fields" ELSE json_quote(CAST(NEW."fields" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."layout") THEN NEW."layout" ELSE json_quote(CAST(NEW."layout" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."on_submit_message_content") THEN NEW."on_submit_message_content" ELSE json_quote(CAST(NEW."on_submit_message_content" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."og_image_url") THEN NEW."og_image_url" ELSE json_quote(CAST(NEW."og_image_url" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0)) AND NOT EXISTS(SELECT 1 FROM hq_media_cleanup_checks c WHERE c.job_id=j.id AND c.lease_token=j.lease_token AND c.code='COMMIT'))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='form_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM form_versions WHERE form_versions.rowid=OLD.rowid AND (form_versions.form_id IN (SELECT forms.id FROM forms WHERE forms.id IN (
    WITH purge_mine_forms(r) AS (SELECT form_accounts.rowid FROM form_accounts WHERE form_accounts.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))
    SELECT form_accounts.form_id FROM form_accounts WHERE form_accounts.rowid IN (SELECT r FROM purge_mine_forms)
      AND NOT EXISTS (SELECT 1 FROM form_accounts purge_share
        WHERE purge_share.form_id = form_accounts.form_id
          AND purge_share.rowid NOT IN (SELECT r FROM purge_mine_forms))))))) AND NEW.id IS OLD.id AND NEW.form_id IS OLD.form_id AND NEW.version_number IS OLD.version_number AND NEW.source_content_revision IS OLD.source_content_revision AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND (NEW.fields IS OLD.fields OR NEW.fields IS '') AND (NEW.layout IS OLD.layout OR NEW.layout IS NULL) AND (NEW.on_submit_tag_id IS OLD.on_submit_tag_id OR NEW.on_submit_tag_id IS NULL) AND (NEW.on_submit_scenario_id IS OLD.on_submit_scenario_id OR NEW.on_submit_scenario_id IS NULL) AND NEW.on_submit_message_type IS OLD.on_submit_message_type AND (NEW.on_submit_message_content IS OLD.on_submit_message_content OR NEW.on_submit_message_content IS NULL) AND (NEW.on_submit_webhook_url IS OLD.on_submit_webhook_url OR NEW.on_submit_webhook_url IS NULL) AND (NEW.on_submit_webhook_headers IS OLD.on_submit_webhook_headers OR NEW.on_submit_webhook_headers IS NULL) AND (NEW.on_submit_webhook_fail_message IS OLD.on_submit_webhook_fail_message OR NEW.on_submit_webhook_fail_message IS NULL) AND NEW.save_to_metadata IS OLD.save_to_metadata AND (NEW.og_title IS OLD.og_title OR NEW.og_title IS NULL) AND (NEW.og_description IS OLD.og_description OR NEW.og_description IS NULL) AND (NEW.og_image_url IS OLD.og_image_url OR NEW.og_image_url IS NULL) AND NEW.status IS OLD.status AND NEW.published_at IS OLD.published_at AND NEW.created_at IS OLD.created_at),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;

DROP TRIGGER IF EXISTS hq_media_refcheck_forms_fields_layout_on_submit_message_content_og_image_url_update;

CREATE TRIGGER "hq_media_refcheck_forms_fields_layout_on_submit_message_content_og_image_url_update" BEFORE UPDATE OF "fields","layout","on_submit_message_content","og_image_url" ON "forms"
WHEN (EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j WHERE (j.state='deleting' OR(j.state='manual' AND j.destructive_started=1)) AND (NEW.id IN(SELECT fa.form_id FROM form_accounts fa JOIN line_accounts a ON a.id=fa.line_account_id WHERE a.tenant_id=j.tenant_id)) AND (EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."fields") THEN NEW."fields" ELSE json_quote(CAST(NEW."fields" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."layout") THEN NEW."layout" ELSE json_quote(CAST(NEW."layout" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."on_submit_message_content") THEN NEW."on_submit_message_content" ELSE json_quote(CAST(NEW."on_submit_message_content" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."og_image_url") THEN NEW."og_image_url" ELSE json_quote(CAST(NEW."og_image_url" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0)) AND NOT EXISTS(SELECT 1 FROM hq_media_cleanup_checks c WHERE c.job_id=j.id AND c.lease_token=j.lease_token AND c.code='COMMIT'))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='forms' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM forms WHERE forms.rowid=OLD.rowid AND (forms.id IN (
    WITH purge_mine_forms(r) AS (SELECT form_accounts.rowid FROM form_accounts WHERE form_accounts.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))
    SELECT form_accounts.form_id FROM form_accounts WHERE form_accounts.rowid IN (SELECT r FROM purge_mine_forms)
      AND NOT EXISTS (SELECT 1 FROM form_accounts purge_share
        WHERE purge_share.form_id = form_accounts.form_id
          AND purge_share.rowid NOT IN (SELECT r FROM purge_mine_forms)))))) AND NEW.id IS OLD.id AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND (NEW.fields IS OLD.fields OR NEW.fields IS '') AND NEW.on_submit_tag_id IS OLD.on_submit_tag_id AND NEW.on_submit_scenario_id IS OLD.on_submit_scenario_id AND NEW.save_to_metadata IS OLD.save_to_metadata AND NEW.is_active IS OLD.is_active AND NEW.submit_count IS OLD.submit_count AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.on_submit_message_type IS OLD.on_submit_message_type AND (NEW.on_submit_message_content IS OLD.on_submit_message_content OR NEW.on_submit_message_content IS NULL) AND (NEW.on_submit_webhook_url IS OLD.on_submit_webhook_url OR NEW.on_submit_webhook_url IS NULL) AND (NEW.on_submit_webhook_headers IS OLD.on_submit_webhook_headers OR NEW.on_submit_webhook_headers IS NULL) AND (NEW.on_submit_webhook_fail_message IS OLD.on_submit_webhook_fail_message OR NEW.on_submit_webhook_fail_message IS NULL) AND (NEW.og_title IS OLD.og_title OR NEW.og_title IS NULL) AND (NEW.og_description IS OLD.og_description OR NEW.og_description IS NULL) AND (NEW.og_image_url IS OLD.og_image_url OR NEW.og_image_url IS NULL) AND (NEW.layout IS OLD.layout OR NEW.layout IS NULL) AND NEW.status IS OLD.status AND NEW.archived_at IS OLD.archived_at AND NEW.revision IS OLD.revision AND NEW.content_revision IS OLD.content_revision AND NEW.current_published_version_id IS OLD.current_published_version_id AND NEW.folder_id IS OLD.folder_id),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;

DROP TRIGGER IF EXISTS hq_media_refcheck_hq_media_id_media_id_update;

CREATE TRIGGER "hq_media_refcheck_hq_media_id_media_id_update" BEFORE UPDATE OF "id","media_id" ON "hq_media"
WHEN (EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j WHERE (j.state='deleting' OR(j.state='manual' AND j.destructive_started=1)) AND (NEW.tenant_id=j.tenant_id) AND (EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."id") THEN NEW."id" ELSE json_quote(CAST(NEW."id" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."media_id") THEN NEW."media_id" ELSE json_quote(CAST(NEW."media_id" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0)) AND NOT EXISTS(SELECT 1 FROM hq_media_cleanup_checks c WHERE c.job_id=j.id AND c.lease_token=j.lease_token AND c.code='COMMIT'))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_media' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_media WHERE hq_media.rowid=OLD.rowid AND (hq_media.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.media_id IS OLD.media_id AND NEW.folder_id IS OLD.folder_id AND NEW.source IS OLD.source AND NEW.archived_at IS OLD.archived_at AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;

DROP TRIGGER IF EXISTS hq_media_refcheck_hq_media_publications_media_id_r2_key_source_key_update;

CREATE TRIGGER "hq_media_refcheck_hq_media_publications_media_id_r2_key_source_key_update" BEFORE UPDATE OF "media_id","r2_key","source_key" ON "hq_media_publications"
WHEN (EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j WHERE (j.state='deleting' OR(j.state='manual' AND j.destructive_started=1)) AND (NEW.tenant_id=j.tenant_id) AND (EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."media_id") THEN NEW."media_id" ELSE json_quote(CAST(NEW."media_id" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."r2_key") THEN NEW."r2_key" ELSE json_quote(CAST(NEW."r2_key" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."source_key") THEN NEW."source_key" ELSE json_quote(CAST(NEW."source_key" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0)) AND NOT EXISTS(SELECT 1 FROM hq_media_cleanup_checks c WHERE c.job_id=j.id AND c.lease_token=j.lease_token AND c.code='COMMIT'))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_media_publications' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_media_publications WHERE hq_media_publications.rowid=OLD.rowid AND (hq_media_publications.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.media_id IS OLD.media_id AND (NEW.r2_key IS OLD.r2_key OR (NEW.r2_key GLOB 'purged:*' AND length(NEW.r2_key)=39 AND substr(NEW.r2_key,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.source_key IS OLD.source_key OR NEW.source_key IS '') AND NEW.size_bytes IS OLD.size_bytes AND NEW.created_at IS OLD.created_at AND NEW.state IS OLD.state),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;

DROP TRIGGER IF EXISTS hq_media_refcheck_hq_template_preflights_template_version_id_text_override_update;

CREATE TRIGGER "hq_media_refcheck_hq_template_preflights_template_version_id_text_override_update" BEFORE UPDATE OF "template_version_id","text_override" ON "hq_template_preflights"
WHEN (EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j WHERE (j.state='deleting' OR(j.state='manual' AND j.destructive_started=1)) AND (NEW.tenant_id=j.tenant_id) AND (EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."template_version_id") THEN NEW."template_version_id" ELSE json_quote(CAST(NEW."template_version_id" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."text_override") THEN NEW."text_override" ELSE json_quote(CAST(NEW."text_override" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0)) AND NOT EXISTS(SELECT 1 FROM hq_media_cleanup_checks c WHERE c.job_id=j.id AND c.lease_token=j.lease_token AND c.code='COMMIT'))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_template_preflights' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_template_preflights WHERE hq_template_preflights.rowid=OLD.rowid AND (hq_template_preflights.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_id IS OLD.template_id AND NEW.template_version_id IS OLD.template_version_id AND (NEW.target_account_id IS OLD.target_account_id OR (NEW.target_account_id GLOB 'purged:*' AND length(NEW.target_account_id)=39 AND substr(NEW.target_account_id,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.distribution_mode IS OLD.distribution_mode AND (NEW.idempotency_fingerprint IS OLD.idempotency_fingerprint OR (NEW.idempotency_fingerprint GLOB 'purged:*' AND length(NEW.idempotency_fingerprint)=39 AND substr(NEW.idempotency_fingerprint,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.snapshot_token IS OLD.snapshot_token OR (NEW.snapshot_token GLOB 'purged:*' AND length(NEW.snapshot_token)=39 AND substr(NEW.snapshot_token,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.status IS OLD.status AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.expires_at IS OLD.expires_at AND (NEW.text_override IS OLD.text_override OR NEW.text_override IS NULL) AND NEW.initial_insert IS OLD.initial_insert),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;

DROP TRIGGER IF EXISTS hq_media_refcheck_hq_template_versions_definition_json_update;

CREATE TRIGGER "hq_media_refcheck_hq_template_versions_definition_json_update" BEFORE UPDATE OF "definition_json" ON "hq_template_versions"
WHEN (EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j WHERE (j.state='deleting' OR(j.state='manual' AND j.destructive_started=1)) AND (NEW.tenant_id=j.tenant_id) AND (EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."definition_json") THEN NEW."definition_json" ELSE json_quote(CAST(NEW."definition_json" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0)) AND NOT EXISTS(SELECT 1 FROM hq_media_cleanup_checks c WHERE c.job_id=j.id AND c.lease_token=j.lease_token AND c.code='COMMIT'))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_template_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_template_versions WHERE hq_template_versions.rowid=OLD.rowid AND (hq_template_versions.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_id IS OLD.template_id AND NEW.version IS OLD.version AND (NEW.definition_json IS OLD.definition_json OR NEW.definition_json IS '{}') AND (NEW.content_hash IS OLD.content_hash OR NEW.content_hash IS '') AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;

DROP TRIGGER IF EXISTS hq_media_refcheck_media_id_r2_key_public_url_update;

CREATE TRIGGER "hq_media_refcheck_media_id_r2_key_public_url_update" BEFORE UPDATE OF "id","r2_key","public_url" ON "media"
WHEN (EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j WHERE (j.state='deleting' OR(j.state='manual' AND j.destructive_started=1)) AND (1) AND (EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."id") THEN NEW."id" ELSE json_quote(CAST(NEW."id" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."r2_key") THEN NEW."r2_key" ELSE json_quote(CAST(NEW."r2_key" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."public_url") THEN NEW."public_url" ELSE json_quote(CAST(NEW."public_url" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0)) AND NOT EXISTS(SELECT 1 FROM hq_media_cleanup_checks c WHERE c.job_id=j.id AND c.lease_token=j.lease_token AND c.code='COMMIT'))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='media' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM media WHERE media.rowid=OLD.rowid AND (media.rowid IN (
    WITH target(id) AS (SELECT g.tenant_id)
    SELECT m.rowid FROM media m WHERE m.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id=(SELECT id FROM target))
    UNION SELECT m.rowid FROM hq_media h CROSS JOIN media m ON m.id=h.media_id
      WHERE h.tenant_id=(SELECT id FROM target) AND m.line_account_id IS NULL)))) AND NEW.id IS OLD.id AND NEW.folder_id IS OLD.folder_id AND NEW.kind IS OLD.kind AND (NEW.filename IS OLD.filename OR NEW.filename IS '') AND (NEW.mime_type IS OLD.mime_type OR NEW.mime_type IS '') AND NEW.size_bytes IS OLD.size_bytes AND NEW.width IS OLD.width AND NEW.height IS OLD.height AND NEW.duration_ms IS OLD.duration_ms AND (NEW.r2_key IS OLD.r2_key OR (NEW.r2_key GLOB 'purged:*' AND length(NEW.r2_key)=39 AND substr(NEW.r2_key,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.public_url IS OLD.public_url OR NEW.public_url IS NULL) AND (NEW.uploaded_by IS OLD.uploaded_by OR NEW.uploaded_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.line_account_id IS OLD.line_account_id AND NEW.archived_at IS OLD.archived_at AND (NEW.archived_by IS OLD.archived_by OR NEW.archived_by IS NULL) AND (NEW.archive_reason IS OLD.archive_reason OR NEW.archive_reason IS NULL) AND NEW.usage_expires_at IS OLD.usage_expires_at AND (NEW.usage_consent_note IS OLD.usage_consent_note OR NEW.usage_consent_note IS NULL) AND NEW.revision IS OLD.revision),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;

DROP TRIGGER IF EXISTS hq_media_refcheck_media_versions_id_media_id_r2_key_update;

CREATE TRIGGER "hq_media_refcheck_media_versions_id_media_id_r2_key_update" BEFORE UPDATE OF "id","media_id","r2_key" ON "media_versions"
WHEN (EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j WHERE (j.state='deleting' OR(j.state='manual' AND j.destructive_started=1)) AND (NEW.media_id IN(SELECT media_id FROM hq_media WHERE tenant_id=j.tenant_id)) AND (EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."id") THEN NEW."id" ELSE json_quote(CAST(NEW."id" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."media_id") THEN NEW."media_id" ELSE json_quote(CAST(NEW."media_id" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0) OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(NEW."r2_key") THEN NEW."r2_key" ELSE json_quote(CAST(NEW."r2_key" AS TEXT)) END) cell JOIN json_each(j.tokens_json) token ON cell.type='text' AND instr(cell.value,token.value)>0)) AND NOT EXISTS(SELECT 1 FROM hq_media_cleanup_checks c WHERE c.job_id=j.id AND c.lease_token=j.lease_token AND c.code='COMMIT'))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='media_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM media_versions WHERE media_versions.rowid=OLD.rowid AND (media_versions.media_id IN (SELECT media.id FROM media WHERE media.rowid IN (
    WITH target(id) AS (SELECT g.tenant_id)
    SELECT m.rowid FROM media m WHERE m.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id=(SELECT id FROM target))
    UNION SELECT m.rowid FROM hq_media h CROSS JOIN media m ON m.id=h.media_id
      WHERE h.tenant_id=(SELECT id FROM target) AND m.line_account_id IS NULL))))) AND NEW.id IS OLD.id AND NEW.media_id IS OLD.media_id AND NEW.version_no IS OLD.version_no AND (NEW.r2_key IS OLD.r2_key OR (NEW.r2_key GLOB 'purged:*' AND length(NEW.r2_key)=39 AND substr(NEW.r2_key,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.mime_type IS OLD.mime_type OR NEW.mime_type IS '') AND NEW.size_bytes IS OLD.size_bytes AND NEW.width IS OLD.width AND NEW.height IS OLD.height AND NEW.duration_ms IS OLD.duration_ms AND NEW.page_count IS OLD.page_count AND (NEW.codec IS OLD.codec OR NEW.codec IS NULL) AND (NEW.content_hash IS OLD.content_hash OR NEW.content_hash IS NULL) AND (NEW.etag IS OLD.etag OR NEW.etag IS NULL) AND NEW.scan_status IS OLD.scan_status AND (NEW.scan_result IS OLD.scan_result OR NEW.scan_result IS NULL) AND NEW.scanned_at IS OLD.scanned_at AND (NEW.change_reason IS OLD.change_reason OR NEW.change_reason IS NULL) AND (NEW.uploaded_by IS OLD.uploaded_by OR NEW.uploaded_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.published_at IS OLD.published_at),0)
BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_DELETING'); END;

DROP TRIGGER IF EXISTS hq_template_binding_guard;

CREATE TRIGGER hq_template_binding_guard
BEFORE UPDATE ON hq_templates
WHEN (NEW.id != OLD.id
  OR NEW.tenant_id != OLD.tenant_id
  OR NEW.template_type != OLD.template_type) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_templates' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_templates WHERE hq_templates.rowid=OLD.rowid AND (hq_templates.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_type IS OLD.template_type AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND NEW.current_version_id IS OLD.current_version_id AND NEW.revision IS OLD.revision AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.archived_at IS OLD.archived_at AND NEW.folder_id IS OLD.folder_id AND (NEW.extended_type IS OLD.extended_type OR NEW.extended_type IS NULL) AND NEW.friend_attribute_type IS OLD.friend_attribute_type AND NEW.delivery_type IS OLD.delivery_type AND NEW.catalog_type IS OLD.catalog_type),0)
BEGIN SELECT RAISE(ABORT, 'HQ_TEMPLATE_BINDING_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS hq_template_catalog_update;

CREATE TRIGGER hq_template_catalog_update BEFORE UPDATE ON hq_templates
WHEN (NEW.catalog_type IS NOT OLD.catalog_type OR (NEW.catalog_type IS NOT NULL AND (NEW.template_type<>'template' OR NEW.extended_type IS NOT NULL OR NEW.friend_attribute_type IS NOT NULL OR NEW.delivery_type IS NOT NULL))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_templates' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_templates WHERE hq_templates.rowid=OLD.rowid AND (hq_templates.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_type IS OLD.template_type AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND NEW.current_version_id IS OLD.current_version_id AND NEW.revision IS OLD.revision AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.archived_at IS OLD.archived_at AND NEW.folder_id IS OLD.folder_id AND (NEW.extended_type IS OLD.extended_type OR NEW.extended_type IS NULL) AND NEW.friend_attribute_type IS OLD.friend_attribute_type AND NEW.delivery_type IS OLD.delivery_type AND NEW.catalog_type IS OLD.catalog_type),0)
BEGIN SELECT RAISE(ABORT,'HQ_TYPE_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS hq_template_delivery_update;

CREATE TRIGGER hq_template_delivery_update BEFORE UPDATE ON hq_templates
WHEN (NEW.delivery_type IS NOT OLD.delivery_type OR
  (NEW.delivery_type IS NOT NULL AND (NEW.template_type!='template' OR NEW.extended_type IS NOT NULL OR NEW.friend_attribute_type IS NOT NULL))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_templates' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_templates WHERE hq_templates.rowid=OLD.rowid AND (hq_templates.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_type IS OLD.template_type AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND NEW.current_version_id IS OLD.current_version_id AND NEW.revision IS OLD.revision AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.archived_at IS OLD.archived_at AND NEW.folder_id IS OLD.folder_id AND (NEW.extended_type IS OLD.extended_type OR NEW.extended_type IS NULL) AND NEW.friend_attribute_type IS OLD.friend_attribute_type AND NEW.delivery_type IS OLD.delivery_type AND NEW.catalog_type IS OLD.catalog_type),0)
BEGIN SELECT RAISE(ABORT,'HQ_TYPE_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS hq_template_extended_type_update;

CREATE TRIGGER hq_template_extended_type_update BEFORE UPDATE OF extended_type ON hq_templates
WHEN (NEW.extended_type IS NOT OLD.extended_type) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_templates' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_templates WHERE hq_templates.rowid=OLD.rowid AND (hq_templates.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_type IS OLD.template_type AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND NEW.current_version_id IS OLD.current_version_id AND NEW.revision IS OLD.revision AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.archived_at IS OLD.archived_at AND NEW.folder_id IS OLD.folder_id AND (NEW.extended_type IS OLD.extended_type OR NEW.extended_type IS NULL) AND NEW.friend_attribute_type IS OLD.friend_attribute_type AND NEW.delivery_type IS OLD.delivery_type AND NEW.catalog_type IS OLD.catalog_type),0)
BEGIN SELECT RAISE(ABORT,'HQ_TYPE_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS hq_template_folder_update;

CREATE TRIGGER hq_template_folder_update BEFORE UPDATE OF folder_id, tenant_id ON hq_templates
WHEN (NEW.folder_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hq_template_folders WHERE id=NEW.folder_id AND tenant_id=NEW.tenant_id AND archived_at IS NULL)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_templates' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_templates WHERE hq_templates.rowid=OLD.rowid AND (hq_templates.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_type IS OLD.template_type AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND NEW.current_version_id IS OLD.current_version_id AND NEW.revision IS OLD.revision AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.archived_at IS OLD.archived_at AND NEW.folder_id IS OLD.folder_id AND (NEW.extended_type IS OLD.extended_type OR NEW.extended_type IS NULL) AND NEW.friend_attribute_type IS OLD.friend_attribute_type AND NEW.delivery_type IS OLD.delivery_type AND NEW.catalog_type IS OLD.catalog_type),0)
BEGIN SELECT RAISE(ABORT, 'HQ_FOLDER_SCOPE_INVALID'); END;

DROP TRIGGER IF EXISTS hq_template_friend_attribute_update;

CREATE TRIGGER hq_template_friend_attribute_update BEFORE UPDATE OF friend_attribute_type ON hq_templates
WHEN (NEW.friend_attribute_type IS NOT OLD.friend_attribute_type) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_templates' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_templates WHERE hq_templates.rowid=OLD.rowid AND (hq_templates.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_type IS OLD.template_type AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND NEW.current_version_id IS OLD.current_version_id AND NEW.revision IS OLD.revision AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.archived_at IS OLD.archived_at AND NEW.folder_id IS OLD.folder_id AND (NEW.extended_type IS OLD.extended_type OR NEW.extended_type IS NULL) AND NEW.friend_attribute_type IS OLD.friend_attribute_type AND NEW.delivery_type IS OLD.delivery_type AND NEW.catalog_type IS OLD.catalog_type),0)
BEGIN SELECT RAISE(ABORT,'HQ_TYPE_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS hq_template_preflight_binding_guard;

CREATE TRIGGER hq_template_preflight_binding_guard
BEFORE UPDATE ON hq_template_preflights
WHEN (NEW.id != OLD.id
  OR NEW.tenant_id != OLD.tenant_id
  OR NEW.template_id != OLD.template_id
  OR NEW.template_version_id != OLD.template_version_id
  OR NEW.target_account_id != OLD.target_account_id
  OR NEW.distribution_mode != OLD.distribution_mode
  OR NEW.idempotency_fingerprint != OLD.idempotency_fingerprint) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_template_preflights' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_template_preflights WHERE hq_template_preflights.rowid=OLD.rowid AND (hq_template_preflights.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_id IS OLD.template_id AND NEW.template_version_id IS OLD.template_version_id AND (NEW.target_account_id IS OLD.target_account_id OR (NEW.target_account_id GLOB 'purged:*' AND length(NEW.target_account_id)=39 AND substr(NEW.target_account_id,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.distribution_mode IS OLD.distribution_mode AND (NEW.idempotency_fingerprint IS OLD.idempotency_fingerprint OR (NEW.idempotency_fingerprint GLOB 'purged:*' AND length(NEW.idempotency_fingerprint)=39 AND substr(NEW.idempotency_fingerprint,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.snapshot_token IS OLD.snapshot_token OR (NEW.snapshot_token GLOB 'purged:*' AND length(NEW.snapshot_token)=39 AND substr(NEW.snapshot_token,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.status IS OLD.status AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.expires_at IS OLD.expires_at AND (NEW.text_override IS OLD.text_override OR NEW.text_override IS NULL) AND NEW.initial_insert IS OLD.initial_insert),0)
BEGIN SELECT RAISE(ABORT, 'HQ_TEMPLATE_PREFLIGHT_BINDING_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS hq_template_preflight_terminal_guard;

CREATE TRIGGER hq_template_preflight_terminal_guard
BEFORE UPDATE ON hq_template_preflights
WHEN (OLD.status IN ('expired', 'consumed') AND NEW.status != OLD.status) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_template_preflights' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_template_preflights WHERE hq_template_preflights.rowid=OLD.rowid AND (hq_template_preflights.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_id IS OLD.template_id AND NEW.template_version_id IS OLD.template_version_id AND (NEW.target_account_id IS OLD.target_account_id OR (NEW.target_account_id GLOB 'purged:*' AND length(NEW.target_account_id)=39 AND substr(NEW.target_account_id,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.distribution_mode IS OLD.distribution_mode AND (NEW.idempotency_fingerprint IS OLD.idempotency_fingerprint OR (NEW.idempotency_fingerprint GLOB 'purged:*' AND length(NEW.idempotency_fingerprint)=39 AND substr(NEW.idempotency_fingerprint,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.snapshot_token IS OLD.snapshot_token OR (NEW.snapshot_token GLOB 'purged:*' AND length(NEW.snapshot_token)=39 AND substr(NEW.snapshot_token,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.status IS OLD.status AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.expires_at IS OLD.expires_at AND (NEW.text_override IS OLD.text_override OR NEW.text_override IS NULL) AND NEW.initial_insert IS OLD.initial_insert),0)
BEGIN SELECT RAISE(ABORT, 'HQ_TEMPLATE_PREFLIGHT_TERMINAL'); END;

DROP TRIGGER IF EXISTS hq_template_result_binding_guard;

CREATE TRIGGER hq_template_result_binding_guard
BEFORE UPDATE ON hq_template_distribution_results
WHEN (NEW.tenant_id != OLD.tenant_id
  OR NEW.run_id != OLD.run_id
  OR NEW.template_id != OLD.template_id
  OR NEW.template_version_id != OLD.template_version_id
  OR NEW.target_account_id != OLD.target_account_id
  OR NEW.preflight_id != OLD.preflight_id
  OR NEW.idempotency_fingerprint != OLD.idempotency_fingerprint
  OR NEW.snapshot_token != OLD.snapshot_token) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_template_distribution_results' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_template_distribution_results WHERE hq_template_distribution_results.rowid=OLD.rowid AND (hq_template_distribution_results.tenant_id = g.tenant_id))) AND NEW.run_id IS OLD.run_id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_id IS OLD.template_id AND NEW.template_version_id IS OLD.template_version_id AND NEW.target_account_id IS OLD.target_account_id AND NEW.preflight_id IS OLD.preflight_id AND (NEW.idempotency_fingerprint IS OLD.idempotency_fingerprint OR (NEW.idempotency_fingerprint GLOB 'purged:*' AND length(NEW.idempotency_fingerprint)=39 AND substr(NEW.idempotency_fingerprint,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.snapshot_token IS OLD.snapshot_token OR NEW.snapshot_token IS '') AND NEW.status IS OLD.status AND NEW.error_code IS OLD.error_code AND NEW.attempt_count IS OLD.attempt_count AND NEW.started_at IS OLD.started_at AND NEW.finished_at IS OLD.finished_at AND (NEW.created_name IS OLD.created_name OR NEW.created_name IS NULL) AND (NEW.target_asset_id IS OLD.target_asset_id OR NEW.target_asset_id IS NULL)),0)
BEGIN SELECT RAISE(ABORT, 'HQ_TEMPLATE_RESULT_BINDING_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS hq_template_result_terminal_guard;

CREATE TRIGGER hq_template_result_terminal_guard
BEFORE UPDATE OF status ON hq_template_distribution_results
WHEN (OLD.status IN ('succeeded', 'version_conflict', 'unsupported') AND NEW.status != OLD.status) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_template_distribution_results' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_template_distribution_results WHERE hq_template_distribution_results.rowid=OLD.rowid AND (hq_template_distribution_results.tenant_id = g.tenant_id))) AND NEW.run_id IS OLD.run_id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_id IS OLD.template_id AND NEW.template_version_id IS OLD.template_version_id AND NEW.target_account_id IS OLD.target_account_id AND NEW.preflight_id IS OLD.preflight_id AND (NEW.idempotency_fingerprint IS OLD.idempotency_fingerprint OR (NEW.idempotency_fingerprint GLOB 'purged:*' AND length(NEW.idempotency_fingerprint)=39 AND substr(NEW.idempotency_fingerprint,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.snapshot_token IS OLD.snapshot_token OR NEW.snapshot_token IS '') AND NEW.status IS OLD.status AND NEW.error_code IS OLD.error_code AND NEW.attempt_count IS OLD.attempt_count AND NEW.started_at IS OLD.started_at AND NEW.finished_at IS OLD.finished_at AND (NEW.created_name IS OLD.created_name OR NEW.created_name IS NULL) AND (NEW.target_asset_id IS OLD.target_asset_id OR NEW.target_asset_id IS NULL)),0)
BEGIN SELECT RAISE(ABORT, 'HQ_TEMPLATE_RESULT_TERMINAL'); END;

DROP TRIGGER IF EXISTS hq_template_run_binding_guard;

CREATE TRIGGER hq_template_run_binding_guard
BEFORE UPDATE ON hq_template_distribution_runs
WHEN (NEW.id != OLD.id
  OR NEW.tenant_id != OLD.tenant_id
  OR NEW.template_id != OLD.template_id
  OR NEW.template_version_id != OLD.template_version_id
  OR NEW.idempotency_fingerprint != OLD.idempotency_fingerprint) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_template_distribution_runs' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_template_distribution_runs WHERE hq_template_distribution_runs.rowid=OLD.rowid AND (hq_template_distribution_runs.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_id IS OLD.template_id AND NEW.template_version_id IS OLD.template_version_id AND (NEW.idempotency_fingerprint IS OLD.idempotency_fingerprint OR (NEW.idempotency_fingerprint GLOB 'purged:*' AND length(NEW.idempotency_fingerprint)=39 AND substr(NEW.idempotency_fingerprint,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.status IS OLD.status AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.finished_at IS OLD.finished_at),0)
BEGIN SELECT RAISE(ABORT, 'HQ_TEMPLATE_RUN_BINDING_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS hq_template_run_terminal_guard;

CREATE TRIGGER hq_template_run_terminal_guard
BEFORE UPDATE OF status ON hq_template_distribution_runs
WHEN (OLD.status != 'running' AND NEW.status != OLD.status) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_template_distribution_runs' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_template_distribution_runs WHERE hq_template_distribution_runs.rowid=OLD.rowid AND (hq_template_distribution_runs.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_id IS OLD.template_id AND NEW.template_version_id IS OLD.template_version_id AND (NEW.idempotency_fingerprint IS OLD.idempotency_fingerprint OR (NEW.idempotency_fingerprint GLOB 'purged:*' AND length(NEW.idempotency_fingerprint)=39 AND substr(NEW.idempotency_fingerprint,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.status IS OLD.status AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.finished_at IS OLD.finished_at),0)
BEGIN SELECT RAISE(ABORT, 'HQ_TEMPLATE_RUN_TERMINAL'); END;

DROP TRIGGER IF EXISTS hq_template_text_override_immutable;

CREATE TRIGGER hq_template_text_override_immutable BEFORE UPDATE OF text_override ON hq_template_preflights
WHEN (NEW.text_override IS NOT OLD.text_override) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_template_preflights' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_template_preflights WHERE hq_template_preflights.rowid=OLD.rowid AND (hq_template_preflights.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_id IS OLD.template_id AND NEW.template_version_id IS OLD.template_version_id AND (NEW.target_account_id IS OLD.target_account_id OR (NEW.target_account_id GLOB 'purged:*' AND length(NEW.target_account_id)=39 AND substr(NEW.target_account_id,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.distribution_mode IS OLD.distribution_mode AND (NEW.idempotency_fingerprint IS OLD.idempotency_fingerprint OR (NEW.idempotency_fingerprint GLOB 'purged:*' AND length(NEW.idempotency_fingerprint)=39 AND substr(NEW.idempotency_fingerprint,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.snapshot_token IS OLD.snapshot_token OR (NEW.snapshot_token GLOB 'purged:*' AND length(NEW.snapshot_token)=39 AND substr(NEW.snapshot_token,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.status IS OLD.status AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.expires_at IS OLD.expires_at AND (NEW.text_override IS OLD.text_override OR NEW.text_override IS NULL) AND NEW.initial_insert IS OLD.initial_insert),0)
BEGIN SELECT RAISE(ABORT,'HQ_TEXT_OVERRIDE_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS hq_template_version_binding_guard;

CREATE TRIGGER hq_template_version_binding_guard
BEFORE UPDATE ON hq_template_versions
WHEN (NEW.id != OLD.id
  OR NEW.template_id != OLD.template_id
  OR NEW.tenant_id != OLD.tenant_id
  OR NEW.version != OLD.version) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='hq_template_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM hq_template_versions WHERE hq_template_versions.rowid=OLD.rowid AND (hq_template_versions.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.tenant_id IS OLD.tenant_id AND NEW.template_id IS OLD.template_id AND NEW.version IS OLD.version AND (NEW.definition_json IS OLD.definition_json OR NEW.definition_json IS '{}') AND (NEW.content_hash IS OLD.content_hash OR NEW.content_hash IS '') AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at),0)
BEGIN SELECT RAISE(ABORT, 'HQ_TEMPLATE_VERSION_BINDING_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS incoming_webhooks_folder_update;

CREATE TRIGGER incoming_webhooks_folder_update BEFORE UPDATE OF folder_id, line_account_id ON incoming_webhooks
WHEN (NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.folder_id AND kind = 'webhook' AND account_id = NEW.line_account_id
)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='incoming_webhooks' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM incoming_webhooks WHERE incoming_webhooks.rowid=OLD.rowid AND (incoming_webhooks.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.source_type IS OLD.source_type OR NEW.source_type IS '') AND (NEW.secret IS OLD.secret OR NEW.secret IS NULL) AND NEW.line_account_id IS OLD.line_account_id AND NEW.is_active IS OLD.is_active AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.version IS OLD.version AND (NEW.identity_match_json IS OLD.identity_match_json OR NEW.identity_match_json IS '[]') AND (NEW.action_refs_json IS OLD.action_refs_json OR NEW.action_refs_json IS '[]') AND (NEW.latest_masked_sample_json IS OLD.latest_masked_sample_json OR NEW.latest_masked_sample_json IS NULL) AND NEW.latest_received_at IS OLD.latest_received_at AND (NEW.secret_encrypted IS OLD.secret_encrypted OR NEW.secret_encrypted IS NULL) AND NEW.deleted_at IS OLD.deleted_at AND (NEW.deleted_by_staff_id IS OLD.deleted_by_staff_id OR NEW.deleted_by_staff_id IS NULL) AND (NEW.secret_previous_encrypted IS OLD.secret_previous_encrypted OR NEW.secret_previous_encrypted IS NULL) AND NEW.secret_rotated_at IS OLD.secret_rotated_at AND NEW.folder_id IS OLD.folder_id AND NEW.confirmation_revision IS OLD.confirmation_revision),0)
BEGIN SELECT RAISE(ABORT, 'folder_assignment_invalid'); END;

DROP TRIGGER IF EXISTS line_accounts_folder_scope_update;

CREATE TRIGGER line_accounts_folder_scope_update BEFORE UPDATE OF folder_id,tenant_id ON line_accounts
WHEN (NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM line_account_tags WHERE id=NEW.folder_id
    AND tenant_id=COALESCE(NEW.tenant_id,'00000000-0000-4000-8000-000000000001')
)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='line_accounts' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM line_accounts WHERE line_accounts.rowid=OLD.rowid AND (line_accounts.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND (NEW.channel_id IS OLD.channel_id OR (NEW.channel_id GLOB 'purged:*' AND length(NEW.channel_id)=39 AND substr(NEW.channel_id,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.channel_access_token IS OLD.channel_access_token OR NEW.channel_access_token IS '') AND (NEW.channel_secret IS OLD.channel_secret OR NEW.channel_secret IS '') AND (NEW.channel_access_token_encrypted IS OLD.channel_access_token_encrypted OR NEW.channel_access_token_encrypted IS NULL) AND (NEW.channel_secret_encrypted IS OLD.channel_secret_encrypted OR NEW.channel_secret_encrypted IS NULL) AND NEW.channel_access_token_updated_at IS OLD.channel_access_token_updated_at AND NEW.channel_secret_updated_at IS OLD.channel_secret_updated_at AND NEW.login_channel_secret_updated_at IS OLD.login_channel_secret_updated_at AND NEW.is_active IS OLD.is_active AND NEW.is_default IS OLD.is_default AND NEW.archived_at IS OLD.archived_at AND (NEW.archived_by IS OLD.archived_by OR NEW.archived_by IS NULL) AND (NEW.archived_reason IS OLD.archived_reason OR NEW.archived_reason IS NULL) AND NEW.country IS OLD.country AND NEW.role IS OLD.role AND NEW.display_order IS OLD.display_order AND (NEW.og_site_name IS OLD.og_site_name OR NEW.og_site_name IS NULL) AND (NEW.og_default_image_url IS OLD.og_default_image_url OR NEW.og_default_image_url IS NULL) AND (NEW.og_default_description IS OLD.og_default_description OR NEW.og_default_description IS NULL) AND (NEW.official_profile_url IS OLD.official_profile_url OR NEW.official_profile_url IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND (NEW.login_channel_id IS OLD.login_channel_id OR NEW.login_channel_id IS NULL) AND (NEW.login_channel_secret IS OLD.login_channel_secret OR NEW.login_channel_secret IS NULL) AND (NEW.liff_id IS OLD.liff_id OR NEW.liff_id IS NULL) AND NEW.token_expires_at IS OLD.token_expires_at AND NEW.friend_capacity IS OLD.friend_capacity AND NEW.capacity_warn_at IS OLD.capacity_warn_at AND (NEW.icon_url IS OLD.icon_url OR NEW.icon_url IS NULL) AND NEW.parent_line_account_id IS OLD.parent_line_account_id AND NEW.tenant_id IS OLD.tenant_id AND NEW.timezone IS OLD.timezone AND (NEW.provider_id IS OLD.provider_id OR NEW.provider_id IS NULL) AND NEW.revision IS OLD.revision AND (NEW.line_display_name IS OLD.line_display_name OR NEW.line_display_name IS NULL) AND (NEW.line_picture_url IS OLD.line_picture_url OR NEW.line_picture_url IS NULL) AND (NEW.line_basic_id IS OLD.line_basic_id OR NEW.line_basic_id IS NULL) AND NEW.line_profile_synced_at IS OLD.line_profile_synced_at AND NEW.inactive_reason IS OLD.inactive_reason AND (NEW.inactive_reason_detail IS OLD.inactive_reason_detail OR NEW.inactive_reason_detail IS NULL) AND NEW.inactivated_at IS OLD.inactivated_at AND (NEW.login_channel_secret_encrypted IS OLD.login_channel_secret_encrypted OR NEW.login_channel_secret_encrypted IS NULL) AND NEW.last_webhook_received_at IS OLD.last_webhook_received_at AND NEW.webhook_silence_exempt IS OLD.webhook_silence_exempt AND NEW.folder_id IS OLD.folder_id AND NEW.created_by_staff_id IS OLD.created_by_staff_id),0)
BEGIN SELECT RAISE(ABORT,'ACCOUNT_FOLDER_SCOPE_INVALID'); END;

DROP TRIGGER IF EXISTS menus_folder_update;

CREATE TRIGGER menus_folder_update BEFORE UPDATE OF folder_id,line_account_id ON menus
WHEN (NEW.folder_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM folders WHERE id=NEW.folder_id AND kind='booking_menu' AND account_id=NEW.line_account_id)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='menus' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM menus WHERE menus.rowid=OLD.rowid AND (menus.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.name IS OLD.name AND NEW.category_label IS OLD.category_label AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND NEW.duration_minutes IS OLD.duration_minutes AND NEW.buffer_after_minutes IS OLD.buffer_after_minutes AND NEW.base_price IS OLD.base_price AND NEW.sort_order IS OLD.sort_order AND NEW.is_active IS OLD.is_active AND NEW.deleted_at IS OLD.deleted_at AND NEW.auto_tag_id IS OLD.auto_tag_id AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.concurrent_capacity IS OLD.concurrent_capacity AND NEW.booking_window_days IS OLD.booking_window_days AND NEW.cutoff_hours_before IS OLD.cutoff_hours_before AND NEW.cancel_deadline_hours_before IS OLD.cancel_deadline_hours_before AND (NEW.intake_question IS OLD.intake_question OR NEW.intake_question IS NULL) AND NEW.price_mode IS OLD.price_mode AND NEW.version IS OLD.version AND NEW.meeting_mode IS OLD.meeting_mode AND (NEW.meeting_location IS OLD.meeting_location OR NEW.meeting_location IS NULL) AND (NEW.fixed_meeting_url IS OLD.fixed_meeting_url OR NEW.fixed_meeting_url IS NULL) AND NEW.audience_mode IS OLD.audience_mode AND (NEW.audience_tag_ids_json IS OLD.audience_tag_ids_json OR NEW.audience_tag_ids_json IS '[]') AND NEW.customer_recurring_enabled IS OLD.customer_recurring_enabled AND (NEW.recurring_freqs_json IS OLD.recurring_freqs_json OR NEW.recurring_freqs_json IS '{}') AND NEW.recurring_max_count IS OLD.recurring_max_count AND NEW.max_party_size IS OLD.max_party_size AND (NEW.addon_menu_ids_json IS OLD.addon_menu_ids_json OR NEW.addon_menu_ids_json IS '[]') AND NEW.addon_only IS OLD.addon_only AND (NEW.hq_template_id IS OLD.hq_template_id OR NEW.hq_template_id IS NULL) AND (NEW.hq_template_version_id IS OLD.hq_template_version_id OR NEW.hq_template_version_id IS NULL) AND NEW.hq_customized IS OLD.hq_customized AND (NEW.image_url IS OLD.image_url OR NEW.image_url IS NULL) AND (NEW.photo_media_id IS OLD.photo_media_id OR NEW.photo_media_id IS NULL) AND NEW.folder_id IS OLD.folder_id),0)
BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

DROP TRIGGER IF EXISTS mileage_reward_hq_origin_update;

CREATE TRIGGER mileage_reward_hq_origin_update BEFORE UPDATE OF hq_template_id,hq_template_version_id ON mileage_rewards
WHEN (NEW.hq_template_id IS NOT NULL AND NOT EXISTS (
 SELECT 1 FROM hq_templates t JOIN hq_template_versions v ON v.template_id=t.id AND v.tenant_id=t.tenant_id
 JOIN line_accounts a ON a.tenant_id=t.tenant_id WHERE t.id=NEW.hq_template_id AND t.archived_at IS NULL
 AND v.id=NEW.hq_template_version_id AND a.id=NEW.line_account_id
)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='mileage_rewards' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM mileage_rewards WHERE mileage_rewards.rowid=OLD.rowid AND (mileage_rewards.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.program_id IS OLD.program_id AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND (NEW.image_url IS OLD.image_url OR NEW.image_url IS NULL) AND NEW.reward_kind IS OLD.reward_kind AND NEW.status IS OLD.status AND NEW.sort_order IS OLD.sort_order AND NEW.current_draft_version_id IS OLD.current_draft_version_id AND NEW.current_published_version_id IS OLD.current_published_version_id AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.archived_at IS OLD.archived_at AND NEW.folder_id IS OLD.folder_id AND (NEW.hq_template_id IS OLD.hq_template_id OR NEW.hq_template_id IS NULL) AND (NEW.hq_template_version_id IS OLD.hq_template_version_id OR NEW.hq_template_version_id IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'hq_origin_account_mismatch'); END;

DROP TRIGGER IF EXISTS mileage_rewards_folder_update;

CREATE TRIGGER mileage_rewards_folder_update BEFORE UPDATE OF folder_id,line_account_id ON mileage_rewards
WHEN (NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM folders WHERE id=NEW.folder_id AND kind='mileage_reward' AND account_id=NEW.line_account_id)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='mileage_rewards' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM mileage_rewards WHERE mileage_rewards.rowid=OLD.rowid AND (mileage_rewards.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.program_id IS OLD.program_id AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND (NEW.image_url IS OLD.image_url OR NEW.image_url IS NULL) AND NEW.reward_kind IS OLD.reward_kind AND NEW.status IS OLD.status AND NEW.sort_order IS OLD.sort_order AND NEW.current_draft_version_id IS OLD.current_draft_version_id AND NEW.current_published_version_id IS OLD.current_published_version_id AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.archived_at IS OLD.archived_at AND NEW.folder_id IS OLD.folder_id AND (NEW.hq_template_id IS OLD.hq_template_id OR NEW.hq_template_id IS NULL) AND (NEW.hq_template_version_id IS OLD.hq_template_version_id OR NEW.hq_template_version_id IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

DROP TRIGGER IF EXISTS musubo_quote_accepted_immutable;

CREATE TRIGGER musubo_quote_accepted_immutable BEFORE UPDATE ON musubo_individual_quotes
WHEN (OLD.status = 'accepted' AND
  (NEW.status IS NOT OLD.status OR NEW.accepted_at IS NOT OLD.accepted_at
   OR NEW.accepted_by IS NOT OLD.accepted_by)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='musubo_individual_quotes' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM musubo_individual_quotes WHERE musubo_individual_quotes.rowid=OLD.rowid AND (musubo_individual_quotes.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.application_id IS OLD.application_id AND NEW.tenant_id IS OLD.tenant_id AND NEW.revision IS OLD.revision AND NEW.status IS OLD.status AND (NEW.final_prices_json IS OLD.final_prices_json OR NEW.final_prices_json IS '{}') AND (NEW.customer_summary_json IS OLD.customer_summary_json OR NEW.customer_summary_json IS '{}') AND NEW.expires_at IS OLD.expires_at AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS '') AND NEW.created_at IS OLD.created_at AND NEW.send_claimed_at IS OLD.send_claimed_at AND NEW.sent_at IS OLD.sent_at AND NEW.accepted_at IS OLD.accepted_at AND (NEW.accepted_by IS OLD.accepted_by OR NEW.accepted_by IS NULL) AND NEW.superseded_at IS OLD.superseded_at),0)
BEGIN SELECT RAISE(ABORT, 'accepted_quote_immutable'); END;

DROP TRIGGER IF EXISTS musubo_quote_sent_terms_immutable;

CREATE TRIGGER musubo_quote_sent_terms_immutable BEFORE UPDATE ON musubo_individual_quotes
WHEN (OLD.status <> 'draft' AND
  (NEW.id IS NOT OLD.id OR NEW.application_id IS NOT OLD.application_id
   OR NEW.tenant_id IS NOT OLD.tenant_id OR NEW.revision IS NOT OLD.revision
   OR NEW.final_prices_json IS NOT OLD.final_prices_json
   OR NEW.customer_summary_json IS NOT OLD.customer_summary_json
   OR NEW.expires_at IS NOT OLD.expires_at OR NEW.created_by IS NOT OLD.created_by
   OR NEW.created_at IS NOT OLD.created_at)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='musubo_individual_quotes' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM musubo_individual_quotes WHERE musubo_individual_quotes.rowid=OLD.rowid AND (musubo_individual_quotes.tenant_id = g.tenant_id))) AND NEW.id IS OLD.id AND NEW.application_id IS OLD.application_id AND NEW.tenant_id IS OLD.tenant_id AND NEW.revision IS OLD.revision AND NEW.status IS OLD.status AND (NEW.final_prices_json IS OLD.final_prices_json OR NEW.final_prices_json IS '{}') AND (NEW.customer_summary_json IS OLD.customer_summary_json OR NEW.customer_summary_json IS '{}') AND NEW.expires_at IS OLD.expires_at AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS '') AND NEW.created_at IS OLD.created_at AND NEW.send_claimed_at IS OLD.send_claimed_at AND NEW.sent_at IS OLD.sent_at AND NEW.accepted_at IS OLD.accepted_at AND (NEW.accepted_by IS OLD.accepted_by OR NEW.accepted_by IS NULL) AND NEW.superseded_at IS OLD.superseded_at),0)
BEGIN SELECT RAISE(ABORT, 'sent_quote_terms_immutable'); END;

DROP TRIGGER IF EXISTS outgoing_webhooks_folder_update;

CREATE TRIGGER outgoing_webhooks_folder_update BEFORE UPDATE OF folder_id, line_account_id ON outgoing_webhooks
WHEN (NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.folder_id AND kind = 'webhook' AND account_id = NEW.line_account_id
)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='outgoing_webhooks' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM outgoing_webhooks WHERE outgoing_webhooks.rowid=OLD.rowid AND (outgoing_webhooks.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.url IS OLD.url OR NEW.url IS '') AND (NEW.event_types IS OLD.event_types OR NEW.event_types IS '') AND (NEW.secret IS OLD.secret OR NEW.secret IS NULL) AND NEW.is_active IS OLD.is_active AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.max_retries IS OLD.max_retries AND NEW.consecutive_failures IS OLD.consecutive_failures AND NEW.last_failed_at IS OLD.last_failed_at AND NEW.line_account_id IS OLD.line_account_id AND (NEW.secret_encrypted IS OLD.secret_encrypted OR NEW.secret_encrypted IS NULL) AND NEW.auto_stopped_at IS OLD.auto_stopped_at AND NEW.deleted_at IS OLD.deleted_at AND (NEW.deleted_by_staff_id IS OLD.deleted_by_staff_id OR NEW.deleted_by_staff_id IS NULL) AND NEW.folder_id IS OLD.folder_id AND NEW.version IS OLD.version AND (NEW.updated_by_staff_id IS OLD.updated_by_staff_id OR NEW.updated_by_staff_id IS NULL) AND NEW.confirmation_revision IS OLD.confirmation_revision),0)
BEGIN SELECT RAISE(ABORT, 'folder_assignment_invalid'); END;

DROP TRIGGER IF EXISTS pass_plan_cancelled_reconfirm;

CREATE TRIGGER pass_plan_cancelled_reconfirm BEFORE UPDATE OF status ON bookings
WHEN (NEW.status='confirmed' AND OLD.status='cancelled' AND EXISTS(SELECT 1 FROM booking_entitlement_uses WHERE booking_id=NEW.id AND returned_at IS NOT NULL)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='bookings' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM bookings WHERE bookings.rowid=OLD.rowid AND (bookings.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.friend_id IS OLD.friend_id AND NEW.booking_customer_id IS OLD.booking_customer_id AND NEW.staff_id IS OLD.staff_id AND NEW.menu_id IS OLD.menu_id AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.block_ends_at IS OLD.block_ends_at AND NEW.status IS OLD.status AND (NEW.customer_note IS OLD.customer_note OR NEW.customer_note IS NULL) AND (NEW.internal_note IS OLD.internal_note OR NEW.internal_note IS NULL) AND NEW.price_at_booking IS OLD.price_at_booking AND NEW.requested_at IS OLD.requested_at AND NEW.decided_at IS OLD.decided_at AND (NEW.decided_by_staff_id IS OLD.decided_by_staff_id OR NEW.decided_by_staff_id IS NULL) AND (NEW.external_event_id IS OLD.external_event_id OR NEW.external_event_id IS NULL) AND (NEW.external_calendar_id IS OLD.external_calendar_id OR NEW.external_calendar_id IS NULL) AND NEW.source IS OLD.source AND NEW.created_by_staff_id IS OLD.created_by_staff_id AND NEW.updated_by_staff_id IS OLD.updated_by_staff_id AND NEW.lock_version IS OLD.lock_version AND (NEW.notification_policy_snapshot IS OLD.notification_policy_snapshot OR NEW.notification_policy_snapshot IS '') AND NEW.cancelled_at IS OLD.cancelled_at AND NEW.completed_at IS OLD.completed_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.menu_version_number IS OLD.menu_version_number AND (NEW.menu_snapshot_json IS OLD.menu_snapshot_json OR NEW.menu_snapshot_json IS NULL) AND (NEW.cancel_claim_id IS OLD.cancel_claim_id OR NEW.cancel_claim_id IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.meeting_mode IS OLD.meeting_mode AND (NEW.meeting_url IS OLD.meeting_url OR NEW.meeting_url IS NULL) AND (NEW.meeting_location IS OLD.meeting_location OR NEW.meeting_location IS NULL) AND NEW.consultation_outcome IS OLD.consultation_outcome AND NEW.outcome_recorded_at IS OLD.outcome_recorded_at AND (NEW.outcome_recorded_by IS OLD.outcome_recorded_by OR NEW.outcome_recorded_by IS NULL) AND (NEW.cancellation_reason IS OLD.cancellation_reason OR NEW.cancellation_reason IS NULL) AND NEW.designation IS OLD.designation AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.policy_snapshot_json IS OLD.policy_snapshot_json OR NEW.policy_snapshot_json IS NULL) AND NEW.meeting_url_source IS OLD.meeting_url_source AND NEW.nominated IS OLD.nominated AND NEW.nomination_fee_at_booking IS OLD.nomination_fee_at_booking AND NEW.series_id IS OLD.series_id AND NEW.series_index IS OLD.series_index AND NEW.routing_rule_index IS OLD.routing_rule_index AND NEW.routing_form_version_id IS OLD.routing_form_version_id AND NEW.group_id IS OLD.group_id AND (NEW.person_label IS OLD.person_label OR NEW.person_label IS NULL) AND NEW.group_index IS OLD.group_index AND (NEW.deposit_snapshot_json IS OLD.deposit_snapshot_json OR NEW.deposit_snapshot_json IS NULL) AND NEW.booking_payment_method_id IS OLD.booking_payment_method_id AND NEW.confirmation_revision IS OLD.confirmation_revision),0)
BEGIN SELECT RAISE(ABORT,'entitlement_cancelled_retry'); END;

DROP TRIGGER IF EXISTS pass_plan_reschedule;

CREATE TRIGGER pass_plan_reschedule BEFORE UPDATE OF menu_id ON bookings
WHEN (EXISTS(SELECT 1 FROM booking_entitlement_uses u JOIN booking_entitlements e ON e.id=u.entitlement_id JOIN booking_pass_plans p ON p.id=e.plan_id WHERE u.booking_id=NEW.id AND NOT EXISTS(SELECT 1 FROM booking_monthly_rights mr WHERE mr.entitlement_id=e.id) AND json_array_length(p.target_scope_json)>0 AND NOT EXISTS(SELECT 1 FROM json_each(p.target_scope_json) WHERE value=NEW.menu_id))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='bookings' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM bookings WHERE bookings.rowid=OLD.rowid AND (bookings.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.friend_id IS OLD.friend_id AND NEW.booking_customer_id IS OLD.booking_customer_id AND NEW.staff_id IS OLD.staff_id AND NEW.menu_id IS OLD.menu_id AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.block_ends_at IS OLD.block_ends_at AND NEW.status IS OLD.status AND (NEW.customer_note IS OLD.customer_note OR NEW.customer_note IS NULL) AND (NEW.internal_note IS OLD.internal_note OR NEW.internal_note IS NULL) AND NEW.price_at_booking IS OLD.price_at_booking AND NEW.requested_at IS OLD.requested_at AND NEW.decided_at IS OLD.decided_at AND (NEW.decided_by_staff_id IS OLD.decided_by_staff_id OR NEW.decided_by_staff_id IS NULL) AND (NEW.external_event_id IS OLD.external_event_id OR NEW.external_event_id IS NULL) AND (NEW.external_calendar_id IS OLD.external_calendar_id OR NEW.external_calendar_id IS NULL) AND NEW.source IS OLD.source AND NEW.created_by_staff_id IS OLD.created_by_staff_id AND NEW.updated_by_staff_id IS OLD.updated_by_staff_id AND NEW.lock_version IS OLD.lock_version AND (NEW.notification_policy_snapshot IS OLD.notification_policy_snapshot OR NEW.notification_policy_snapshot IS '') AND NEW.cancelled_at IS OLD.cancelled_at AND NEW.completed_at IS OLD.completed_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.menu_version_number IS OLD.menu_version_number AND (NEW.menu_snapshot_json IS OLD.menu_snapshot_json OR NEW.menu_snapshot_json IS NULL) AND (NEW.cancel_claim_id IS OLD.cancel_claim_id OR NEW.cancel_claim_id IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.meeting_mode IS OLD.meeting_mode AND (NEW.meeting_url IS OLD.meeting_url OR NEW.meeting_url IS NULL) AND (NEW.meeting_location IS OLD.meeting_location OR NEW.meeting_location IS NULL) AND NEW.consultation_outcome IS OLD.consultation_outcome AND NEW.outcome_recorded_at IS OLD.outcome_recorded_at AND (NEW.outcome_recorded_by IS OLD.outcome_recorded_by OR NEW.outcome_recorded_by IS NULL) AND (NEW.cancellation_reason IS OLD.cancellation_reason OR NEW.cancellation_reason IS NULL) AND NEW.designation IS OLD.designation AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.policy_snapshot_json IS OLD.policy_snapshot_json OR NEW.policy_snapshot_json IS NULL) AND NEW.meeting_url_source IS OLD.meeting_url_source AND NEW.nominated IS OLD.nominated AND NEW.nomination_fee_at_booking IS OLD.nomination_fee_at_booking AND NEW.series_id IS OLD.series_id AND NEW.series_index IS OLD.series_index AND NEW.routing_rule_index IS OLD.routing_rule_index AND NEW.routing_form_version_id IS OLD.routing_form_version_id AND NEW.group_id IS OLD.group_id AND (NEW.person_label IS OLD.person_label OR NEW.person_label IS NULL) AND NEW.group_index IS OLD.group_index AND (NEW.deposit_snapshot_json IS OLD.deposit_snapshot_json OR NEW.deposit_snapshot_json IS NULL) AND NEW.booking_payment_method_id IS OLD.booking_payment_method_id AND NEW.confirmation_revision IS OLD.confirmation_revision),0)
BEGIN SELECT RAISE(ABORT,'entitlement_unavailable'); END;

DROP TRIGGER IF EXISTS restaurant_payment_booking_guard;

CREATE TRIGGER restaurant_payment_booking_guard BEFORE UPDATE ON rt_reservations
WHEN (EXISTS(SELECT 1 FROM restaurant_reservation_payments p WHERE (p.reservation_id=OLD.id OR (p.reservation_id IS NULL AND p.reservation_id_history=OLD.id AND p.store_id=OLD.store_id)) AND ( (NEW.status='pending' AND (OLD.status<>'pending' OR p.status NOT IN('unpaid','pending'))) OR (p.status IN('expired','cancelled','refunded','retained') AND ((NEW.status IS NOT OLD.status AND NOT ((p.status='expired' AND p.cancel_kind='hold_expired' AND OLD.status='pending' AND NEW.status='cancelled') OR (p.status='retained' AND p.cancel_request_key IS NOT NULL AND OLD.status IN('pending','confirmed','seated','visited') AND ((p.cancel_kind='customer' AND NEW.status='cancelled') OR (p.cancel_kind='no_show' AND NEW.status='no_show'))))) OR NEW.store_id IS NOT OLD.store_id OR NEW.table_id IS NOT OLD.table_id OR NEW.guest_count IS NOT OLD.guest_count OR NEW.starts_at IS NOT OLD.starts_at OR NEW.ends_at IS NOT OLD.ends_at OR NEW.course_id IS NOT OLD.course_id OR (NEW.line_uid IS NOT OLD.line_uid AND NOT (OLD.customer_anonymized=0 AND NEW.customer_anonymized=1 AND NEW.line_uid IS NULL AND NEW.customer_name='削除済みのお客さま' AND NEW.customer_phone IS NULL)))) OR (NEW.status IN('confirmed','seated','visited') AND p.status IN('unpaid','pending','expired','cancelled','refund_required','refunded','retained')) OR (NEW.status IN('cancelled','no_show') AND p.status='paid') OR (p.status NOT IN('expired','cancelled','refunded','retained') AND (NEW.store_id IS NOT OLD.store_id OR (NEW.line_uid IS NOT OLD.line_uid AND NOT(OLD.customer_anonymized=0 AND NEW.customer_anonymized=1 AND NEW.line_uid IS NULL AND NEW.customer_name='削除済みのお客さま' AND NEW.customer_phone IS NULL AND p.status='paid' AND p.onsite_paid=p.balance_due AND (OLD.status='visited' OR OLD.departed_at IS NOT NULL))) OR NEW.guest_count IS NOT OLD.guest_count OR NEW.course_id IS NOT OLD.course_id OR NEW.starts_at IS NOT OLD.starts_at OR NEW.ends_at IS NOT OLD.ends_at OR (NEW.table_id IS NOT OLD.table_id AND NOT(p.status='paid' AND OLD.status IN('confirmed','seated','visited') AND NEW.status IN('confirmed','seated','visited')))))))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='rt_reservations' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM rt_reservations WHERE rt_reservations.rowid=OLD.rowid AND (rt_reservations.store_id IN (SELECT rt_stores.id FROM rt_stores WHERE rt_stores.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.store_id IS OLD.store_id AND NEW.source IS OLD.source AND (NEW.external_id IS OLD.external_id OR NEW.external_id IS NULL) AND (NEW.hub_source IS OLD.hub_source OR NEW.hub_source IS NULL) AND (NEW.customer_name IS OLD.customer_name OR NEW.customer_name IS '') AND (NEW.customer_phone IS OLD.customer_phone OR NEW.customer_phone IS NULL) AND (NEW.line_uid IS OLD.line_uid OR NEW.line_uid IS NULL) AND NEW.guest_count IS OLD.guest_count AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.table_id IS OLD.table_id AND NEW.course_id IS OLD.course_id AND NEW.status IS OLD.status AND (NEW.allergy_note IS OLD.allergy_note OR NEW.allergy_note IS NULL) AND (NEW.note IS OLD.note OR NEW.note IS NULL) AND NEW.sync_direction IS OLD.sync_direction AND NEW.source_updated_at IS OLD.source_updated_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.media_id IS OLD.media_id AND NEW.hold_expires_at IS OLD.hold_expires_at AND (NEW.cancel_reason IS OLD.cancel_reason OR NEW.cancel_reason IS NULL) AND NEW.stay_minutes IS OLD.stay_minutes AND (NEW.media_store_code IS OLD.media_store_code OR NEW.media_store_code IS NULL) AND (NEW.table_label IS OLD.table_label OR NEW.table_label IS NULL) AND NEW.inbound_email_id IS OLD.inbound_email_id AND NEW.parser_key IS OLD.parser_key AND (NEW.parser_version IS OLD.parser_version OR NEW.parser_version IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.customer_version IS OLD.customer_version AND (NEW.customer_request_id IS OLD.customer_request_id OR NEW.customer_request_id IS NULL) AND (NEW.dining_snapshot_json IS OLD.dining_snapshot_json OR NEW.dining_snapshot_json IS NULL) AND NEW.departed_at IS OLD.departed_at AND NEW.staff_id IS OLD.staff_id AND NEW.confirmation_revision IS OLD.confirmation_revision AND NEW.customer_anonymized IS OLD.customer_anonymized AND (NEW.allergies_json IS OLD.allergies_json OR NEW.allergies_json IS NULL) AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.staff_memo IS OLD.staff_memo OR NEW.staff_memo IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'restaurant_payment_operation_required'); END;

DROP TRIGGER IF EXISTS restaurant_payment_economics_frozen;

CREATE TRIGGER restaurant_payment_economics_frozen BEFORE UPDATE OF amount_total,deposit_amount,balance_due,store_id,line_account_id,tenant_id,connected_account,connection_identity,reservation_id_history,policy_version,reservation_revision,hold_until ON restaurant_reservation_payments
WHEN (1) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='restaurant_reservation_payments' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM restaurant_reservation_payments WHERE restaurant_reservation_payments.rowid=OLD.rowid AND (restaurant_reservation_payments.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.tenant_id IS OLD.tenant_id AND NEW.store_id IS OLD.store_id AND NEW.reservation_id IS OLD.reservation_id AND NEW.reservation_id_history IS OLD.reservation_id_history AND NEW.friend_id IS OLD.friend_id AND NEW.connected_account IS OLD.connected_account AND NEW.connection_identity IS OLD.connection_identity AND NEW.amount_total IS OLD.amount_total AND NEW.deposit_amount IS OLD.deposit_amount AND NEW.balance_due IS OLD.balance_due AND NEW.refunded_amount IS OLD.refunded_amount AND NEW.onsite_paid IS OLD.onsite_paid AND NEW.currency IS OLD.currency AND (NEW.policy_snapshot_json IS OLD.policy_snapshot_json OR NEW.policy_snapshot_json IS '{}') AND (NEW.course_snapshot_json IS OLD.course_snapshot_json OR NEW.course_snapshot_json IS '{}') AND (NEW.reservation_snapshot_json IS OLD.reservation_snapshot_json OR NEW.reservation_snapshot_json IS '{}') AND NEW.policy_version IS OLD.policy_version AND NEW.reservation_revision IS OLD.reservation_revision AND NEW.hold_until IS OLD.hold_until AND NEW.status IS OLD.status AND NEW.cancel_kind IS OLD.cancel_kind AND NEW.checkout_id IS OLD.checkout_id AND NEW.payment_intent_id IS OLD.payment_intent_id AND NEW.provider_refund_id IS OLD.provider_refund_id AND (NEW.cancel_request_key IS OLD.cancel_request_key OR NEW.cancel_request_key IS NULL) AND (NEW.cancel_request_json IS OLD.cancel_request_json OR NEW.cancel_request_json IS NULL) AND (NEW.onsite_request_key IS OLD.onsite_request_key OR NEW.onsite_request_key IS NULL) AND (NEW.onsite_request_json IS OLD.onsite_request_json OR NEW.onsite_request_json IS NULL) AND (NEW.request_key IS OLD.request_key OR (NEW.request_key GLOB 'purged:*' AND length(NEW.request_key)=39 AND substr(NEW.request_key,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.request_json IS OLD.request_json OR NEW.request_json IS '{}') AND NEW.version IS OLD.version AND NEW.test_mode IS OLD.test_mode AND NEW.customer_redacted_at IS OLD.customer_redacted_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT,'restaurant_payment_snapshot_frozen'); END;

DROP TRIGGER IF EXISTS restaurant_payment_redacted_frozen;

CREATE TRIGGER restaurant_payment_redacted_frozen BEFORE UPDATE ON restaurant_reservation_payments
WHEN (OLD.customer_redacted_at IS NOT NULL AND (NEW.customer_redacted_at IS NOT OLD.customer_redacted_at OR NEW.status IS NOT OLD.status OR NEW.refunded_amount IS NOT OLD.refunded_amount OR NEW.onsite_paid IS NOT OLD.onsite_paid)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='restaurant_reservation_payments' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM restaurant_reservation_payments WHERE restaurant_reservation_payments.rowid=OLD.rowid AND (restaurant_reservation_payments.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.tenant_id IS OLD.tenant_id AND NEW.store_id IS OLD.store_id AND NEW.reservation_id IS OLD.reservation_id AND NEW.reservation_id_history IS OLD.reservation_id_history AND NEW.friend_id IS OLD.friend_id AND NEW.connected_account IS OLD.connected_account AND NEW.connection_identity IS OLD.connection_identity AND NEW.amount_total IS OLD.amount_total AND NEW.deposit_amount IS OLD.deposit_amount AND NEW.balance_due IS OLD.balance_due AND NEW.refunded_amount IS OLD.refunded_amount AND NEW.onsite_paid IS OLD.onsite_paid AND NEW.currency IS OLD.currency AND (NEW.policy_snapshot_json IS OLD.policy_snapshot_json OR NEW.policy_snapshot_json IS '{}') AND (NEW.course_snapshot_json IS OLD.course_snapshot_json OR NEW.course_snapshot_json IS '{}') AND (NEW.reservation_snapshot_json IS OLD.reservation_snapshot_json OR NEW.reservation_snapshot_json IS '{}') AND NEW.policy_version IS OLD.policy_version AND NEW.reservation_revision IS OLD.reservation_revision AND NEW.hold_until IS OLD.hold_until AND NEW.status IS OLD.status AND NEW.cancel_kind IS OLD.cancel_kind AND NEW.checkout_id IS OLD.checkout_id AND NEW.payment_intent_id IS OLD.payment_intent_id AND NEW.provider_refund_id IS OLD.provider_refund_id AND (NEW.cancel_request_key IS OLD.cancel_request_key OR NEW.cancel_request_key IS NULL) AND (NEW.cancel_request_json IS OLD.cancel_request_json OR NEW.cancel_request_json IS NULL) AND (NEW.onsite_request_key IS OLD.onsite_request_key OR NEW.onsite_request_key IS NULL) AND (NEW.onsite_request_json IS OLD.onsite_request_json OR NEW.onsite_request_json IS NULL) AND (NEW.request_key IS OLD.request_key OR (NEW.request_key GLOB 'purged:*' AND length(NEW.request_key)=39 AND substr(NEW.request_key,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.request_json IS OLD.request_json OR NEW.request_json IS '{}') AND NEW.version IS OLD.version AND NEW.test_mode IS OLD.test_mode AND NEW.customer_redacted_at IS OLD.customer_redacted_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT,'restaurant_payment_snapshot_frozen'); END;

DROP TRIGGER IF EXISTS restaurant_payment_redaction_guard;

CREATE TRIGGER restaurant_payment_redaction_guard BEFORE UPDATE OF customer_redacted_at ON restaurant_reservation_payments
WHEN (NEW.customer_redacted_at IS NOT OLD.customer_redacted_at AND NOT (OLD.customer_redacted_at IS NULL AND julianday(NEW.customer_redacted_at) IS NOT NULL AND NEW.friend_id='deleted:'||OLD.id AND NEW.request_key='deleted:'||OLD.id AND NEW.request_json='{"redacted":true}' AND NEW.policy_snapshot_json='{"redacted":true}' AND NEW.course_snapshot_json='{"redacted":true}' AND NEW.reservation_snapshot_json='{"redacted":true}' AND NOT EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=OLD.reservation_id AND r.customer_anonymized<>1) AND (OLD.status IN('refunded','retained','expired','cancelled') OR (OLD.status='paid' AND OLD.onsite_paid=OLD.balance_due AND EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=OLD.reservation_id AND (r.status='visited' OR r.departed_at IS NOT NULL)))) AND NEW.status IS OLD.status AND NEW.refunded_amount IS OLD.refunded_amount AND NEW.onsite_paid IS OLD.onsite_paid AND (NEW.cancel_request_json IS NULL OR NEW.cancel_request_json='{"redacted":true}') AND (NEW.onsite_request_json IS NULL OR NEW.onsite_request_json='{"redacted":true}'))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='restaurant_reservation_payments' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM restaurant_reservation_payments WHERE restaurant_reservation_payments.rowid=OLD.rowid AND (restaurant_reservation_payments.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.tenant_id IS OLD.tenant_id AND NEW.store_id IS OLD.store_id AND NEW.reservation_id IS OLD.reservation_id AND NEW.reservation_id_history IS OLD.reservation_id_history AND NEW.friend_id IS OLD.friend_id AND NEW.connected_account IS OLD.connected_account AND NEW.connection_identity IS OLD.connection_identity AND NEW.amount_total IS OLD.amount_total AND NEW.deposit_amount IS OLD.deposit_amount AND NEW.balance_due IS OLD.balance_due AND NEW.refunded_amount IS OLD.refunded_amount AND NEW.onsite_paid IS OLD.onsite_paid AND NEW.currency IS OLD.currency AND (NEW.policy_snapshot_json IS OLD.policy_snapshot_json OR NEW.policy_snapshot_json IS '{}') AND (NEW.course_snapshot_json IS OLD.course_snapshot_json OR NEW.course_snapshot_json IS '{}') AND (NEW.reservation_snapshot_json IS OLD.reservation_snapshot_json OR NEW.reservation_snapshot_json IS '{}') AND NEW.policy_version IS OLD.policy_version AND NEW.reservation_revision IS OLD.reservation_revision AND NEW.hold_until IS OLD.hold_until AND NEW.status IS OLD.status AND NEW.cancel_kind IS OLD.cancel_kind AND NEW.checkout_id IS OLD.checkout_id AND NEW.payment_intent_id IS OLD.payment_intent_id AND NEW.provider_refund_id IS OLD.provider_refund_id AND (NEW.cancel_request_key IS OLD.cancel_request_key OR NEW.cancel_request_key IS NULL) AND (NEW.cancel_request_json IS OLD.cancel_request_json OR NEW.cancel_request_json IS NULL) AND (NEW.onsite_request_key IS OLD.onsite_request_key OR NEW.onsite_request_key IS NULL) AND (NEW.onsite_request_json IS OLD.onsite_request_json OR NEW.onsite_request_json IS NULL) AND (NEW.request_key IS OLD.request_key OR (NEW.request_key GLOB 'purged:*' AND length(NEW.request_key)=39 AND substr(NEW.request_key,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.request_json IS OLD.request_json OR NEW.request_json IS '{}') AND NEW.version IS OLD.version AND NEW.test_mode IS OLD.test_mode AND NEW.customer_redacted_at IS OLD.customer_redacted_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT,'restaurant_payment_snapshot_frozen'); END;

DROP TRIGGER IF EXISTS restaurant_payment_reservation_frozen;

CREATE TRIGGER restaurant_payment_reservation_frozen BEFORE UPDATE OF reservation_id ON restaurant_reservation_payments
WHEN (NEW.reservation_id IS NOT NULL AND NEW.reservation_id IS NOT OLD.reservation_id) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='restaurant_reservation_payments' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM restaurant_reservation_payments WHERE restaurant_reservation_payments.rowid=OLD.rowid AND (restaurant_reservation_payments.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.tenant_id IS OLD.tenant_id AND NEW.store_id IS OLD.store_id AND NEW.reservation_id IS OLD.reservation_id AND NEW.reservation_id_history IS OLD.reservation_id_history AND NEW.friend_id IS OLD.friend_id AND NEW.connected_account IS OLD.connected_account AND NEW.connection_identity IS OLD.connection_identity AND NEW.amount_total IS OLD.amount_total AND NEW.deposit_amount IS OLD.deposit_amount AND NEW.balance_due IS OLD.balance_due AND NEW.refunded_amount IS OLD.refunded_amount AND NEW.onsite_paid IS OLD.onsite_paid AND NEW.currency IS OLD.currency AND (NEW.policy_snapshot_json IS OLD.policy_snapshot_json OR NEW.policy_snapshot_json IS '{}') AND (NEW.course_snapshot_json IS OLD.course_snapshot_json OR NEW.course_snapshot_json IS '{}') AND (NEW.reservation_snapshot_json IS OLD.reservation_snapshot_json OR NEW.reservation_snapshot_json IS '{}') AND NEW.policy_version IS OLD.policy_version AND NEW.reservation_revision IS OLD.reservation_revision AND NEW.hold_until IS OLD.hold_until AND NEW.status IS OLD.status AND NEW.cancel_kind IS OLD.cancel_kind AND NEW.checkout_id IS OLD.checkout_id AND NEW.payment_intent_id IS OLD.payment_intent_id AND NEW.provider_refund_id IS OLD.provider_refund_id AND (NEW.cancel_request_key IS OLD.cancel_request_key OR NEW.cancel_request_key IS NULL) AND (NEW.cancel_request_json IS OLD.cancel_request_json OR NEW.cancel_request_json IS NULL) AND (NEW.onsite_request_key IS OLD.onsite_request_key OR NEW.onsite_request_key IS NULL) AND (NEW.onsite_request_json IS OLD.onsite_request_json OR NEW.onsite_request_json IS NULL) AND (NEW.request_key IS OLD.request_key OR (NEW.request_key GLOB 'purged:*' AND length(NEW.request_key)=39 AND substr(NEW.request_key,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.request_json IS OLD.request_json OR NEW.request_json IS '{}') AND NEW.version IS OLD.version AND NEW.test_mode IS OLD.test_mode AND NEW.customer_redacted_at IS OLD.customer_redacted_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT,'restaurant_payment_snapshot_frozen'); END;

DROP TRIGGER IF EXISTS restaurant_payment_snapshot_frozen;

CREATE TRIGGER restaurant_payment_snapshot_frozen BEFORE UPDATE OF policy_snapshot_json,course_snapshot_json,reservation_snapshot_json,friend_id,request_key,request_json ON restaurant_reservation_payments
WHEN (NOT (OLD.customer_redacted_at IS NULL AND julianday(NEW.customer_redacted_at) IS NOT NULL AND NEW.friend_id='deleted:'||OLD.id AND NEW.request_key='deleted:'||OLD.id AND NEW.request_json='{"redacted":true}' AND NEW.policy_snapshot_json='{"redacted":true}' AND NEW.course_snapshot_json='{"redacted":true}' AND NEW.reservation_snapshot_json='{"redacted":true}' AND NOT EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=OLD.reservation_id AND r.customer_anonymized<>1) AND (OLD.status IN('refunded','retained','expired','cancelled') OR (OLD.status='paid' AND OLD.onsite_paid=OLD.balance_due AND EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=OLD.reservation_id AND (r.status='visited' OR r.departed_at IS NOT NULL)))))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='restaurant_reservation_payments' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM restaurant_reservation_payments WHERE restaurant_reservation_payments.rowid=OLD.rowid AND (restaurant_reservation_payments.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.tenant_id IS OLD.tenant_id AND NEW.store_id IS OLD.store_id AND NEW.reservation_id IS OLD.reservation_id AND NEW.reservation_id_history IS OLD.reservation_id_history AND NEW.friend_id IS OLD.friend_id AND NEW.connected_account IS OLD.connected_account AND NEW.connection_identity IS OLD.connection_identity AND NEW.amount_total IS OLD.amount_total AND NEW.deposit_amount IS OLD.deposit_amount AND NEW.balance_due IS OLD.balance_due AND NEW.refunded_amount IS OLD.refunded_amount AND NEW.onsite_paid IS OLD.onsite_paid AND NEW.currency IS OLD.currency AND (NEW.policy_snapshot_json IS OLD.policy_snapshot_json OR NEW.policy_snapshot_json IS '{}') AND (NEW.course_snapshot_json IS OLD.course_snapshot_json OR NEW.course_snapshot_json IS '{}') AND (NEW.reservation_snapshot_json IS OLD.reservation_snapshot_json OR NEW.reservation_snapshot_json IS '{}') AND NEW.policy_version IS OLD.policy_version AND NEW.reservation_revision IS OLD.reservation_revision AND NEW.hold_until IS OLD.hold_until AND NEW.status IS OLD.status AND NEW.cancel_kind IS OLD.cancel_kind AND NEW.checkout_id IS OLD.checkout_id AND NEW.payment_intent_id IS OLD.payment_intent_id AND NEW.provider_refund_id IS OLD.provider_refund_id AND (NEW.cancel_request_key IS OLD.cancel_request_key OR NEW.cancel_request_key IS NULL) AND (NEW.cancel_request_json IS OLD.cancel_request_json OR NEW.cancel_request_json IS NULL) AND (NEW.onsite_request_key IS OLD.onsite_request_key OR NEW.onsite_request_key IS NULL) AND (NEW.onsite_request_json IS OLD.onsite_request_json OR NEW.onsite_request_json IS NULL) AND (NEW.request_key IS OLD.request_key OR (NEW.request_key GLOB 'purged:*' AND length(NEW.request_key)=39 AND substr(NEW.request_key,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.request_json IS OLD.request_json OR NEW.request_json IS '{}') AND NEW.version IS OLD.version AND NEW.test_mode IS OLD.test_mode AND NEW.customer_redacted_at IS OLD.customer_redacted_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT,'restaurant_payment_snapshot_frozen'); END;

DROP TRIGGER IF EXISTS rt_closure_reservation_update;

CREATE TRIGGER rt_closure_reservation_update BEFORE UPDATE ON rt_reservations
WHEN (NEW.status NOT IN ('cancelled','no_show') AND NEW.departed_at IS NULL AND (OLD.departed_at IS NOT NULL OR NEW.store_id<>OLD.store_id OR NEW.table_id IS NOT OLD.table_id OR julianday(NEW.starts_at)<>julianday(OLD.starts_at) OR julianday(NEW.ends_at)<>julianday(OLD.ends_at) OR OLD.status IN ('cancelled','no_show') OR (OLD.status='pending' AND OLD.hold_expires_at IS NOT NULL AND NEW.status<>'pending')) AND EXISTS(SELECT 1 FROM rt_closures c, json_each(c.periods_json) p WHERE c.store_id=NEW.store_id AND c.archived_at IS NULL AND julianday(json_extract(p.value,'$.startsAt'))<julianday(NEW.ends_at) AND julianday(json_extract(p.value,'$.endsAt'))>julianday(NEW.starts_at) AND (json_array_length(c.table_ids_json)=0 OR NEW.table_id IS NULL OR EXISTS(SELECT 1 FROM json_each(c.table_ids_json) t WHERE t.value=NEW.table_id)))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='rt_reservations' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM rt_reservations WHERE rt_reservations.rowid=OLD.rowid AND (rt_reservations.store_id IN (SELECT rt_stores.id FROM rt_stores WHERE rt_stores.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.store_id IS OLD.store_id AND NEW.source IS OLD.source AND (NEW.external_id IS OLD.external_id OR NEW.external_id IS NULL) AND (NEW.hub_source IS OLD.hub_source OR NEW.hub_source IS NULL) AND (NEW.customer_name IS OLD.customer_name OR NEW.customer_name IS '') AND (NEW.customer_phone IS OLD.customer_phone OR NEW.customer_phone IS NULL) AND (NEW.line_uid IS OLD.line_uid OR NEW.line_uid IS NULL) AND NEW.guest_count IS OLD.guest_count AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.table_id IS OLD.table_id AND NEW.course_id IS OLD.course_id AND NEW.status IS OLD.status AND (NEW.allergy_note IS OLD.allergy_note OR NEW.allergy_note IS NULL) AND (NEW.note IS OLD.note OR NEW.note IS NULL) AND NEW.sync_direction IS OLD.sync_direction AND NEW.source_updated_at IS OLD.source_updated_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.media_id IS OLD.media_id AND NEW.hold_expires_at IS OLD.hold_expires_at AND (NEW.cancel_reason IS OLD.cancel_reason OR NEW.cancel_reason IS NULL) AND NEW.stay_minutes IS OLD.stay_minutes AND (NEW.media_store_code IS OLD.media_store_code OR NEW.media_store_code IS NULL) AND (NEW.table_label IS OLD.table_label OR NEW.table_label IS NULL) AND NEW.inbound_email_id IS OLD.inbound_email_id AND NEW.parser_key IS OLD.parser_key AND (NEW.parser_version IS OLD.parser_version OR NEW.parser_version IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.customer_version IS OLD.customer_version AND (NEW.customer_request_id IS OLD.customer_request_id OR NEW.customer_request_id IS NULL) AND (NEW.dining_snapshot_json IS OLD.dining_snapshot_json OR NEW.dining_snapshot_json IS NULL) AND NEW.departed_at IS OLD.departed_at AND NEW.staff_id IS OLD.staff_id AND NEW.confirmation_revision IS OLD.confirmation_revision AND NEW.customer_anonymized IS OLD.customer_anonymized AND (NEW.allergies_json IS OLD.allergies_json OR NEW.allergies_json IS NULL) AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.staff_memo IS OLD.staff_memo OR NEW.staff_memo IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'closure_conflict'); END;

DROP TRIGGER IF EXISTS rt_closures_overlap_update;

CREATE TRIGGER rt_closures_overlap_update BEFORE UPDATE ON rt_closures
WHEN (NEW.archived_at IS NULL AND EXISTS(SELECT 1 FROM rt_closures c, json_each(c.periods_json) cp, json_each(NEW.periods_json) np WHERE c.store_id=NEW.store_id AND c.archived_at IS NULL AND c.id<>NEW.id AND julianday(json_extract(cp.value,'$.startsAt'))<julianday(json_extract(np.value,'$.endsAt')) AND julianday(json_extract(cp.value,'$.endsAt'))>julianday(json_extract(np.value,'$.startsAt')) AND (json_array_length(c.table_ids_json)=0 OR json_array_length(NEW.table_ids_json)=0 OR EXISTS(SELECT 1 FROM json_each(c.table_ids_json) a JOIN json_each(NEW.table_ids_json) b ON a.value=b.value)))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='rt_closures' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM rt_closures WHERE rt_closures.rowid=OLD.rowid AND (rt_closures.store_id IN (SELECT rt_stores.id FROM rt_stores WHERE rt_stores.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.store_id IS OLD.store_id AND NEW.start_date IS OLD.start_date AND NEW.end_date IS OLD.end_date AND NEW.all_day IS OLD.all_day AND (NEW.start_time IS OLD.start_time OR NEW.start_time IS NULL) AND (NEW.end_time IS OLD.end_time OR NEW.end_time IS NULL) AND NEW.kind IS OLD.kind AND (NEW.memo IS OLD.memo OR NEW.memo IS NULL) AND (NEW.table_ids_json IS OLD.table_ids_json OR NEW.table_ids_json IS '[]') AND (NEW.periods_json IS OLD.periods_json OR NEW.periods_json IS '{}') AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND (NEW.created_by_name IS OLD.created_by_name OR NEW.created_by_name IS NULL) AND NEW.version IS OLD.version AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.archived_at IS OLD.archived_at AND NEW.notify_media IS OLD.notify_media),0)
BEGIN SELECT RAISE(ABORT,'closure_overlap'); END;

DROP TRIGGER IF EXISTS rt_customer_identity_update;

CREATE TRIGGER rt_customer_identity_update BEFORE UPDATE OF departed_at,starts_at,ends_at ON rt_reservations
WHEN (NEW.customer_request_id IS NOT NULL AND NEW.status NOT IN ('cancelled','no_show') AND NEW.departed_at IS NULL AND EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id<>NEW.id AND r.store_id=NEW.store_id AND r.line_uid=NEW.line_uid AND r.status NOT IN ('cancelled','no_show') AND r.departed_at IS NULL AND (r.status<>'pending' OR r.hold_expires_at IS NULL OR julianday(r.hold_expires_at)>julianday('now')) AND julianday(r.starts_at)<julianday(NEW.ends_at) AND julianday(r.ends_at)>julianday(NEW.starts_at))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='rt_reservations' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM rt_reservations WHERE rt_reservations.rowid=OLD.rowid AND (rt_reservations.store_id IN (SELECT rt_stores.id FROM rt_stores WHERE rt_stores.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.store_id IS OLD.store_id AND NEW.source IS OLD.source AND (NEW.external_id IS OLD.external_id OR NEW.external_id IS NULL) AND (NEW.hub_source IS OLD.hub_source OR NEW.hub_source IS NULL) AND (NEW.customer_name IS OLD.customer_name OR NEW.customer_name IS '') AND (NEW.customer_phone IS OLD.customer_phone OR NEW.customer_phone IS NULL) AND (NEW.line_uid IS OLD.line_uid OR NEW.line_uid IS NULL) AND NEW.guest_count IS OLD.guest_count AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.table_id IS OLD.table_id AND NEW.course_id IS OLD.course_id AND NEW.status IS OLD.status AND (NEW.allergy_note IS OLD.allergy_note OR NEW.allergy_note IS NULL) AND (NEW.note IS OLD.note OR NEW.note IS NULL) AND NEW.sync_direction IS OLD.sync_direction AND NEW.source_updated_at IS OLD.source_updated_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.media_id IS OLD.media_id AND NEW.hold_expires_at IS OLD.hold_expires_at AND (NEW.cancel_reason IS OLD.cancel_reason OR NEW.cancel_reason IS NULL) AND NEW.stay_minutes IS OLD.stay_minutes AND (NEW.media_store_code IS OLD.media_store_code OR NEW.media_store_code IS NULL) AND (NEW.table_label IS OLD.table_label OR NEW.table_label IS NULL) AND NEW.inbound_email_id IS OLD.inbound_email_id AND NEW.parser_key IS OLD.parser_key AND (NEW.parser_version IS OLD.parser_version OR NEW.parser_version IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.customer_version IS OLD.customer_version AND (NEW.customer_request_id IS OLD.customer_request_id OR NEW.customer_request_id IS NULL) AND (NEW.dining_snapshot_json IS OLD.dining_snapshot_json OR NEW.dining_snapshot_json IS NULL) AND NEW.departed_at IS OLD.departed_at AND NEW.staff_id IS OLD.staff_id AND NEW.confirmation_revision IS OLD.confirmation_revision AND NEW.customer_anonymized IS OLD.customer_anonymized AND (NEW.allergies_json IS OLD.allergies_json OR NEW.allergies_json IS NULL) AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.staff_memo IS OLD.staff_memo OR NEW.staff_memo IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'customer_duplicate_booking'); END;

DROP TRIGGER IF EXISTS rt_customer_line_capacity_update;

CREATE TRIGGER rt_customer_line_capacity_update BEFORE UPDATE OF departed_at,table_id,starts_at,ends_at,guest_count ON rt_reservations
WHEN (NEW.customer_request_id IS NOT NULL AND NEW.status NOT IN ('cancelled','no_show') AND NEW.departed_at IS NULL AND (NEW.departed_at IS NOT OLD.departed_at OR NEW.table_id IS NOT OLD.table_id OR NEW.starts_at<>OLD.starts_at OR NEW.ends_at<>OLD.ends_at OR NEW.guest_count<>OLD.guest_count) AND EXISTS(SELECT 1 FROM rt_inventory_slots i WHERE i.store_id=NEW.store_id AND julianday(i.starts_at)<julianday(NEW.ends_at) AND julianday(i.starts_at,'+'||i.slot_minutes||' minutes')>julianday(NEW.starts_at) AND i.line_capacity < NEW.guest_count + (SELECT COALESCE(SUM(r.guest_count),0) FROM rt_reservations r WHERE r.id<>NEW.id AND r.store_id=NEW.store_id AND r.source='line' AND r.status NOT IN ('cancelled','no_show') AND r.departed_at IS NULL AND (r.status<>'pending' OR r.hold_expires_at IS NULL OR julianday(r.hold_expires_at)>julianday('now')) AND julianday(r.starts_at)<julianday(i.starts_at,'+'||i.slot_minutes||' minutes') AND julianday(r.ends_at)>julianday(i.starts_at)))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='rt_reservations' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM rt_reservations WHERE rt_reservations.rowid=OLD.rowid AND (rt_reservations.store_id IN (SELECT rt_stores.id FROM rt_stores WHERE rt_stores.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.store_id IS OLD.store_id AND NEW.source IS OLD.source AND (NEW.external_id IS OLD.external_id OR NEW.external_id IS NULL) AND (NEW.hub_source IS OLD.hub_source OR NEW.hub_source IS NULL) AND (NEW.customer_name IS OLD.customer_name OR NEW.customer_name IS '') AND (NEW.customer_phone IS OLD.customer_phone OR NEW.customer_phone IS NULL) AND (NEW.line_uid IS OLD.line_uid OR NEW.line_uid IS NULL) AND NEW.guest_count IS OLD.guest_count AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.table_id IS OLD.table_id AND NEW.course_id IS OLD.course_id AND NEW.status IS OLD.status AND (NEW.allergy_note IS OLD.allergy_note OR NEW.allergy_note IS NULL) AND (NEW.note IS OLD.note OR NEW.note IS NULL) AND NEW.sync_direction IS OLD.sync_direction AND NEW.source_updated_at IS OLD.source_updated_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.media_id IS OLD.media_id AND NEW.hold_expires_at IS OLD.hold_expires_at AND (NEW.cancel_reason IS OLD.cancel_reason OR NEW.cancel_reason IS NULL) AND NEW.stay_minutes IS OLD.stay_minutes AND (NEW.media_store_code IS OLD.media_store_code OR NEW.media_store_code IS NULL) AND (NEW.table_label IS OLD.table_label OR NEW.table_label IS NULL) AND NEW.inbound_email_id IS OLD.inbound_email_id AND NEW.parser_key IS OLD.parser_key AND (NEW.parser_version IS OLD.parser_version OR NEW.parser_version IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.customer_version IS OLD.customer_version AND (NEW.customer_request_id IS OLD.customer_request_id OR NEW.customer_request_id IS NULL) AND (NEW.dining_snapshot_json IS OLD.dining_snapshot_json OR NEW.dining_snapshot_json IS NULL) AND NEW.departed_at IS OLD.departed_at AND NEW.staff_id IS OLD.staff_id AND NEW.confirmation_revision IS OLD.confirmation_revision AND NEW.customer_anonymized IS OLD.customer_anonymized AND (NEW.allergies_json IS OLD.allergies_json OR NEW.allergies_json IS NULL) AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.staff_memo IS OLD.staff_memo OR NEW.staff_memo IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'customer_line_capacity'); END;

DROP TRIGGER IF EXISTS rt_customer_table_update;

CREATE TRIGGER rt_customer_table_update BEFORE UPDATE OF departed_at,table_id,starts_at,ends_at,status ON rt_reservations
WHEN (NEW.status NOT IN ('cancelled','no_show') AND NEW.departed_at IS NULL AND (NEW.status<>'pending' OR NEW.hold_expires_at IS NULL OR julianday(NEW.hold_expires_at)>julianday('now')) AND NEW.table_id IS NOT NULL AND EXISTS(SELECT 1 FROM rt_reservations r WHERE r.store_id=NEW.store_id AND r.table_id=NEW.table_id AND r.id<>NEW.id AND r.status NOT IN ('cancelled','no_show') AND r.departed_at IS NULL AND (r.status<>'pending' OR r.hold_expires_at IS NULL OR julianday(r.hold_expires_at)>julianday('now')) AND (NEW.customer_request_id IS NOT NULL OR r.customer_request_id IS NOT NULL) AND julianday(r.starts_at)<julianday(NEW.ends_at) AND julianday(r.ends_at)>julianday(NEW.starts_at))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='rt_reservations' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM rt_reservations WHERE rt_reservations.rowid=OLD.rowid AND (rt_reservations.store_id IN (SELECT rt_stores.id FROM rt_stores WHERE rt_stores.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.store_id IS OLD.store_id AND NEW.source IS OLD.source AND (NEW.external_id IS OLD.external_id OR NEW.external_id IS NULL) AND (NEW.hub_source IS OLD.hub_source OR NEW.hub_source IS NULL) AND (NEW.customer_name IS OLD.customer_name OR NEW.customer_name IS '') AND (NEW.customer_phone IS OLD.customer_phone OR NEW.customer_phone IS NULL) AND (NEW.line_uid IS OLD.line_uid OR NEW.line_uid IS NULL) AND NEW.guest_count IS OLD.guest_count AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.table_id IS OLD.table_id AND NEW.course_id IS OLD.course_id AND NEW.status IS OLD.status AND (NEW.allergy_note IS OLD.allergy_note OR NEW.allergy_note IS NULL) AND (NEW.note IS OLD.note OR NEW.note IS NULL) AND NEW.sync_direction IS OLD.sync_direction AND NEW.source_updated_at IS OLD.source_updated_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.media_id IS OLD.media_id AND NEW.hold_expires_at IS OLD.hold_expires_at AND (NEW.cancel_reason IS OLD.cancel_reason OR NEW.cancel_reason IS NULL) AND NEW.stay_minutes IS OLD.stay_minutes AND (NEW.media_store_code IS OLD.media_store_code OR NEW.media_store_code IS NULL) AND (NEW.table_label IS OLD.table_label OR NEW.table_label IS NULL) AND NEW.inbound_email_id IS OLD.inbound_email_id AND NEW.parser_key IS OLD.parser_key AND (NEW.parser_version IS OLD.parser_version OR NEW.parser_version IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.customer_version IS OLD.customer_version AND (NEW.customer_request_id IS OLD.customer_request_id OR NEW.customer_request_id IS NULL) AND (NEW.dining_snapshot_json IS OLD.dining_snapshot_json OR NEW.dining_snapshot_json IS NULL) AND NEW.departed_at IS OLD.departed_at AND NEW.staff_id IS OLD.staff_id AND NEW.confirmation_revision IS OLD.confirmation_revision AND NEW.customer_anonymized IS OLD.customer_anonymized AND (NEW.allergies_json IS OLD.allergies_json OR NEW.allergies_json IS NULL) AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.staff_memo IS OLD.staff_memo OR NEW.staff_memo IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'customer_table_conflict'); END;

DROP TRIGGER IF EXISTS rt_departure_preserve_visit;

CREATE TRIGGER rt_departure_preserve_visit BEFORE UPDATE OF status ON rt_reservations
WHEN (OLD.departed_at IS NOT NULL AND NEW.status IS NOT OLD.status) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='rt_reservations' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM rt_reservations WHERE rt_reservations.rowid=OLD.rowid AND (rt_reservations.store_id IN (SELECT rt_stores.id FROM rt_stores WHERE rt_stores.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.store_id IS OLD.store_id AND NEW.source IS OLD.source AND (NEW.external_id IS OLD.external_id OR NEW.external_id IS NULL) AND (NEW.hub_source IS OLD.hub_source OR NEW.hub_source IS NULL) AND (NEW.customer_name IS OLD.customer_name OR NEW.customer_name IS '') AND (NEW.customer_phone IS OLD.customer_phone OR NEW.customer_phone IS NULL) AND (NEW.line_uid IS OLD.line_uid OR NEW.line_uid IS NULL) AND NEW.guest_count IS OLD.guest_count AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.table_id IS OLD.table_id AND NEW.course_id IS OLD.course_id AND NEW.status IS OLD.status AND (NEW.allergy_note IS OLD.allergy_note OR NEW.allergy_note IS NULL) AND (NEW.note IS OLD.note OR NEW.note IS NULL) AND NEW.sync_direction IS OLD.sync_direction AND NEW.source_updated_at IS OLD.source_updated_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.media_id IS OLD.media_id AND NEW.hold_expires_at IS OLD.hold_expires_at AND (NEW.cancel_reason IS OLD.cancel_reason OR NEW.cancel_reason IS NULL) AND NEW.stay_minutes IS OLD.stay_minutes AND (NEW.media_store_code IS OLD.media_store_code OR NEW.media_store_code IS NULL) AND (NEW.table_label IS OLD.table_label OR NEW.table_label IS NULL) AND NEW.inbound_email_id IS OLD.inbound_email_id AND NEW.parser_key IS OLD.parser_key AND (NEW.parser_version IS OLD.parser_version OR NEW.parser_version IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.customer_version IS OLD.customer_version AND (NEW.customer_request_id IS OLD.customer_request_id OR NEW.customer_request_id IS NULL) AND (NEW.dining_snapshot_json IS OLD.dining_snapshot_json OR NEW.dining_snapshot_json IS NULL) AND NEW.departed_at IS OLD.departed_at AND NEW.staff_id IS OLD.staff_id AND NEW.confirmation_revision IS OLD.confirmation_revision AND NEW.customer_anonymized IS OLD.customer_anonymized AND (NEW.allergies_json IS OLD.allergies_json OR NEW.allergies_json IS NULL) AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.staff_memo IS OLD.staff_memo OR NEW.staff_memo IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'undo_departure_first'); END;

DROP TRIGGER IF EXISTS rt_departure_requires_visit;

CREATE TRIGGER rt_departure_requires_visit BEFORE UPDATE OF departed_at ON rt_reservations
WHEN (NEW.departed_at IS NOT NULL AND (NEW.status NOT IN ('visited','seated') OR NOT EXISTS( SELECT 1 FROM rt_seat_visit_marks m WHERE m.reservation_id=NEW.id AND m.kind='visited' AND m.undone_at IS NULL AND julianday(m.marked_at)<=julianday(NEW.departed_at)))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='rt_reservations' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM rt_reservations WHERE rt_reservations.rowid=OLD.rowid AND (rt_reservations.store_id IN (SELECT rt_stores.id FROM rt_stores WHERE rt_stores.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.store_id IS OLD.store_id AND NEW.source IS OLD.source AND (NEW.external_id IS OLD.external_id OR NEW.external_id IS NULL) AND (NEW.hub_source IS OLD.hub_source OR NEW.hub_source IS NULL) AND (NEW.customer_name IS OLD.customer_name OR NEW.customer_name IS '') AND (NEW.customer_phone IS OLD.customer_phone OR NEW.customer_phone IS NULL) AND (NEW.line_uid IS OLD.line_uid OR NEW.line_uid IS NULL) AND NEW.guest_count IS OLD.guest_count AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.table_id IS OLD.table_id AND NEW.course_id IS OLD.course_id AND NEW.status IS OLD.status AND (NEW.allergy_note IS OLD.allergy_note OR NEW.allergy_note IS NULL) AND (NEW.note IS OLD.note OR NEW.note IS NULL) AND NEW.sync_direction IS OLD.sync_direction AND NEW.source_updated_at IS OLD.source_updated_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.media_id IS OLD.media_id AND NEW.hold_expires_at IS OLD.hold_expires_at AND (NEW.cancel_reason IS OLD.cancel_reason OR NEW.cancel_reason IS NULL) AND NEW.stay_minutes IS OLD.stay_minutes AND (NEW.media_store_code IS OLD.media_store_code OR NEW.media_store_code IS NULL) AND (NEW.table_label IS OLD.table_label OR NEW.table_label IS NULL) AND NEW.inbound_email_id IS OLD.inbound_email_id AND NEW.parser_key IS OLD.parser_key AND (NEW.parser_version IS OLD.parser_version OR NEW.parser_version IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.customer_version IS OLD.customer_version AND (NEW.customer_request_id IS OLD.customer_request_id OR NEW.customer_request_id IS NULL) AND (NEW.dining_snapshot_json IS OLD.dining_snapshot_json OR NEW.dining_snapshot_json IS NULL) AND NEW.departed_at IS OLD.departed_at AND NEW.staff_id IS OLD.staff_id AND NEW.confirmation_revision IS OLD.confirmation_revision AND NEW.customer_anonymized IS OLD.customer_anonymized AND (NEW.allergies_json IS OLD.allergies_json OR NEW.allergies_json IS NULL) AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.staff_memo IS OLD.staff_memo OR NEW.staff_memo IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'departure_requires_visit'); END;

DROP TRIGGER IF EXISTS rt_departure_undo_closure;

CREATE TRIGGER rt_departure_undo_closure BEFORE UPDATE OF departed_at ON rt_reservations
WHEN (OLD.departed_at IS NOT NULL AND NEW.departed_at IS NULL AND EXISTS(SELECT 1 FROM rt_closures c,json_each(c.periods_json) p WHERE c.store_id=NEW.store_id AND c.archived_at IS NULL AND (json_array_length(c.table_ids_json)=0 OR EXISTS(SELECT 1 FROM rt_reservation_table_links l,json_each(c.table_ids_json) t WHERE l.reservation_id=NEW.id AND l.table_id=t.value)) AND julianday(json_extract(p.value,'$.startsAt'))<julianday(NEW.ends_at) AND julianday(json_extract(p.value,'$.endsAt'))>julianday(NEW.starts_at))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='rt_reservations' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM rt_reservations WHERE rt_reservations.rowid=OLD.rowid AND (rt_reservations.store_id IN (SELECT rt_stores.id FROM rt_stores WHERE rt_stores.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.store_id IS OLD.store_id AND NEW.source IS OLD.source AND (NEW.external_id IS OLD.external_id OR NEW.external_id IS NULL) AND (NEW.hub_source IS OLD.hub_source OR NEW.hub_source IS NULL) AND (NEW.customer_name IS OLD.customer_name OR NEW.customer_name IS '') AND (NEW.customer_phone IS OLD.customer_phone OR NEW.customer_phone IS NULL) AND (NEW.line_uid IS OLD.line_uid OR NEW.line_uid IS NULL) AND NEW.guest_count IS OLD.guest_count AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.table_id IS OLD.table_id AND NEW.course_id IS OLD.course_id AND NEW.status IS OLD.status AND (NEW.allergy_note IS OLD.allergy_note OR NEW.allergy_note IS NULL) AND (NEW.note IS OLD.note OR NEW.note IS NULL) AND NEW.sync_direction IS OLD.sync_direction AND NEW.source_updated_at IS OLD.source_updated_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.media_id IS OLD.media_id AND NEW.hold_expires_at IS OLD.hold_expires_at AND (NEW.cancel_reason IS OLD.cancel_reason OR NEW.cancel_reason IS NULL) AND NEW.stay_minutes IS OLD.stay_minutes AND (NEW.media_store_code IS OLD.media_store_code OR NEW.media_store_code IS NULL) AND (NEW.table_label IS OLD.table_label OR NEW.table_label IS NULL) AND NEW.inbound_email_id IS OLD.inbound_email_id AND NEW.parser_key IS OLD.parser_key AND (NEW.parser_version IS OLD.parser_version OR NEW.parser_version IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.customer_version IS OLD.customer_version AND (NEW.customer_request_id IS OLD.customer_request_id OR NEW.customer_request_id IS NULL) AND (NEW.dining_snapshot_json IS OLD.dining_snapshot_json OR NEW.dining_snapshot_json IS NULL) AND NEW.departed_at IS OLD.departed_at AND NEW.staff_id IS OLD.staff_id AND NEW.confirmation_revision IS OLD.confirmation_revision AND NEW.customer_anonymized IS OLD.customer_anonymized AND (NEW.allergies_json IS OLD.allergies_json OR NEW.allergies_json IS NULL) AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.staff_memo IS OLD.staff_memo OR NEW.staff_memo IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'closure_conflict'); END;

DROP TRIGGER IF EXISTS rt_departure_undo_stopped;

CREATE TRIGGER rt_departure_undo_stopped BEFORE UPDATE OF departed_at ON rt_reservations
WHEN (OLD.departed_at IS NOT NULL AND NEW.departed_at IS NULL AND EXISTS(SELECT 1 FROM rt_reservation_table_links l JOIN rt_tables t ON t.id=l.table_id WHERE l.reservation_id=NEW.id AND t.is_active=0)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='rt_reservations' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM rt_reservations WHERE rt_reservations.rowid=OLD.rowid AND (rt_reservations.store_id IN (SELECT rt_stores.id FROM rt_stores WHERE rt_stores.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.store_id IS OLD.store_id AND NEW.source IS OLD.source AND (NEW.external_id IS OLD.external_id OR NEW.external_id IS NULL) AND (NEW.hub_source IS OLD.hub_source OR NEW.hub_source IS NULL) AND (NEW.customer_name IS OLD.customer_name OR NEW.customer_name IS '') AND (NEW.customer_phone IS OLD.customer_phone OR NEW.customer_phone IS NULL) AND (NEW.line_uid IS OLD.line_uid OR NEW.line_uid IS NULL) AND NEW.guest_count IS OLD.guest_count AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.table_id IS OLD.table_id AND NEW.course_id IS OLD.course_id AND NEW.status IS OLD.status AND (NEW.allergy_note IS OLD.allergy_note OR NEW.allergy_note IS NULL) AND (NEW.note IS OLD.note OR NEW.note IS NULL) AND NEW.sync_direction IS OLD.sync_direction AND NEW.source_updated_at IS OLD.source_updated_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.media_id IS OLD.media_id AND NEW.hold_expires_at IS OLD.hold_expires_at AND (NEW.cancel_reason IS OLD.cancel_reason OR NEW.cancel_reason IS NULL) AND NEW.stay_minutes IS OLD.stay_minutes AND (NEW.media_store_code IS OLD.media_store_code OR NEW.media_store_code IS NULL) AND (NEW.table_label IS OLD.table_label OR NEW.table_label IS NULL) AND NEW.inbound_email_id IS OLD.inbound_email_id AND NEW.parser_key IS OLD.parser_key AND (NEW.parser_version IS OLD.parser_version OR NEW.parser_version IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.customer_version IS OLD.customer_version AND (NEW.customer_request_id IS OLD.customer_request_id OR NEW.customer_request_id IS NULL) AND (NEW.dining_snapshot_json IS OLD.dining_snapshot_json OR NEW.dining_snapshot_json IS NULL) AND NEW.departed_at IS OLD.departed_at AND NEW.staff_id IS OLD.staff_id AND NEW.confirmation_revision IS OLD.confirmation_revision AND NEW.customer_anonymized IS OLD.customer_anonymized AND (NEW.allergies_json IS OLD.allergies_json OR NEW.allergies_json IS NULL) AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.staff_memo IS OLD.staff_memo OR NEW.staff_memo IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'restaurant_table_conflict'); END;

DROP TRIGGER IF EXISTS rt_followup_approval_check;

CREATE TRIGGER rt_followup_approval_check BEFORE UPDATE OF status ON rt_approval_requests
WHEN (NEW.status='approved' AND json_extract(NEW.payload_json,'$.operation')='start_restaurant_followup' AND NOT EXISTS(SELECT 1 FROM rt_store_followup_templates t JOIN scenarios s ON s.id=t.scenario_id JOIN rt_stores store ON store.id=t.store_id WHERE t.store_id=NEW.store_id AND t.approval_id=NEW.id AND t.sending_status='pending' AND t.template_version=json_extract(NEW.payload_json,'$.templateVersion') AND t.approved_version_id=json_extract(NEW.payload_json,'$.scenarioVersionId') AND s.current_published_version_id=t.approved_version_id AND s.line_account_id=store.line_account_id AND store.line_account_id=json_extract(NEW.payload_json,'$.lineAccountId') AND EXISTS(SELECT 1 FROM scenario_versions v WHERE v.id=t.approved_version_id AND v.status='published'))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='rt_approval_requests' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM rt_approval_requests WHERE rt_approval_requests.rowid=OLD.rowid AND (rt_approval_requests.organization_id IN (SELECT rt_organizations.id FROM rt_organizations WHERE rt_organizations.tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.organization_id IS OLD.organization_id AND NEW.store_id IS OLD.store_id AND NEW.kind IS OLD.kind AND (NEW.title IS OLD.title OR NEW.title IS '') AND NEW.status IS OLD.status AND (NEW.payload_json IS OLD.payload_json OR NEW.payload_json IS '{}') AND (NEW.requested_by IS OLD.requested_by OR NEW.requested_by IS NULL) AND (NEW.reviewed_by IS OLD.reviewed_by OR NEW.reviewed_by IS NULL) AND (NEW.review_comment IS OLD.review_comment OR NEW.review_comment IS NULL) AND NEW.scheduled_at IS OLD.scheduled_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT,'followup_approval_version_conflict'); END;

DROP TRIGGER IF EXISTS rt_reservation_hold_update;

CREATE TRIGGER rt_reservation_hold_update BEFORE UPDATE OF departed_at,table_id, starts_at, ends_at, status ON rt_reservations
WHEN (NEW.table_id IS NOT NULL AND NEW.status NOT IN ('cancelled', 'no_show') AND NEW.departed_at IS NULL AND EXISTS (SELECT 1 FROM rt_reservations r WHERE r.id <> NEW.id AND r.store_id = NEW.store_id AND r.table_id = NEW.table_id AND r.status NOT IN ('cancelled', 'no_show') AND r.departed_at IS NULL AND datetime(r.starts_at) < datetime(NEW.ends_at) AND datetime(r.ends_at) > datetime(NEW.starts_at) AND (NEW.hold_expires_at IS NOT NULL OR r.hold_expires_at IS NOT NULL) AND (r.hold_expires_at IS NULL OR r.status <> 'pending' OR datetime(r.hold_expires_at) > datetime('now')))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='rt_reservations' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM rt_reservations WHERE rt_reservations.rowid=OLD.rowid AND (rt_reservations.store_id IN (SELECT rt_stores.id FROM rt_stores WHERE rt_stores.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.store_id IS OLD.store_id AND NEW.source IS OLD.source AND (NEW.external_id IS OLD.external_id OR NEW.external_id IS NULL) AND (NEW.hub_source IS OLD.hub_source OR NEW.hub_source IS NULL) AND (NEW.customer_name IS OLD.customer_name OR NEW.customer_name IS '') AND (NEW.customer_phone IS OLD.customer_phone OR NEW.customer_phone IS NULL) AND (NEW.line_uid IS OLD.line_uid OR NEW.line_uid IS NULL) AND NEW.guest_count IS OLD.guest_count AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.table_id IS OLD.table_id AND NEW.course_id IS OLD.course_id AND NEW.status IS OLD.status AND (NEW.allergy_note IS OLD.allergy_note OR NEW.allergy_note IS NULL) AND (NEW.note IS OLD.note OR NEW.note IS NULL) AND NEW.sync_direction IS OLD.sync_direction AND NEW.source_updated_at IS OLD.source_updated_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.media_id IS OLD.media_id AND NEW.hold_expires_at IS OLD.hold_expires_at AND (NEW.cancel_reason IS OLD.cancel_reason OR NEW.cancel_reason IS NULL) AND NEW.stay_minutes IS OLD.stay_minutes AND (NEW.media_store_code IS OLD.media_store_code OR NEW.media_store_code IS NULL) AND (NEW.table_label IS OLD.table_label OR NEW.table_label IS NULL) AND NEW.inbound_email_id IS OLD.inbound_email_id AND NEW.parser_key IS OLD.parser_key AND (NEW.parser_version IS OLD.parser_version OR NEW.parser_version IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.customer_version IS OLD.customer_version AND (NEW.customer_request_id IS OLD.customer_request_id OR NEW.customer_request_id IS NULL) AND (NEW.dining_snapshot_json IS OLD.dining_snapshot_json OR NEW.dining_snapshot_json IS NULL) AND NEW.departed_at IS OLD.departed_at AND NEW.staff_id IS OLD.staff_id AND NEW.confirmation_revision IS OLD.confirmation_revision AND NEW.customer_anonymized IS OLD.customer_anonymized AND (NEW.allergies_json IS OLD.allergies_json OR NEW.allergies_json IS NULL) AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.staff_memo IS OLD.staff_memo OR NEW.staff_memo IS NULL)),0)
BEGIN SELECT RAISE(ABORT, 'restaurant_table_conflict'); END;

DROP TRIGGER IF EXISTS rt_reservations_linked_time_update;

CREATE TRIGGER rt_reservations_linked_time_update BEFORE UPDATE OF departed_at,starts_at,ends_at,status,hold_expires_at ON rt_reservations
WHEN (NEW.table_id IS OLD.table_id AND NEW.guest_count=OLD.guest_count AND NEW.status NOT IN('cancelled','no_show') AND NEW.departed_at IS NULL AND (NEW.status<>'pending' OR NEW.hold_expires_at IS NULL OR julianday(NEW.hold_expires_at)>julianday('now')) AND (EXISTS(SELECT 1 FROM rt_reservations r JOIN rt_reservation_table_links l ON l.reservation_id=r.id WHERE r.store_id=NEW.store_id AND r.id<>NEW.id AND r.status NOT IN('cancelled','no_show') AND r.departed_at IS NULL AND (r.status<>'pending' OR r.hold_expires_at IS NULL OR julianday(r.hold_expires_at)>julianday('now')) AND l.table_id IN (SELECT table_id FROM rt_reservation_table_links WHERE reservation_id=NEW.id) AND julianday(r.starts_at)<julianday(NEW.ends_at) AND julianday(r.ends_at)>julianday(NEW.starts_at)) OR EXISTS(SELECT 1 FROM rt_seat_waitlist w JOIN rt_seat_waitlist_table_links l ON l.waitlist_id=w.id WHERE w.store_id=NEW.store_id AND w.status='invited' AND julianday(w.hold_expires_at)>julianday('now') AND l.table_id IN (SELECT table_id FROM rt_reservation_table_links WHERE reservation_id=NEW.id) AND julianday(w.starts_at)<julianday(NEW.ends_at) AND julianday(COALESCE(w.ends_at,datetime(w.starts_at,'+120 minutes')))>julianday(NEW.starts_at)))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='rt_reservations' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM rt_reservations WHERE rt_reservations.rowid=OLD.rowid AND (rt_reservations.store_id IN (SELECT rt_stores.id FROM rt_stores WHERE rt_stores.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.store_id IS OLD.store_id AND NEW.source IS OLD.source AND (NEW.external_id IS OLD.external_id OR NEW.external_id IS NULL) AND (NEW.hub_source IS OLD.hub_source OR NEW.hub_source IS NULL) AND (NEW.customer_name IS OLD.customer_name OR NEW.customer_name IS '') AND (NEW.customer_phone IS OLD.customer_phone OR NEW.customer_phone IS NULL) AND (NEW.line_uid IS OLD.line_uid OR NEW.line_uid IS NULL) AND NEW.guest_count IS OLD.guest_count AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.table_id IS OLD.table_id AND NEW.course_id IS OLD.course_id AND NEW.status IS OLD.status AND (NEW.allergy_note IS OLD.allergy_note OR NEW.allergy_note IS NULL) AND (NEW.note IS OLD.note OR NEW.note IS NULL) AND NEW.sync_direction IS OLD.sync_direction AND NEW.source_updated_at IS OLD.source_updated_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.media_id IS OLD.media_id AND NEW.hold_expires_at IS OLD.hold_expires_at AND (NEW.cancel_reason IS OLD.cancel_reason OR NEW.cancel_reason IS NULL) AND NEW.stay_minutes IS OLD.stay_minutes AND (NEW.media_store_code IS OLD.media_store_code OR NEW.media_store_code IS NULL) AND (NEW.table_label IS OLD.table_label OR NEW.table_label IS NULL) AND NEW.inbound_email_id IS OLD.inbound_email_id AND NEW.parser_key IS OLD.parser_key AND (NEW.parser_version IS OLD.parser_version OR NEW.parser_version IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.customer_version IS OLD.customer_version AND (NEW.customer_request_id IS OLD.customer_request_id OR NEW.customer_request_id IS NULL) AND (NEW.dining_snapshot_json IS OLD.dining_snapshot_json OR NEW.dining_snapshot_json IS NULL) AND NEW.departed_at IS OLD.departed_at AND NEW.staff_id IS OLD.staff_id AND NEW.confirmation_revision IS OLD.confirmation_revision AND NEW.customer_anonymized IS OLD.customer_anonymized AND (NEW.allergies_json IS OLD.allergies_json OR NEW.allergies_json IS NULL) AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.staff_memo IS OLD.staff_memo OR NEW.staff_memo IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'restaurant_table_conflict'); END;

DROP TRIGGER IF EXISTS rt_waitlist_reservation_update;

CREATE TRIGGER rt_waitlist_reservation_update BEFORE UPDATE OF departed_at,table_id,starts_at,ends_at,status ON rt_reservations
WHEN (NEW.status NOT IN ('cancelled','no_show') AND NEW.departed_at IS NULL AND ((NEW.waitlist_entry_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM rt_seat_waitlist w JOIN rt_reservations r ON r.waitlist_entry_id=w.id WHERE r.id=NEW.id AND w.id=NEW.waitlist_entry_id AND w.status='converted') AND NOT EXISTS(SELECT 1 FROM rt_seat_waitlist w WHERE w.id=NEW.waitlist_entry_id AND w.store_id=NEW.store_id AND w.line_uid=NEW.line_uid AND w.table_id=NEW.table_id AND w.guest_count=NEW.guest_count AND julianday(w.starts_at)=julianday(NEW.starts_at) AND julianday(w.ends_at)=julianday(NEW.ends_at) AND ((w.status='invited' AND julianday(w.hold_expires_at)>julianday('now')) OR (w.status='converted' AND EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=NEW.id AND r.waitlist_entry_id=w.id))))) OR (EXISTS(SELECT 1 FROM rt_seat_waitlist w WHERE w.store_id=NEW.store_id AND w.status='invited' AND julianday(w.hold_expires_at)>julianday('now') AND COALESCE(NEW.waitlist_entry_id,'')<>w.id AND NEW.table_id IS NOT NULL AND w.table_id=NEW.table_id AND julianday(w.starts_at)<julianday(NEW.ends_at) AND julianday(w.ends_at)>julianday(NEW.starts_at))) OR (NEW.waitlist_entry_id IS NOT NULL AND (EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id<>NEW.id AND r.store_id=NEW.store_id AND r.table_id=NEW.table_id AND r.status NOT IN ('cancelled','no_show') AND r.departed_at IS NULL AND (r.status<>'pending' OR r.hold_expires_at IS NULL OR julianday(r.hold_expires_at)>julianday('now')) AND julianday(r.starts_at)<julianday(NEW.ends_at) AND julianday(r.ends_at)>julianday(NEW.starts_at)))))) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='rt_reservations' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM rt_reservations WHERE rt_reservations.rowid=OLD.rowid AND (rt_reservations.store_id IN (SELECT rt_stores.id FROM rt_stores WHERE rt_stores.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.store_id IS OLD.store_id AND NEW.source IS OLD.source AND (NEW.external_id IS OLD.external_id OR NEW.external_id IS NULL) AND (NEW.hub_source IS OLD.hub_source OR NEW.hub_source IS NULL) AND (NEW.customer_name IS OLD.customer_name OR NEW.customer_name IS '') AND (NEW.customer_phone IS OLD.customer_phone OR NEW.customer_phone IS NULL) AND (NEW.line_uid IS OLD.line_uid OR NEW.line_uid IS NULL) AND NEW.guest_count IS OLD.guest_count AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.table_id IS OLD.table_id AND NEW.course_id IS OLD.course_id AND NEW.status IS OLD.status AND (NEW.allergy_note IS OLD.allergy_note OR NEW.allergy_note IS NULL) AND (NEW.note IS OLD.note OR NEW.note IS NULL) AND NEW.sync_direction IS OLD.sync_direction AND NEW.source_updated_at IS OLD.source_updated_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.media_id IS OLD.media_id AND NEW.hold_expires_at IS OLD.hold_expires_at AND (NEW.cancel_reason IS OLD.cancel_reason OR NEW.cancel_reason IS NULL) AND NEW.stay_minutes IS OLD.stay_minutes AND (NEW.media_store_code IS OLD.media_store_code OR NEW.media_store_code IS NULL) AND (NEW.table_label IS OLD.table_label OR NEW.table_label IS NULL) AND NEW.inbound_email_id IS OLD.inbound_email_id AND NEW.parser_key IS OLD.parser_key AND (NEW.parser_version IS OLD.parser_version OR NEW.parser_version IS NULL) AND (NEW.waitlist_entry_id IS OLD.waitlist_entry_id OR NEW.waitlist_entry_id IS NULL) AND NEW.customer_version IS OLD.customer_version AND (NEW.customer_request_id IS OLD.customer_request_id OR NEW.customer_request_id IS NULL) AND (NEW.dining_snapshot_json IS OLD.dining_snapshot_json OR NEW.dining_snapshot_json IS NULL) AND NEW.departed_at IS OLD.departed_at AND NEW.staff_id IS OLD.staff_id AND NEW.confirmation_revision IS OLD.confirmation_revision AND NEW.customer_anonymized IS OLD.customer_anonymized AND (NEW.allergies_json IS OLD.allergies_json OR NEW.allergies_json IS NULL) AND (NEW.entry_point IS OLD.entry_point OR NEW.entry_point IS NULL) AND (NEW.staff_memo IS OLD.staff_memo OR NEW.staff_memo IS NULL)),0)
BEGIN SELECT RAISE(ABORT,'restaurant_table_conflict'); END;

DROP TRIGGER IF EXISTS style_event_bookings_update_capacity;

CREATE TRIGGER style_event_bookings_update_capacity BEFORE UPDATE ON event_bookings
WHEN (NEW.status IN('requested','confirmed') AND EXISTS(SELECT 1 FROM event_slots s WHERE s.id=NEW.slot_id AND (s.classroom_capacity IS NOT NULL OR s.online_capacity IS NOT NULL)
 AND CASE WHEN NEW.participation_mode='classroom' THEN s.classroom_capacity ELSE s.online_capacity END IS NOT NULL
 AND COALESCE((SELECT SUM(b.party_size) FROM event_bookings b WHERE b.slot_id=s.id AND b.id<>NEW.id AND b.participation_mode=NEW.participation_mode AND b.status IN('requested','confirmed')),0)
 + COALESCE((SELECT SUM(w.party_size) FROM event_waitlist w WHERE w.slot_id=s.id AND w.participation_mode=NEW.participation_mode AND w.status IN('offered','accepted') AND w.identity_key IS NOT NEW.identity_key),0)
 + NEW.party_size > CASE WHEN NEW.participation_mode='classroom' THEN s.classroom_capacity ELSE s.online_capacity END)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='event_bookings' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM event_bookings WHERE event_bookings.rowid=OLD.rowid AND (event_bookings.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.event_id IS OLD.event_id AND NEW.slot_id IS OLD.slot_id AND NEW.friend_id IS OLD.friend_id AND NEW.status IS OLD.status AND (NEW.customer_note IS OLD.customer_note OR NEW.customer_note IS NULL) AND (NEW.internal_note IS OLD.internal_note OR NEW.internal_note IS NULL) AND NEW.requested_at IS OLD.requested_at AND NEW.decided_at IS OLD.decided_at AND (NEW.decided_by_staff_id IS OLD.decided_by_staff_id OR NEW.decided_by_staff_id IS NULL) AND NEW.cancelled_at IS OLD.cancelled_at AND NEW.cancelled_by IS OLD.cancelled_by AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND (NEW.identity_key IS OLD.identity_key OR NEW.identity_key IS NULL) AND NEW.party_size IS OLD.party_size AND (NEW.answer_snapshot_json IS OLD.answer_snapshot_json OR NEW.answer_snapshot_json IS NULL) AND NEW.first_participation IS OLD.first_participation AND NEW.first_participation_attended_count IS OLD.first_participation_attended_count AND NEW.first_participation_checked_at IS OLD.first_participation_checked_at AND NEW.event_version_id IS OLD.event_version_id AND (NEW.event_snapshot_json IS OLD.event_snapshot_json OR NEW.event_snapshot_json IS NULL) AND NEW.approval_expires_at IS OLD.approval_expires_at AND NEW.participation_mode IS OLD.participation_mode AND NEW.absence_reported_at IS OLD.absence_reported_at AND NEW.lock_version IS OLD.lock_version AND NEW.confirmation_revision IS OLD.confirmation_revision),0)
BEGIN SELECT RAISE(ABORT,'style_mode_capacity_full'); END;

DROP TRIGGER IF EXISTS style_slot_capacity_update;

CREATE TRIGGER style_slot_capacity_update BEFORE UPDATE OF classroom_capacity,online_capacity ON event_slots
WHEN (EXISTS(SELECT 1 FROM (SELECT 'classroom' mode,NEW.classroom_capacity capacity UNION ALL SELECT 'online',NEW.online_capacity) c WHERE c.capacity IS NOT NULL
 AND COALESCE((SELECT SUM(party_size) FROM event_bookings b WHERE b.slot_id=NEW.id AND b.participation_mode=c.mode AND b.status IN('requested','confirmed')),0)
 +COALESCE((SELECT SUM(party_size) FROM event_waitlist w WHERE w.slot_id=NEW.id AND w.participation_mode=c.mode AND w.status IN('offered','accepted')),0)>c.capacity)) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='event_slots' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM event_slots WHERE event_slots.rowid=OLD.rowid AND (event_slots.event_id IN (SELECT events.id FROM events WHERE events.rowid IN (
      WITH target(id) AS (SELECT g.tenant_id)
      SELECT purge_own_events.rowid FROM events purge_own_events
      WHERE (purge_own_events.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = (SELECT id FROM target))
          OR ((purge_own_events.line_account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM line_accounts purge_main
      WHERE purge_main.id = purge_own_events.line_account_id
        AND (purge_main.tenant_id IS (SELECT id FROM target) OR NOT EXISTS (SELECT 1 FROM (SELECT purge_main_owner_t.id FROM tenants purge_main_owner_t WHERE (purge_main_owner_t.data_purged_at IS NOT NULL
    AND (purge_main_owner_t.plan_status = 'canceled'
      OR (purge_main_owner_t.plan_status = 'trialing' AND julianday(purge_main_owner_t.trial_ends_at) <= julianday(purge_main_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_main_owner_t_contract
      WHERE purge_main_owner_t_contract.tenant_id = purge_main_owner_t.id AND purge_main_owner_t_contract.status IS NOT 'ended'))) purge_main_owner
          WHERE purge_main_owner.id = purge_main.tenant_id)))) AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(purge_own_events.account_ids) THEN purge_own_events.account_ids ELSE '[]' END) purge_listed
      JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
      WHERE purge_listed_store.tenant_id = (SELECT id FROM target))))
        AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(purge_own_events.account_ids) THEN purge_own_events.account_ids ELSE '[]' END) purge_listed
    JOIN line_accounts purge_listed_store ON purge_listed_store.id = purge_listed.value
    WHERE purge_listed_store.tenant_id IS NOT (SELECT id FROM target)
      AND NOT EXISTS (SELECT 1 FROM (SELECT purge_listed_owner_t.id FROM tenants purge_listed_owner_t WHERE (purge_listed_owner_t.data_purged_at IS NOT NULL
    AND (purge_listed_owner_t.plan_status = 'canceled'
      OR (purge_listed_owner_t.plan_status = 'trialing' AND julianday(purge_listed_owner_t.trial_ends_at) <= julianday(purge_listed_owner_t.data_purged_at)))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing purge_listed_owner_t_contract
      WHERE purge_listed_owner_t_contract.tenant_id = purge_listed_owner_t.id AND purge_listed_owner_t_contract.status IS NOT 'ended'))) purge_listed_owner WHERE purge_listed_owner.id = purge_listed_store.tenant_id))))))) AND NEW.id IS OLD.id AND NEW.event_id IS OLD.event_id AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.capacity IS OLD.capacity AND NEW.is_active IS OLD.is_active AND NEW.sort_order IS OLD.sort_order AND NEW.deleted_at IS OLD.deleted_at AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.version IS OLD.version AND (NEW.client_key IS OLD.client_key OR NEW.client_key IS NULL) AND NEW.instructor_id IS OLD.instructor_id AND NEW.classroom_capacity IS OLD.classroom_capacity AND NEW.online_capacity IS OLD.online_capacity),0)
BEGIN SELECT RAISE(ABORT,'style_mode_capacity_full'); END;

DROP TRIGGER IF EXISTS trg_action_score_published_version_immutable;

CREATE TRIGGER trg_action_score_published_version_immutable
BEFORE UPDATE ON action_score_rule_versions
WHEN (OLD.status = 'published') AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='action_score_rule_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM action_score_rule_versions WHERE action_score_rule_versions.rowid=OLD.rowid AND (action_score_rule_versions.rule_set_id IN (SELECT action_score_rule_sets.id FROM action_score_rule_sets WHERE action_score_rule_sets.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.rule_set_id IS OLD.rule_set_id AND NEW.version_number IS OLD.version_number AND NEW.status IS OLD.status AND (NEW.rules_json IS OLD.rules_json OR NEW.rules_json IS '[]') AND NEW.min_score IS OLD.min_score AND NEW.max_score IS OLD.max_score AND NEW.normal_min IS OLD.normal_min AND NEW.high_min IS OLD.high_min AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND (NEW.published_by IS OLD.published_by OR NEW.published_by IS NULL) AND NEW.published_at IS OLD.published_at),0)
BEGIN SELECT RAISE(ABORT, 'published action score version is immutable'); END;

DROP TRIGGER IF EXISTS trg_ad_platforms_account_required_update;

CREATE TRIGGER trg_ad_platforms_account_required_update
BEFORE UPDATE OF line_account_id ON ad_platforms
WHEN (NEW.line_account_id IS NULL) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='ad_platforms' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM ad_platforms WHERE ad_platforms.rowid=OLD.rowid AND (ad_platforms.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND (NEW.name IS OLD.name OR (NEW.name GLOB 'purged:*' AND length(NEW.name)=39 AND substr(NEW.name,8) NOT GLOB '*[^0-9a-f]*')) AND (NEW.display_name IS OLD.display_name OR NEW.display_name IS NULL) AND (NEW.config IS OLD.config OR NEW.config IS '') AND NEW.is_active IS OLD.is_active AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.line_account_id IS OLD.line_account_id AND (NEW.config_encrypted IS OLD.config_encrypted OR NEW.config_encrypted IS NULL) AND NEW.verified_at IS OLD.verified_at),0)
BEGIN SELECT RAISE(ABORT, 'ad_platforms.line_account_id cannot be cleared'); END;

DROP TRIGGER IF EXISTS trg_analytics_cross_runs_completed_immutable;

CREATE TRIGGER trg_analytics_cross_runs_completed_immutable
BEFORE UPDATE ON analytics_cross_runs
WHEN (OLD.state IN ('available','partial','unavailable','failed')) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='analytics_cross_runs' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM analytics_cross_runs WHERE analytics_cross_runs.rowid=OLD.rowid AND (analytics_cross_runs.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND (NEW.query_json IS OLD.query_json OR NEW.query_json IS '{}') AND NEW.state IS OLD.state AND (NEW.result_json IS OLD.result_json OR NEW.result_json IS '{}') AND (NEW.error_code IS OLD.error_code OR NEW.error_code IS NULL) AND NEW.period_from IS OLD.period_from AND NEW.period_to IS OLD.period_to AND (NEW.time_zone IS OLD.time_zone OR NEW.time_zone IS '') AND NEW.data_cutoff_at IS OLD.data_cutoff_at AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.started_at IS OLD.started_at AND NEW.completed_at IS OLD.completed_at AND NEW.lease_generation IS OLD.lease_generation AND NEW.result_generation IS OLD.result_generation),0)
BEGIN SELECT RAISE(ABORT, 'analytics_cross_run_immutable'); END;

DROP TRIGGER IF EXISTS trg_analytics_funnel_runs_completed_immutable;

CREATE TRIGGER trg_analytics_funnel_runs_completed_immutable
BEFORE UPDATE ON analytics_funnel_runs
WHEN (OLD.state != 'pending') AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='analytics_funnel_runs' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM analytics_funnel_runs WHERE analytics_funnel_runs.rowid=OLD.rowid AND (analytics_funnel_runs.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.line_account_id IS OLD.line_account_id AND NEW.funnel_id IS OLD.funnel_id AND NEW.funnel_version_id IS OLD.funnel_version_id AND (NEW.cohort_from IS OLD.cohort_from OR NEW.cohort_from IS '') AND (NEW.cohort_to IS OLD.cohort_to OR NEW.cohort_to IS '') AND (NEW.time_zone IS OLD.time_zone OR NEW.time_zone IS '') AND NEW.data_cutoff_at IS OLD.data_cutoff_at AND NEW.state IS OLD.state AND (NEW.result_json IS OLD.result_json OR NEW.result_json IS '{}') AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at),0)
BEGIN SELECT RAISE(ABORT, 'analytics_funnel_run_immutable'); END;

DROP TRIGGER IF EXISTS trg_analytics_funnel_versions_no_update;

CREATE TRIGGER trg_analytics_funnel_versions_no_update
BEFORE UPDATE ON analytics_funnel_versions
WHEN (1) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='analytics_funnel_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM analytics_funnel_versions WHERE analytics_funnel_versions.rowid=OLD.rowid AND (analytics_funnel_versions.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.funnel_id IS OLD.funnel_id AND NEW.line_account_id IS OLD.line_account_id AND NEW.version_number IS OLD.version_number AND NEW.window_days IS OLD.window_days AND (NEW.steps_json IS OLD.steps_json OR NEW.steps_json IS '{}') AND (NEW.segment_json IS OLD.segment_json OR NEW.segment_json IS NULL) AND (NEW.comparison_groups_json IS OLD.comparison_groups_json OR NEW.comparison_groups_json IS '[]') AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at),0)
BEGIN SELECT RAISE(ABORT, 'analytics_funnel_version_immutable'); END;

DROP TRIGGER IF EXISTS trg_analytics_saved_versions_no_update;

CREATE TRIGGER trg_analytics_saved_versions_no_update
BEFORE UPDATE ON analytics_saved_analysis_versions
WHEN (1) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='analytics_saved_analysis_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM analytics_saved_analysis_versions WHERE analytics_saved_analysis_versions.rowid=OLD.rowid AND (analytics_saved_analysis_versions.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND NEW.saved_analysis_id IS OLD.saved_analysis_id AND NEW.line_account_id IS OLD.line_account_id AND NEW.version_number IS OLD.version_number AND (NEW.definition_json IS OLD.definition_json OR NEW.definition_json IS '{}') AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at),0)
BEGIN SELECT RAISE(ABORT, 'analytics_saved_version_immutable'); END;

DROP TRIGGER IF EXISTS trg_auto_reply_versions_immutable_update;

CREATE TRIGGER trg_auto_reply_versions_immutable_update
BEFORE UPDATE OF auto_reply_id, version_number, line_account_id, definition_snapshot
ON auto_reply_versions
WHEN (OLD.status IN ('published', 'retired')) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='auto_reply_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM auto_reply_versions WHERE auto_reply_versions.rowid=OLD.rowid AND (auto_reply_versions.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND (NEW.auto_reply_id IS OLD.auto_reply_id OR (NEW.auto_reply_id GLOB 'purged:*' AND length(NEW.auto_reply_id)=39 AND substr(NEW.auto_reply_id,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.version_number IS OLD.version_number AND NEW.line_account_id IS OLD.line_account_id AND (NEW.definition_snapshot IS OLD.definition_snapshot OR NEW.definition_snapshot IS '') AND NEW.status IS OLD.status AND NEW.published_at IS OLD.published_at AND (NEW.published_by_staff_id IS OLD.published_by_staff_id OR NEW.published_by_staff_id IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.last_test_status IS OLD.last_test_status AND NEW.last_tested_at IS OLD.last_tested_at AND (NEW.last_tested_by_staff_id IS OLD.last_tested_by_staff_id OR NEW.last_tested_by_staff_id IS NULL) AND (NEW.publish_idempotency_key IS OLD.publish_idempotency_key OR NEW.publish_idempotency_key IS NULL) AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT, 'published auto reply versions are immutable'); END;

DROP TRIGGER IF EXISTS trg_auto_reply_versions_status_transition;

CREATE TRIGGER trg_auto_reply_versions_status_transition
BEFORE UPDATE OF status ON auto_reply_versions
WHEN (OLD.status IN ('published', 'retired')
 AND NEW.status <> OLD.status
 AND NOT (OLD.status = 'published' AND NEW.status = 'retired')) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='auto_reply_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM auto_reply_versions WHERE auto_reply_versions.rowid=OLD.rowid AND (auto_reply_versions.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND (NEW.auto_reply_id IS OLD.auto_reply_id OR (NEW.auto_reply_id GLOB 'purged:*' AND length(NEW.auto_reply_id)=39 AND substr(NEW.auto_reply_id,8) NOT GLOB '*[^0-9a-f]*')) AND NEW.version_number IS OLD.version_number AND NEW.line_account_id IS OLD.line_account_id AND (NEW.definition_snapshot IS OLD.definition_snapshot OR NEW.definition_snapshot IS '') AND NEW.status IS OLD.status AND NEW.published_at IS OLD.published_at AND (NEW.published_by_staff_id IS OLD.published_by_staff_id OR NEW.published_by_staff_id IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.last_test_status IS OLD.last_test_status AND NEW.last_tested_at IS OLD.last_tested_at AND (NEW.last_tested_by_staff_id IS OLD.last_tested_by_staff_id OR NEW.last_tested_by_staff_id IS NULL) AND (NEW.publish_idempotency_key IS OLD.publish_idempotency_key OR NEW.publish_idempotency_key IS NULL) AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT, 'published auto reply version status cannot move backwards'); END;

DROP TRIGGER IF EXISTS trg_automation_published_version_immutable;

CREATE TRIGGER trg_automation_published_version_immutable
BEFORE UPDATE ON automation_versions
WHEN (OLD.status = 'published') AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='automation_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM automation_versions WHERE automation_versions.rowid=OLD.rowid AND (automation_versions.automation_id IN (SELECT automation_definitions.id FROM automation_definitions WHERE automation_definitions.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.automation_id IS OLD.automation_id AND NEW.version_number IS OLD.version_number AND NEW.status IS OLD.status AND (NEW.trigger_type IS OLD.trigger_type OR NEW.trigger_type IS '') AND (NEW.trigger_config IS OLD.trigger_config OR NEW.trigger_config IS '') AND (NEW.condition_config IS OLD.condition_config OR NEW.condition_config IS '') AND (NEW.action_config IS OLD.action_config OR NEW.action_config IS '') AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.published_at IS OLD.published_at),0)
BEGIN SELECT RAISE(ABORT, 'published automation version is immutable'); END;

DROP TRIGGER IF EXISTS trg_common_action_published_version_immutable;

CREATE TRIGGER trg_common_action_published_version_immutable
BEFORE UPDATE ON common_action_versions
WHEN (OLD.status = 'published') AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='common_action_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM common_action_versions WHERE common_action_versions.rowid=OLD.rowid AND (common_action_versions.common_action_id IN (SELECT common_actions.id FROM common_actions WHERE common_actions.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.common_action_id IS OLD.common_action_id AND NEW.version_number IS OLD.version_number AND NEW.status IS OLD.status AND (NEW.action_config IS OLD.action_config OR NEW.action_config IS '') AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.published_at IS OLD.published_at AND NEW.draft_revision IS OLD.draft_revision),0)
BEGIN SELECT RAISE(ABORT, 'published common action version is immutable'); END;

DROP TRIGGER IF EXISTS trg_form_versions_immutable;

CREATE TRIGGER trg_form_versions_immutable
BEFORE UPDATE ON form_versions
WHEN (1) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='form_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM form_versions WHERE form_versions.rowid=OLD.rowid AND (form_versions.form_id IN (SELECT forms.id FROM forms WHERE forms.id IN (
    WITH purge_mine_forms(r) AS (SELECT form_accounts.rowid FROM form_accounts WHERE form_accounts.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))
    SELECT form_accounts.form_id FROM form_accounts WHERE form_accounts.rowid IN (SELECT r FROM purge_mine_forms)
      AND NOT EXISTS (SELECT 1 FROM form_accounts purge_share
        WHERE purge_share.form_id = form_accounts.form_id
          AND purge_share.rowid NOT IN (SELECT r FROM purge_mine_forms))))))) AND NEW.id IS OLD.id AND NEW.form_id IS OLD.form_id AND NEW.version_number IS OLD.version_number AND NEW.source_content_revision IS OLD.source_content_revision AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND (NEW.fields IS OLD.fields OR NEW.fields IS '') AND (NEW.layout IS OLD.layout OR NEW.layout IS NULL) AND (NEW.on_submit_tag_id IS OLD.on_submit_tag_id OR NEW.on_submit_tag_id IS NULL) AND (NEW.on_submit_scenario_id IS OLD.on_submit_scenario_id OR NEW.on_submit_scenario_id IS NULL) AND NEW.on_submit_message_type IS OLD.on_submit_message_type AND (NEW.on_submit_message_content IS OLD.on_submit_message_content OR NEW.on_submit_message_content IS NULL) AND (NEW.on_submit_webhook_url IS OLD.on_submit_webhook_url OR NEW.on_submit_webhook_url IS NULL) AND (NEW.on_submit_webhook_headers IS OLD.on_submit_webhook_headers OR NEW.on_submit_webhook_headers IS NULL) AND (NEW.on_submit_webhook_fail_message IS OLD.on_submit_webhook_fail_message OR NEW.on_submit_webhook_fail_message IS NULL) AND NEW.save_to_metadata IS OLD.save_to_metadata AND (NEW.og_title IS OLD.og_title OR NEW.og_title IS NULL) AND (NEW.og_description IS OLD.og_description OR NEW.og_description IS NULL) AND (NEW.og_image_url IS OLD.og_image_url OR NEW.og_image_url IS NULL) AND NEW.status IS OLD.status AND NEW.published_at IS OLD.published_at AND NEW.created_at IS OLD.created_at),0)
BEGIN SELECT RAISE(ABORT, 'published form versions are immutable'); END;

DROP TRIGGER IF EXISTS trg_forms_activation_requires_published_version;

CREATE TRIGGER trg_forms_activation_requires_published_version
BEFORE UPDATE OF is_active ON forms
WHEN (NEW.is_active = 1 AND NEW.current_published_version_id IS NULL) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='forms' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM forms WHERE forms.rowid=OLD.rowid AND (forms.id IN (
    WITH purge_mine_forms(r) AS (SELECT form_accounts.rowid FROM form_accounts WHERE form_accounts.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))
    SELECT form_accounts.form_id FROM form_accounts WHERE form_accounts.rowid IN (SELECT r FROM purge_mine_forms)
      AND NOT EXISTS (SELECT 1 FROM form_accounts purge_share
        WHERE purge_share.form_id = form_accounts.form_id
          AND purge_share.rowid NOT IN (SELECT r FROM purge_mine_forms)))))) AND NEW.id IS OLD.id AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND (NEW.fields IS OLD.fields OR NEW.fields IS '') AND NEW.on_submit_tag_id IS OLD.on_submit_tag_id AND NEW.on_submit_scenario_id IS OLD.on_submit_scenario_id AND NEW.save_to_metadata IS OLD.save_to_metadata AND NEW.is_active IS OLD.is_active AND NEW.submit_count IS OLD.submit_count AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.on_submit_message_type IS OLD.on_submit_message_type AND (NEW.on_submit_message_content IS OLD.on_submit_message_content OR NEW.on_submit_message_content IS NULL) AND (NEW.on_submit_webhook_url IS OLD.on_submit_webhook_url OR NEW.on_submit_webhook_url IS NULL) AND (NEW.on_submit_webhook_headers IS OLD.on_submit_webhook_headers OR NEW.on_submit_webhook_headers IS NULL) AND (NEW.on_submit_webhook_fail_message IS OLD.on_submit_webhook_fail_message OR NEW.on_submit_webhook_fail_message IS NULL) AND (NEW.og_title IS OLD.og_title OR NEW.og_title IS NULL) AND (NEW.og_description IS OLD.og_description OR NEW.og_description IS NULL) AND (NEW.og_image_url IS OLD.og_image_url OR NEW.og_image_url IS NULL) AND (NEW.layout IS OLD.layout OR NEW.layout IS NULL) AND NEW.status IS OLD.status AND NEW.archived_at IS OLD.archived_at AND NEW.revision IS OLD.revision AND NEW.content_revision IS OLD.content_revision AND NEW.current_published_version_id IS OLD.current_published_version_id AND NEW.folder_id IS OLD.folder_id),0)
BEGIN SELECT RAISE(ABORT, 'form publish is required before activation'); END;

DROP TRIGGER IF EXISTS trg_forms_published_version_ownership_update;

CREATE TRIGGER trg_forms_published_version_ownership_update
BEFORE UPDATE OF current_published_version_id ON forms
WHEN (NEW.current_published_version_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM form_versions
   WHERE id = NEW.current_published_version_id AND form_id = NEW.id
 )) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='forms' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM forms WHERE forms.rowid=OLD.rowid AND (forms.id IN (
    WITH purge_mine_forms(r) AS (SELECT form_accounts.rowid FROM form_accounts WHERE form_accounts.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))
    SELECT form_accounts.form_id FROM form_accounts WHERE form_accounts.rowid IN (SELECT r FROM purge_mine_forms)
      AND NOT EXISTS (SELECT 1 FROM form_accounts purge_share
        WHERE purge_share.form_id = form_accounts.form_id
          AND purge_share.rowid NOT IN (SELECT r FROM purge_mine_forms)))))) AND NEW.id IS OLD.id AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND (NEW.fields IS OLD.fields OR NEW.fields IS '') AND NEW.on_submit_tag_id IS OLD.on_submit_tag_id AND NEW.on_submit_scenario_id IS OLD.on_submit_scenario_id AND NEW.save_to_metadata IS OLD.save_to_metadata AND NEW.is_active IS OLD.is_active AND NEW.submit_count IS OLD.submit_count AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.on_submit_message_type IS OLD.on_submit_message_type AND (NEW.on_submit_message_content IS OLD.on_submit_message_content OR NEW.on_submit_message_content IS NULL) AND (NEW.on_submit_webhook_url IS OLD.on_submit_webhook_url OR NEW.on_submit_webhook_url IS NULL) AND (NEW.on_submit_webhook_headers IS OLD.on_submit_webhook_headers OR NEW.on_submit_webhook_headers IS NULL) AND (NEW.on_submit_webhook_fail_message IS OLD.on_submit_webhook_fail_message OR NEW.on_submit_webhook_fail_message IS NULL) AND (NEW.og_title IS OLD.og_title OR NEW.og_title IS NULL) AND (NEW.og_description IS OLD.og_description OR NEW.og_description IS NULL) AND (NEW.og_image_url IS OLD.og_image_url OR NEW.og_image_url IS NULL) AND (NEW.layout IS OLD.layout OR NEW.layout IS NULL) AND NEW.status IS OLD.status AND NEW.archived_at IS OLD.archived_at AND NEW.revision IS OLD.revision AND NEW.content_revision IS OLD.content_revision AND NEW.current_published_version_id IS OLD.current_published_version_id AND NEW.folder_id IS OLD.folder_id),0)
BEGIN SELECT RAISE(ABORT, 'published version belongs to another form'); END;

DROP TRIGGER IF EXISTS trg_mileage_reward_published_version_immutable;

CREATE TRIGGER trg_mileage_reward_published_version_immutable
BEFORE UPDATE ON mileage_reward_versions
WHEN (OLD.status = 'published') AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='mileage_reward_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM mileage_reward_versions WHERE mileage_reward_versions.rowid=OLD.rowid AND (mileage_reward_versions.reward_id IN (SELECT mileage_rewards.id FROM mileage_rewards WHERE mileage_rewards.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.reward_id IS OLD.reward_id AND NEW.version_number IS OLD.version_number AND NEW.status IS OLD.status AND NEW.required_miles IS OLD.required_miles AND NEW.stock_limit IS OLD.stock_limit AND NEW.per_friend_limit IS OLD.per_friend_limit AND NEW.starts_at IS OLD.starts_at AND NEW.ends_at IS OLD.ends_at AND NEW.benefit_expires_days IS OLD.benefit_expires_days AND NEW.common_action_version_id IS OLD.common_action_version_id AND NEW.failure_policy IS OLD.failure_policy AND (NEW.customer_message IS OLD.customer_message OR NEW.customer_message IS '') AND (NEW.created_by IS OLD.created_by OR NEW.created_by IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.published_at IS OLD.published_at AND (NEW.target_conditions IS OLD.target_conditions OR NEW.target_conditions IS NULL) AND NEW.revision IS OLD.revision),0)
BEGIN SELECT RAISE(ABORT, 'published mileage reward version is immutable'); END;

DROP TRIGGER IF EXISTS trg_reminder_versions_immutable_update;

CREATE TRIGGER trg_reminder_versions_immutable_update
BEFORE UPDATE OF reminder_id, version_number, settings_snapshot ON reminder_versions
WHEN (OLD.status IN ('published', 'superseded')) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='reminder_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM reminder_versions WHERE reminder_versions.rowid=OLD.rowid AND (reminder_versions.reminder_id IN (SELECT reminders.id FROM reminders WHERE reminders.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.reminder_id IS OLD.reminder_id AND NEW.version_number IS OLD.version_number AND NEW.status IS OLD.status AND (NEW.settings_snapshot IS OLD.settings_snapshot OR NEW.settings_snapshot IS '') AND NEW.last_test_status IS OLD.last_test_status AND NEW.last_tested_at IS OLD.last_tested_at AND (NEW.last_tested_by_staff_id IS OLD.last_tested_by_staff_id OR NEW.last_tested_by_staff_id IS NULL) AND NEW.published_at IS OLD.published_at AND (NEW.published_by_staff_id IS OLD.published_by_staff_id OR NEW.published_by_staff_id IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT, 'published reminder versions are immutable'); END;

DROP TRIGGER IF EXISTS trg_reminder_versions_status_transition;

CREATE TRIGGER trg_reminder_versions_status_transition
BEFORE UPDATE OF status ON reminder_versions
WHEN (OLD.status IN ('published', 'superseded')
 AND NEW.status <> OLD.status
 AND NOT (OLD.status = 'published' AND NEW.status = 'superseded')) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='reminder_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM reminder_versions WHERE reminder_versions.rowid=OLD.rowid AND (reminder_versions.reminder_id IN (SELECT reminders.id FROM reminders WHERE reminders.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.reminder_id IS OLD.reminder_id AND NEW.version_number IS OLD.version_number AND NEW.status IS OLD.status AND (NEW.settings_snapshot IS OLD.settings_snapshot OR NEW.settings_snapshot IS '') AND NEW.last_test_status IS OLD.last_test_status AND NEW.last_tested_at IS OLD.last_tested_at AND (NEW.last_tested_by_staff_id IS OLD.last_tested_by_staff_id OR NEW.last_tested_by_staff_id IS NULL) AND NEW.published_at IS OLD.published_at AND (NEW.published_by_staff_id IS OLD.published_by_staff_id OR NEW.published_by_staff_id IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT, 'published reminder version status cannot move backwards'); END;

DROP TRIGGER IF EXISTS trg_scenario_versions_immutable_update;

CREATE TRIGGER trg_scenario_versions_immutable_update
BEFORE UPDATE OF scenario_id, version_number, delivery_mode, audience_condition_json,
  on_complete_mode, on_complete_scenario_id, steps_snapshot, actions_snapshot
ON scenario_versions
WHEN (OLD.status IN ('published', 'retired')) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='scenario_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM scenario_versions WHERE scenario_versions.rowid=OLD.rowid AND (scenario_versions.scenario_id IN (SELECT scenarios.id FROM scenarios WHERE scenarios.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.scenario_id IS OLD.scenario_id AND NEW.version_number IS OLD.version_number AND (NEW.delivery_mode IS OLD.delivery_mode OR NEW.delivery_mode IS '') AND (NEW.audience_condition_json IS OLD.audience_condition_json OR NEW.audience_condition_json IS NULL) AND (NEW.on_complete_mode IS OLD.on_complete_mode OR NEW.on_complete_mode IS '') AND (NEW.on_complete_scenario_id IS OLD.on_complete_scenario_id OR NEW.on_complete_scenario_id IS NULL) AND (NEW.steps_snapshot IS OLD.steps_snapshot OR NEW.steps_snapshot IS '') AND (NEW.actions_snapshot IS OLD.actions_snapshot OR NEW.actions_snapshot IS '') AND NEW.status IS OLD.status AND NEW.published_at IS OLD.published_at AND (NEW.published_by_staff_id IS OLD.published_by_staff_id OR NEW.published_by_staff_id IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT, 'published scenario versions are immutable'); END;

DROP TRIGGER IF EXISTS trg_scenario_versions_status_transition;

CREATE TRIGGER trg_scenario_versions_status_transition
BEFORE UPDATE OF status ON scenario_versions
WHEN (OLD.status IN ('published', 'retired')
 AND NEW.status <> OLD.status
 AND NOT (OLD.status = 'published' AND NEW.status = 'retired')) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='scenario_versions' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM scenario_versions WHERE scenario_versions.rowid=OLD.rowid AND (scenario_versions.scenario_id IN (SELECT scenarios.id FROM scenarios WHERE scenarios.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.scenario_id IS OLD.scenario_id AND NEW.version_number IS OLD.version_number AND (NEW.delivery_mode IS OLD.delivery_mode OR NEW.delivery_mode IS '') AND (NEW.audience_condition_json IS OLD.audience_condition_json OR NEW.audience_condition_json IS NULL) AND (NEW.on_complete_mode IS OLD.on_complete_mode OR NEW.on_complete_mode IS '') AND (NEW.on_complete_scenario_id IS OLD.on_complete_scenario_id OR NEW.on_complete_scenario_id IS NULL) AND (NEW.steps_snapshot IS OLD.steps_snapshot OR NEW.steps_snapshot IS '') AND (NEW.actions_snapshot IS OLD.actions_snapshot OR NEW.actions_snapshot IS '') AND NEW.status IS OLD.status AND NEW.published_at IS OLD.published_at AND (NEW.published_by_staff_id IS OLD.published_by_staff_id OR NEW.published_by_staff_id IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN SELECT RAISE(ABORT, 'published scenario version status cannot move backwards'); END;

DROP TRIGGER IF EXISTS trg_scenarios_pointer_ownership;

CREATE TRIGGER trg_scenarios_pointer_ownership
BEFORE UPDATE OF current_published_version_id ON scenarios
WHEN (NEW.current_published_version_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM scenario_versions
   WHERE id = NEW.current_published_version_id AND scenario_id = NEW.id
 )) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='scenarios' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM scenarios WHERE scenarios.rowid=OLD.rowid AND (scenarios.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id)))) AND NEW.id IS OLD.id AND (NEW.name IS OLD.name OR NEW.name IS '') AND (NEW.description IS OLD.description OR NEW.description IS NULL) AND NEW.trigger_type IS OLD.trigger_type AND NEW.trigger_tag_id IS OLD.trigger_tag_id AND NEW.is_active IS OLD.is_active AND NEW.delivery_mode IS OLD.delivery_mode AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at AND NEW.line_account_id IS OLD.line_account_id AND NEW.folder_id IS OLD.folder_id AND NEW.display_order IS OLD.display_order AND NEW.allow_concurrent IS OLD.allow_concurrent AND (NEW.audience_condition_json IS OLD.audience_condition_json OR NEW.audience_condition_json IS NULL) AND (NEW.on_complete_mode IS OLD.on_complete_mode OR NEW.on_complete_mode IS '') AND NEW.on_complete_scenario_id IS OLD.on_complete_scenario_id AND NEW.created_from_recipe_id IS OLD.created_from_recipe_id AND NEW.recipe_clone_run_id IS OLD.recipe_clone_run_id AND NEW.current_published_version_id IS OLD.current_published_version_id AND (NEW.stopped_reason IS OLD.stopped_reason OR NEW.stopped_reason IS NULL) AND (NEW.stopped_by IS OLD.stopped_by OR NEW.stopped_by IS NULL) AND NEW.stopped_at IS OLD.stopped_at AND NEW.content_revision IS OLD.content_revision),0)
BEGIN SELECT RAISE(ABORT, 'published version belongs to another scenario'); END;

DROP TRIGGER IF EXISTS uid_migration_delivery_consents_restore;

CREATE TRIGGER uid_migration_delivery_consents_restore BEFORE UPDATE OF result ON uid_migration_items
WHEN (NEW.result='rolled_back' AND OLD.result='applied' AND json_extract(OLD.after_json,'$.deliveryConsentsRecorded')=1) AND NOT COALESCE((EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id=g.tenant_id WHERE g.table_name='uid_migration_items' AND t.data_purged_at IS NULL
          AND (t.plan_status = 'canceled'
      OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
    AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing t_contract
      WHERE t_contract.tenant_id = t.id AND t_contract.status IS NOT 'ended')
          AND (julianday(t.purge_requested_at) <= julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               OR julianday(t.retention_anchor_at) < julianday(strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'))) AND EXISTS (SELECT 1 FROM uid_migration_items WHERE uid_migration_items.rowid=OLD.rowid AND (uid_migration_items.old_friend_id IN (SELECT friends.id FROM friends WHERE friends.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id = g.tenant_id))))) AND NEW.id IS OLD.id AND NEW.run_id IS OLD.run_id AND (NEW.old_uid IS OLD.old_uid OR NEW.old_uid IS '') AND (NEW.new_uid IS OLD.new_uid OR NEW.new_uid IS NULL) AND NEW.old_friend_id IS OLD.old_friend_id AND NEW.new_friend_id IS OLD.new_friend_id AND (NEW.candidate_name IS OLD.candidate_name OR NEW.candidate_name IS NULL) AND NEW.evidence_type IS OLD.evidence_type AND (NEW.evidence_json IS OLD.evidence_json OR NEW.evidence_json IS '{}') AND NEW.classification IS OLD.classification AND (NEW.conflict_reason IS OLD.conflict_reason OR NEW.conflict_reason IS NULL) AND NEW.decision IS OLD.decision AND (NEW.decided_by IS OLD.decided_by OR NEW.decided_by IS NULL) AND NEW.decided_at IS OLD.decided_at AND NEW.result IS OLD.result AND (NEW.before_json IS OLD.before_json OR NEW.before_json IS NULL) AND (NEW.after_json IS OLD.after_json OR NEW.after_json IS NULL) AND (NEW.error_message IS OLD.error_message OR NEW.error_message IS NULL) AND NEW.created_at IS OLD.created_at AND NEW.updated_at IS OLD.updated_at),0)
BEGIN  SELECT CASE WHEN EXISTS(SELECT 1 FROM uid_migration_delivery_consents s LEFT JOIN friend_delivery_consents c ON c.friend_id=OLD.new_friend_id AND c.purpose=s.purpose WHERE s.item_id=OLD.id AND (c.friend_id IS NULL OR c.version<>json_extract(s.after_json,'$.version') OR c.state<>json_extract(s.after_json,'$.state') OR c.reason<>json_extract(s.after_json,'$.reason') OR c.source<>json_extract(s.after_json,'$.source') OR c.updated_by IS NOT json_extract(s.after_json,'$.updatedBy') OR c.updated_at<>json_extract(s.after_json,'$.updatedAt')))  OR EXISTS(SELECT 1 FROM friend_delivery_consents c WHERE c.friend_id=OLD.new_friend_id AND NOT EXISTS(SELECT 1 FROM uid_migration_delivery_consents s WHERE s.item_id=OLD.id AND s.purpose=c.purpose))  THEN RAISE(ABORT,'delivery_consent_conflict') END;  DELETE FROM friend_delivery_consents WHERE friend_id=OLD.new_friend_id AND purpose IN (SELECT purpose FROM uid_migration_delivery_consents WHERE item_id=OLD.id AND before_json IS NULL);  UPDATE friend_delivery_consents SET  state=json_extract(s.before_json,'$.state'),reason=json_extract(s.before_json,'$.reason'),source=json_extract(s.before_json,'$.source'),updated_by=json_extract(s.before_json,'$.updatedBy'),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),version=version+1  FROM uid_migration_delivery_consents s WHERE s.item_id=OLD.id AND s.purpose=friend_delivery_consents.purpose AND friend_id=OLD.new_friend_id AND s.before_json IS NOT NULL; END;
