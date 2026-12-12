-- migration-policy: table-rebuild

-- 共通の分類を予約メニューへ追加する。DB適用には別途承認が必要。

-- 外部キーを有効のまま再建する。退避表は確認・復元用に残す（617と同じ方針）。

-- 既存の所属・親子関係・色・revision・子の版番号や更新日時は変更しない。

PRAGMA defer_foreign_keys = ON;

SELECT json(CASE WHEN (SELECT COALESCE(SUM((length(lower(sql))-length(replace(lower(sql),'references folders','')))/18 + (length(lower(sql))-length(replace(lower(sql),'references "folders"','')))/20 + (length(lower(sql))-length(replace(lower(sql),'references [folders]','')))/20 + (length(lower(sql))-length(replace(lower(sql),'references `folders`','')))/20),0) FROM sqlite_schema WHERE type='table' AND name<>'_cf_METADATA')=23 THEN '{}' ELSE 'unexpected folders references: stop migration 807' END);

SELECT json(CASE WHEN (SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND (tbl_name IN ('affiliate_offers','affiliates','auto_replies','automation_definitions','broadcasts','common_actions','common_vars','conversion_points','folders','forms','friend_add_rules','friend_fields','incoming_webhooks','media','media_upload_sessions','mileage_rewards','outgoing_webhooks','reminders','rich_menu_groups','scenarios','tags','templates','webinars') OR lower(sql) LIKE '%folders%'))=130 AND (SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND (tbl_name IN ('affiliate_offers','affiliates','auto_replies','automation_definitions','broadcasts','common_actions','common_vars','conversion_points','folders','forms','friend_add_rules','friend_fields','incoming_webhooks','media','media_upload_sessions','mileage_rewards','outgoing_webhooks','reminders','rich_menu_groups','scenarios','tags','templates','webinars') OR lower(sql) LIKE '%folders%') AND name IN ('ab_block_active_edit','ab_block_standard_send','ab_stop_broadcast','affiliate_offers_folder_insert','affiliate_offers_folder_update','affiliates_folder_insert','affiliates_folder_update','automation_definitions_folder_delete','automation_definitions_folder_insert','automation_definitions_folder_update','banner_images_folder_insert','banner_images_folder_update','banner_projects_folder_insert','banner_projects_folder_update','common_actions_folder_delete','common_actions_folder_insert','common_actions_folder_update','conversion_points_folder_delete','conversion_points_folder_insert','conversion_points_folder_update','conversion_points_prevent_delete','fixed_friend_field_definition_guard','folder_child_delete','folder_child_insert','folder_child_update','folder_membership_affiliate_offers_delete','folder_membership_affiliate_offers_insert','folder_membership_affiliate_offers_update','folder_membership_affiliates_delete','folder_membership_affiliates_insert','folder_membership_affiliates_update','folder_membership_auto_replies_delete','folder_membership_auto_replies_insert','folder_membership_auto_replies_update','folder_membership_automation_definitions_delete','folder_membership_automation_definitions_insert','folder_membership_automation_definitions_update','folder_membership_broadcasts_delete','folder_membership_broadcasts_insert','folder_membership_broadcasts_update','folder_membership_common_actions_delete','folder_membership_common_actions_insert','folder_membership_common_actions_update','folder_membership_common_vars_delete','folder_membership_common_vars_insert','folder_membership_common_vars_update','folder_membership_conversion_points_delete','folder_membership_conversion_points_insert','folder_membership_conversion_points_update','folder_membership_forms_delete','folder_membership_forms_insert','folder_membership_forms_update','folder_membership_friend_add_rules_delete','folder_membership_friend_add_rules_insert','folder_membership_friend_add_rules_update','folder_membership_friend_fields_delete','folder_membership_friend_fields_insert','folder_membership_friend_fields_update','folder_membership_incoming_webhooks_delete','folder_membership_incoming_webhooks_insert','folder_membership_incoming_webhooks_update','folder_membership_media_delete','folder_membership_media_insert','folder_membership_media_update','folder_membership_mileage_rewards_delete','folder_membership_mileage_rewards_insert','folder_membership_mileage_rewards_update','folder_membership_outgoing_webhooks_delete','folder_membership_outgoing_webhooks_insert','folder_membership_outgoing_webhooks_update','folder_membership_reminders_delete','folder_membership_reminders_insert','folder_membership_reminders_update','folder_membership_rich_menu_groups_delete','folder_membership_rich_menu_groups_insert','folder_membership_rich_menu_groups_update','folder_membership_scenarios_delete','folder_membership_scenarios_insert','folder_membership_scenarios_update','folder_membership_tags_delete','folder_membership_tags_insert','folder_membership_tags_update','folder_membership_templates_delete','folder_membership_templates_insert','folder_membership_templates_update','folder_membership_webinars_delete','folder_membership_webinars_insert','folder_membership_webinars_update','folder_scope_field_delete','folder_scope_field_insert','folder_scope_field_update','folder_scope_form_delete','folder_scope_form_insert','folder_scope_form_update','folders_friend_add_rename','folders_friend_add_rule_legacy_delete','folders_friend_add_rule_legacy_insert','folders_friend_add_rule_legacy_update','folders_mileage_reward_legacy_delete','folders_mileage_reward_legacy_insert','folders_mileage_reward_legacy_update','friend_add_rule_folders_common_delete','friend_add_rule_folders_common_insert','friend_add_rule_folders_common_update','friend_add_rules_folder_id_insert','friend_add_rules_folder_id_update','friend_add_rules_folder_insert','friend_add_rules_folder_name_insert','friend_add_rules_folder_name_update','friend_add_rules_folder_update','hq_template_folder_insert','hq_template_folder_update','incoming_webhooks_folder_delete','incoming_webhooks_folder_insert','incoming_webhooks_folder_update','mileage_reward_folders_common_delete','mileage_reward_folders_common_insert','mileage_reward_folders_common_update','mileage_rewards_folder_insert','mileage_rewards_folder_update','outgoing_webhook_config_version','outgoing_webhooks_folder_delete','outgoing_webhooks_folder_insert','outgoing_webhooks_folder_update','rt_followup_published','trg_forms_activation_requires_published_version','trg_forms_initial_published_version','trg_forms_published_version_ownership_insert','trg_forms_published_version_ownership_update','trg_scenarios_pointer_ownership'))=130 THEN '{}' ELSE 'unexpected folder triggers: stop migration 807' END);

DROP TRIGGER "ab_block_active_edit";

DROP TRIGGER "ab_block_standard_send";

DROP TRIGGER "ab_stop_broadcast";

DROP TRIGGER "affiliate_offers_folder_insert";

DROP TRIGGER "affiliate_offers_folder_update";

DROP TRIGGER "affiliates_folder_insert";

DROP TRIGGER "affiliates_folder_update";

DROP TRIGGER "automation_definitions_folder_delete";

DROP TRIGGER "automation_definitions_folder_insert";

DROP TRIGGER "automation_definitions_folder_update";

DROP TRIGGER "banner_images_folder_insert";

DROP TRIGGER "banner_images_folder_update";

DROP TRIGGER "banner_projects_folder_insert";

DROP TRIGGER "banner_projects_folder_update";

DROP TRIGGER "common_actions_folder_delete";

DROP TRIGGER "common_actions_folder_insert";

DROP TRIGGER "common_actions_folder_update";

DROP TRIGGER "conversion_points_folder_delete";

DROP TRIGGER "conversion_points_folder_insert";

DROP TRIGGER "conversion_points_folder_update";

DROP TRIGGER "conversion_points_prevent_delete";

DROP TRIGGER "fixed_friend_field_definition_guard";

DROP TRIGGER "folder_child_delete";

DROP TRIGGER "folder_child_insert";

DROP TRIGGER "folder_child_update";

DROP TRIGGER "folder_membership_affiliate_offers_delete";

DROP TRIGGER "folder_membership_affiliate_offers_insert";

DROP TRIGGER "folder_membership_affiliate_offers_update";

DROP TRIGGER "folder_membership_affiliates_delete";

DROP TRIGGER "folder_membership_affiliates_insert";

DROP TRIGGER "folder_membership_affiliates_update";

DROP TRIGGER "folder_membership_auto_replies_delete";

DROP TRIGGER "folder_membership_auto_replies_insert";

DROP TRIGGER "folder_membership_auto_replies_update";

DROP TRIGGER "folder_membership_automation_definitions_delete";

DROP TRIGGER "folder_membership_automation_definitions_insert";

DROP TRIGGER "folder_membership_automation_definitions_update";

DROP TRIGGER "folder_membership_broadcasts_delete";

DROP TRIGGER "folder_membership_broadcasts_insert";

DROP TRIGGER "folder_membership_broadcasts_update";

DROP TRIGGER "folder_membership_common_actions_delete";

DROP TRIGGER "folder_membership_common_actions_insert";

DROP TRIGGER "folder_membership_common_actions_update";

DROP TRIGGER "folder_membership_common_vars_delete";

DROP TRIGGER "folder_membership_common_vars_insert";

DROP TRIGGER "folder_membership_common_vars_update";

DROP TRIGGER "folder_membership_conversion_points_delete";

DROP TRIGGER "folder_membership_conversion_points_insert";

DROP TRIGGER "folder_membership_conversion_points_update";

DROP TRIGGER "folder_membership_forms_delete";

DROP TRIGGER "folder_membership_forms_insert";

DROP TRIGGER "folder_membership_forms_update";

DROP TRIGGER "folder_membership_friend_add_rules_delete";

DROP TRIGGER "folder_membership_friend_add_rules_insert";

DROP TRIGGER "folder_membership_friend_add_rules_update";

DROP TRIGGER "folder_membership_friend_fields_delete";

DROP TRIGGER "folder_membership_friend_fields_insert";

DROP TRIGGER "folder_membership_friend_fields_update";

DROP TRIGGER "folder_membership_incoming_webhooks_delete";

DROP TRIGGER "folder_membership_incoming_webhooks_insert";

DROP TRIGGER "folder_membership_incoming_webhooks_update";

DROP TRIGGER "folder_membership_media_delete";

DROP TRIGGER "folder_membership_media_insert";

DROP TRIGGER "folder_membership_media_update";

DROP TRIGGER "folder_membership_mileage_rewards_delete";

DROP TRIGGER "folder_membership_mileage_rewards_insert";

DROP TRIGGER "folder_membership_mileage_rewards_update";

DROP TRIGGER "folder_membership_outgoing_webhooks_delete";

DROP TRIGGER "folder_membership_outgoing_webhooks_insert";

DROP TRIGGER "folder_membership_outgoing_webhooks_update";

DROP TRIGGER "folder_membership_reminders_delete";

DROP TRIGGER "folder_membership_reminders_insert";

DROP TRIGGER "folder_membership_reminders_update";

DROP TRIGGER "folder_membership_rich_menu_groups_delete";

DROP TRIGGER "folder_membership_rich_menu_groups_insert";

DROP TRIGGER "folder_membership_rich_menu_groups_update";

DROP TRIGGER "folder_membership_scenarios_delete";

DROP TRIGGER "folder_membership_scenarios_insert";

DROP TRIGGER "folder_membership_scenarios_update";

DROP TRIGGER "folder_membership_tags_delete";

DROP TRIGGER "folder_membership_tags_insert";

DROP TRIGGER "folder_membership_tags_update";

DROP TRIGGER "folder_membership_templates_delete";

DROP TRIGGER "folder_membership_templates_insert";

DROP TRIGGER "folder_membership_templates_update";

DROP TRIGGER "folder_membership_webinars_delete";

DROP TRIGGER "folder_membership_webinars_insert";

DROP TRIGGER "folder_membership_webinars_update";

DROP TRIGGER "folder_scope_field_delete";

DROP TRIGGER "folder_scope_field_insert";

DROP TRIGGER "folder_scope_field_update";

DROP TRIGGER "folder_scope_form_delete";

DROP TRIGGER "folder_scope_form_insert";

DROP TRIGGER "folder_scope_form_update";

DROP TRIGGER "folders_friend_add_rename";

DROP TRIGGER "folders_friend_add_rule_legacy_delete";

DROP TRIGGER "folders_friend_add_rule_legacy_insert";

DROP TRIGGER "folders_friend_add_rule_legacy_update";

DROP TRIGGER "folders_mileage_reward_legacy_delete";

DROP TRIGGER "folders_mileage_reward_legacy_insert";

DROP TRIGGER "folders_mileage_reward_legacy_update";

DROP TRIGGER "friend_add_rule_folders_common_delete";

DROP TRIGGER "friend_add_rule_folders_common_insert";

DROP TRIGGER "friend_add_rule_folders_common_update";

DROP TRIGGER "friend_add_rules_folder_id_insert";

DROP TRIGGER "friend_add_rules_folder_id_update";

DROP TRIGGER "friend_add_rules_folder_insert";

DROP TRIGGER "friend_add_rules_folder_name_insert";

DROP TRIGGER "friend_add_rules_folder_name_update";

DROP TRIGGER "friend_add_rules_folder_update";

DROP TRIGGER "hq_template_folder_insert";

DROP TRIGGER "hq_template_folder_update";

DROP TRIGGER "incoming_webhooks_folder_delete";

DROP TRIGGER "incoming_webhooks_folder_insert";

DROP TRIGGER "incoming_webhooks_folder_update";

DROP TRIGGER "mileage_reward_folders_common_delete";

DROP TRIGGER "mileage_reward_folders_common_insert";

DROP TRIGGER "mileage_reward_folders_common_update";

DROP TRIGGER "mileage_rewards_folder_insert";

DROP TRIGGER "mileage_rewards_folder_update";

DROP TRIGGER "outgoing_webhook_config_version";

DROP TRIGGER "outgoing_webhooks_folder_delete";

DROP TRIGGER "outgoing_webhooks_folder_insert";

DROP TRIGGER "outgoing_webhooks_folder_update";

DROP TRIGGER "rt_followup_published";

DROP TRIGGER "trg_forms_activation_requires_published_version";

DROP TRIGGER "trg_forms_initial_published_version";

DROP TRIGGER "trg_forms_published_version_ownership_insert";

DROP TRIGGER "trg_forms_published_version_ownership_update";

DROP TRIGGER "trg_scenarios_pointer_ownership";

CREATE TABLE _807_backup_folders AS SELECT * FROM folders;

CREATE TABLE _807_backup_folder_memberships (entity_table TEXT NOT NULL, entity_id TEXT NOT NULL, folder_id TEXT NOT NULL, PRIMARY KEY(entity_table,entity_id));

INSERT INTO _807_backup_folder_memberships SELECT 'affiliate_offers',id,"folder_id" FROM "affiliate_offers" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'affiliates',id,"folder_id" FROM "affiliates" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'auto_replies',id,"folder_id" FROM "auto_replies" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'automation_definitions',id,"folder_id" FROM "automation_definitions" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'broadcasts',id,"folder_id" FROM "broadcasts" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'common_actions',id,"folder_id" FROM "common_actions" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'common_vars',id,"folder_id" FROM "common_vars" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'conversion_points',id,"folder_id" FROM "conversion_points" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'forms',id,"folder_id" FROM "forms" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'friend_add_rules',id,"folder_id" FROM "friend_add_rules" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'friend_fields',id,"folder_id" FROM "friend_fields" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'incoming_webhooks',id,"folder_id" FROM "incoming_webhooks" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'media',id,"folder_id" FROM "media" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'media_upload_sessions',id,"folder_id" FROM "media_upload_sessions" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'mileage_rewards',id,"folder_id" FROM "mileage_rewards" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'outgoing_webhooks',id,"folder_id" FROM "outgoing_webhooks" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'reminders',id,"folder_id" FROM "reminders" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'rich_menu_groups',id,"folder_id" FROM "rich_menu_groups" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'scenarios',id,"folder_id" FROM "scenarios" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'tags',id,"folder_id" FROM "tags" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'templates',id,"folder_id" FROM "templates" WHERE "folder_id" IS NOT NULL;

INSERT INTO _807_backup_folder_memberships SELECT 'webinars',id,"folder_id" FROM "webinars" WHERE "folder_id" IS NOT NULL;

CREATE TABLE folders_new (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN (
                  'tag','template','scenario','reminder','auto_reply',
                  'rich_menu','webinar','form','media','common_var',
                  'mileage_rule','automation','event','entry_route','broadcast',
                  'friend_field','common_action','webhook','conversion','affiliate','affiliate_offer','mileage_reward','friend_add_rule','booking_menu')),
  name          TEXT NOT NULL,
  parent_id     TEXT REFERENCES folders(id) ON DELETE CASCADE,
  display_order INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now','+9 hours')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now','+9 hours')),
  color         TEXT,
  account_id    TEXT REFERENCES line_accounts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)
);

DROP TABLE folders;

ALTER TABLE folders_new RENAME TO folders;

INSERT INTO folders (id,kind,name,parent_id,display_order,created_at,updated_at,color,account_id,revision) SELECT id,kind,name,NULL,display_order,created_at,updated_at,color,account_id,revision FROM _807_backup_folders;

UPDATE folders SET parent_id=(SELECT parent_id FROM _807_backup_folders b WHERE b.id=folders.id);

UPDATE "affiliate_offers" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='affiliate_offers' AND b.entity_id="affiliate_offers".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='affiliate_offers' AND b.entity_id="affiliate_offers".id);

UPDATE "affiliates" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='affiliates' AND b.entity_id="affiliates".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='affiliates' AND b.entity_id="affiliates".id);

UPDATE "auto_replies" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='auto_replies' AND b.entity_id="auto_replies".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='auto_replies' AND b.entity_id="auto_replies".id);

UPDATE "automation_definitions" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='automation_definitions' AND b.entity_id="automation_definitions".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='automation_definitions' AND b.entity_id="automation_definitions".id);

UPDATE "broadcasts" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='broadcasts' AND b.entity_id="broadcasts".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='broadcasts' AND b.entity_id="broadcasts".id);

UPDATE "common_actions" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='common_actions' AND b.entity_id="common_actions".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='common_actions' AND b.entity_id="common_actions".id);

UPDATE "common_vars" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='common_vars' AND b.entity_id="common_vars".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='common_vars' AND b.entity_id="common_vars".id);

UPDATE "conversion_points" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='conversion_points' AND b.entity_id="conversion_points".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='conversion_points' AND b.entity_id="conversion_points".id);

UPDATE "forms" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='forms' AND b.entity_id="forms".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='forms' AND b.entity_id="forms".id);

UPDATE "friend_add_rules" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='friend_add_rules' AND b.entity_id="friend_add_rules".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='friend_add_rules' AND b.entity_id="friend_add_rules".id);

UPDATE "friend_fields" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='friend_fields' AND b.entity_id="friend_fields".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='friend_fields' AND b.entity_id="friend_fields".id);

UPDATE "incoming_webhooks" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='incoming_webhooks' AND b.entity_id="incoming_webhooks".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='incoming_webhooks' AND b.entity_id="incoming_webhooks".id);

UPDATE "media" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='media' AND b.entity_id="media".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='media' AND b.entity_id="media".id);

UPDATE "media_upload_sessions" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='media_upload_sessions' AND b.entity_id="media_upload_sessions".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='media_upload_sessions' AND b.entity_id="media_upload_sessions".id);

UPDATE "mileage_rewards" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='mileage_rewards' AND b.entity_id="mileage_rewards".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='mileage_rewards' AND b.entity_id="mileage_rewards".id);

UPDATE "outgoing_webhooks" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='outgoing_webhooks' AND b.entity_id="outgoing_webhooks".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='outgoing_webhooks' AND b.entity_id="outgoing_webhooks".id);

UPDATE "reminders" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='reminders' AND b.entity_id="reminders".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='reminders' AND b.entity_id="reminders".id);

UPDATE "rich_menu_groups" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='rich_menu_groups' AND b.entity_id="rich_menu_groups".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='rich_menu_groups' AND b.entity_id="rich_menu_groups".id);

UPDATE "scenarios" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='scenarios' AND b.entity_id="scenarios".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='scenarios' AND b.entity_id="scenarios".id);

UPDATE "tags" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='tags' AND b.entity_id="tags".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='tags' AND b.entity_id="tags".id);

UPDATE "templates" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='templates' AND b.entity_id="templates".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='templates' AND b.entity_id="templates".id);

UPDATE "webinars" SET "folder_id"=(SELECT b.folder_id FROM _807_backup_folder_memberships b WHERE b.entity_table='webinars' AND b.entity_id="webinars".id) WHERE EXISTS(SELECT 1 FROM _807_backup_folder_memberships b WHERE b.entity_table='webinars' AND b.entity_id="webinars".id);

CREATE UNIQUE INDEX idx_folders_friend_add_name ON folders(account_id,name) WHERE kind='friend_add_rule';

CREATE INDEX idx_folders_kind_order_556 ON folders(kind, display_order);

CREATE INDEX idx_folders_webinar_account_order_556
  ON folders(kind, account_id, display_order, name);

CREATE TRIGGER ab_block_active_edit BEFORE UPDATE OF message_content,message_bubbles_json,message_options_json ON broadcasts WHEN EXISTS(SELECT 1 FROM broadcast_ab_tests WHERE broadcast_id=NEW.id AND status!='draft')
BEGIN SELECT RAISE(ABORT,'ab_test_active'); END;

CREATE TRIGGER ab_block_standard_send BEFORE UPDATE OF status ON broadcasts WHEN NEW.status IN('sending','scheduled') AND EXISTS(SELECT 1 FROM broadcast_ab_tests WHERE broadcast_id=NEW.id)
BEGIN SELECT RAISE(ABORT,'ab_test_requires_test_transport'); END;

CREATE TRIGGER ab_stop_broadcast AFTER UPDATE OF stopped_at ON broadcasts WHEN NEW.stopped_at IS NOT NULL
BEGIN UPDATE broadcast_ab_tests SET status='stopped',version=version+1 WHERE broadcast_id=NEW.id AND status NOT IN('finished','expired','stopped'); END;

CREATE TRIGGER affiliate_offers_folder_insert BEFORE INSERT ON affiliate_offers WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM folders WHERE id=NEW.folder_id AND kind='affiliate_offer' AND account_id=NEW.line_account_id) BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

CREATE TRIGGER affiliate_offers_folder_update BEFORE UPDATE OF folder_id,line_account_id ON affiliate_offers WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM folders WHERE id=NEW.folder_id AND kind='affiliate_offer' AND account_id=NEW.line_account_id) BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

CREATE TRIGGER affiliates_folder_insert BEFORE INSERT ON affiliates WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM folders WHERE id=NEW.folder_id AND kind='affiliate' AND account_id=NEW.line_account_id) BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

CREATE TRIGGER affiliates_folder_update BEFORE UPDATE OF folder_id,line_account_id ON affiliates WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM folders WHERE id=NEW.folder_id AND kind='affiliate' AND account_id=NEW.line_account_id) BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

CREATE TRIGGER automation_definitions_folder_delete AFTER DELETE ON folders
BEGIN UPDATE automation_definitions SET folder_id = NULL WHERE folder_id = OLD.id; END;

CREATE TRIGGER automation_definitions_folder_insert BEFORE INSERT ON automation_definitions
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.folder_id AND kind = 'automation' AND account_id = NEW.line_account_id
) BEGIN SELECT RAISE(ABORT, 'folder_assignment_invalid'); END;

CREATE TRIGGER automation_definitions_folder_update BEFORE UPDATE OF folder_id, line_account_id ON automation_definitions
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.folder_id AND kind = 'automation' AND account_id = NEW.line_account_id
) BEGIN SELECT RAISE(ABORT, 'folder_assignment_invalid'); END;

CREATE TRIGGER banner_images_folder_insert BEFORE INSERT ON banner_images WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hq_banner_folders WHERE id=NEW.folder_id AND tenant_id=NEW.tenant_id AND kind='image' AND archived_at IS NULL) BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

CREATE TRIGGER banner_images_folder_update BEFORE UPDATE OF folder_id,tenant_id ON banner_images WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hq_banner_folders WHERE id=NEW.folder_id AND tenant_id=NEW.tenant_id AND kind='image' AND archived_at IS NULL) BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

CREATE TRIGGER banner_projects_folder_insert BEFORE INSERT ON banner_projects WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hq_banner_folders WHERE id=NEW.folder_id AND tenant_id=NEW.tenant_id AND kind='project' AND archived_at IS NULL) BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

CREATE TRIGGER banner_projects_folder_update BEFORE UPDATE OF folder_id,tenant_id ON banner_projects WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hq_banner_folders WHERE id=NEW.folder_id AND tenant_id=NEW.tenant_id AND kind='project' AND archived_at IS NULL) BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

CREATE TRIGGER common_actions_folder_delete AFTER DELETE ON folders
BEGIN UPDATE common_actions SET folder_id = NULL WHERE folder_id = OLD.id; END;

CREATE TRIGGER common_actions_folder_insert BEFORE INSERT ON common_actions
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.folder_id AND kind = 'common_action' AND account_id = NEW.line_account_id
) BEGIN SELECT RAISE(ABORT, 'folder_assignment_invalid'); END;

CREATE TRIGGER common_actions_folder_update BEFORE UPDATE OF folder_id, line_account_id ON common_actions
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.folder_id AND kind = 'common_action' AND account_id = NEW.line_account_id
) BEGIN SELECT RAISE(ABORT, 'folder_assignment_invalid'); END;

CREATE TRIGGER conversion_points_folder_delete AFTER DELETE ON folders
BEGIN UPDATE conversion_points SET folder_id = NULL WHERE folder_id = OLD.id; END;

CREATE TRIGGER conversion_points_folder_insert BEFORE INSERT ON conversion_points
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.folder_id AND kind = 'conversion' AND account_id = NEW.line_account_id
) BEGIN SELECT RAISE(ABORT, 'folder_assignment_invalid'); END;

CREATE TRIGGER conversion_points_folder_update BEFORE UPDATE OF folder_id, line_account_id ON conversion_points
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.folder_id AND kind = 'conversion' AND account_id = NEW.line_account_id
) BEGIN SELECT RAISE(ABORT, 'folder_assignment_invalid'); END;

CREATE TRIGGER conversion_points_prevent_delete
BEFORE DELETE ON conversion_points
WHEN (EXISTS (
  SELECT 1 FROM conversion_events WHERE conversion_point_id = OLD.id
) OR EXISTS (
  SELECT 1 FROM conversion_definition_usages WHERE conversion_point_id = OLD.id
)) AND NOT EXISTS (SELECT 1 FROM tenant_purge_guard g JOIN tenants t ON t.id = g.tenant_id WHERE g.table_name = 'conversion_points' AND t.data_purged_at IS NULL AND (t.plan_status = 'canceled' OR (t.plan_status = 'trialing' AND t.trial_ends_at IS NOT NULL AND t.retention_anchor_at IS NOT NULL)) AND OLD.tenant_id = g.tenant_id)
BEGIN SELECT RAISE(ABORT, 'conversion point with events or usages cannot be deleted'); END;

CREATE TRIGGER fixed_friend_field_definition_guard BEFORE UPDATE ON friend_fields WHEN EXISTS(SELECT 1 FROM friend_fixed_fields WHERE field_id=OLD.id) AND (NEW.name IS NOT OLD.name OR NEW.field_key IS NOT OLD.field_key OR NEW.type IS NOT OLD.type OR NEW.type_v6 IS NOT OLD.type_v6 OR NEW.type_v8 IS NOT OLD.type_v8 OR NEW.folder_id IS NOT NULL OR NEW.is_personal<>1 OR NEW.ec_is_master<>0 OR NEW.status<>'active') BEGIN SELECT RAISE(ABORT,'FIXED_FRIEND_FIELD_IMMUTABLE'); END;

CREATE TRIGGER folder_child_delete AFTER DELETE ON folders WHEN OLD.parent_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.parent_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_child_insert AFTER INSERT ON folders WHEN NEW.parent_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.parent_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_child_update AFTER UPDATE OF parent_id,account_id,kind ON folders WHEN OLD.parent_id IS NOT NEW.parent_id OR OLD.account_id IS NOT NEW.account_id OR OLD.kind IS NOT NEW.kind BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.parent_id OR id=NEW.parent_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_affiliate_offers_delete AFTER DELETE ON affiliate_offers WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_affiliate_offers_insert AFTER INSERT ON affiliate_offers WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_affiliate_offers_update AFTER UPDATE OF folder_id,line_account_id ON affiliate_offers WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_affiliates_delete AFTER DELETE ON affiliates WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_affiliates_insert AFTER INSERT ON affiliates WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_affiliates_update AFTER UPDATE OF folder_id,line_account_id ON affiliates WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_auto_replies_delete AFTER DELETE ON auto_replies WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_auto_replies_insert AFTER INSERT ON auto_replies WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_auto_replies_update AFTER UPDATE OF folder_id,line_account_id,deleted_at ON auto_replies WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id OR (OLD.deleted_at IS NULL) IS NOT (NEW.deleted_at IS NULL) BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_automation_definitions_delete AFTER DELETE ON automation_definitions WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_automation_definitions_insert AFTER INSERT ON automation_definitions WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_automation_definitions_update AFTER UPDATE OF folder_id,line_account_id,status ON automation_definitions WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id OR (OLD.status <> 'archived') IS NOT (NEW.status <> 'archived') BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_broadcasts_delete AFTER DELETE ON broadcasts WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_broadcasts_insert AFTER INSERT ON broadcasts WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_broadcasts_update AFTER UPDATE OF folder_id,line_account_id ON broadcasts WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_common_actions_delete AFTER DELETE ON common_actions WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_common_actions_insert AFTER INSERT ON common_actions WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_common_actions_update AFTER UPDATE OF folder_id,line_account_id,status ON common_actions WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id OR (OLD.status <> 'archived') IS NOT (NEW.status <> 'archived') BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_common_vars_delete AFTER DELETE ON common_vars WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_common_vars_insert AFTER INSERT ON common_vars WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_common_vars_update AFTER UPDATE OF folder_id,line_account_id,archived_at ON common_vars WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id OR (OLD.archived_at IS NULL) IS NOT (NEW.archived_at IS NULL) BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_conversion_points_delete AFTER DELETE ON conversion_points WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_conversion_points_insert AFTER INSERT ON conversion_points WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_conversion_points_update AFTER UPDATE OF folder_id,line_account_id ON conversion_points WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_forms_delete AFTER DELETE ON forms WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_forms_insert AFTER INSERT ON forms WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_forms_update AFTER UPDATE OF folder_id,archived_at ON forms WHEN OLD.folder_id IS NOT NEW.folder_id OR (OLD.archived_at IS NULL) IS NOT (NEW.archived_at IS NULL) BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_friend_add_rules_delete AFTER DELETE ON friend_add_rules WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_friend_add_rules_insert AFTER INSERT ON friend_add_rules WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_friend_add_rules_update AFTER UPDATE OF folder_id,line_account_id,archived_at ON friend_add_rules WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id OR (OLD.archived_at IS NULL) IS NOT (NEW.archived_at IS NULL) BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_friend_fields_delete AFTER DELETE ON friend_fields WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_friend_fields_insert AFTER INSERT ON friend_fields WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_friend_fields_update AFTER UPDATE OF folder_id ON friend_fields WHEN OLD.folder_id IS NOT NEW.folder_id BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_incoming_webhooks_delete AFTER DELETE ON incoming_webhooks WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_incoming_webhooks_insert AFTER INSERT ON incoming_webhooks WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_incoming_webhooks_update AFTER UPDATE OF folder_id,line_account_id,deleted_at ON incoming_webhooks WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id OR (OLD.deleted_at IS NULL) IS NOT (NEW.deleted_at IS NULL) BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_media_delete AFTER DELETE ON media WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_media_insert AFTER INSERT ON media WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_media_update AFTER UPDATE OF folder_id,line_account_id ON media WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_mileage_rewards_delete AFTER DELETE ON mileage_rewards WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_mileage_rewards_insert AFTER INSERT ON mileage_rewards WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_mileage_rewards_update AFTER UPDATE OF folder_id,line_account_id,status ON mileage_rewards WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id OR (OLD.status <> 'archived') IS NOT (NEW.status <> 'archived') BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_outgoing_webhooks_delete AFTER DELETE ON outgoing_webhooks WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_outgoing_webhooks_insert AFTER INSERT ON outgoing_webhooks WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_outgoing_webhooks_update AFTER UPDATE OF folder_id,line_account_id,deleted_at ON outgoing_webhooks WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id OR (OLD.deleted_at IS NULL) IS NOT (NEW.deleted_at IS NULL) BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_reminders_delete AFTER DELETE ON reminders WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_reminders_insert AFTER INSERT ON reminders WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_reminders_update AFTER UPDATE OF folder_id,line_account_id,deleted_at ON reminders WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id OR (OLD.deleted_at IS NULL) IS NOT (NEW.deleted_at IS NULL) BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_rich_menu_groups_delete AFTER DELETE ON rich_menu_groups WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_rich_menu_groups_insert AFTER INSERT ON rich_menu_groups WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_rich_menu_groups_update AFTER UPDATE OF folder_id,account_id ON rich_menu_groups WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.account_id IS NOT NEW.account_id BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_scenarios_delete AFTER DELETE ON scenarios WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_scenarios_insert AFTER INSERT ON scenarios WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_scenarios_update AFTER UPDATE OF folder_id,line_account_id ON scenarios WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_tags_delete AFTER DELETE ON tags WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_tags_insert AFTER INSERT ON tags WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_tags_update AFTER UPDATE OF folder_id,line_account_id ON tags WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_templates_delete AFTER DELETE ON templates WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_templates_insert AFTER INSERT ON templates WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_templates_update AFTER UPDATE OF folder_id,line_account_id,deleted_at ON templates WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.line_account_id IS NOT NEW.line_account_id OR (OLD.deleted_at IS NULL) IS NOT (NEW.deleted_at IS NULL) BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_webinars_delete AFTER DELETE ON webinars WHEN OLD.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_webinars_insert AFTER INSERT ON webinars WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_membership_webinars_update AFTER UPDATE OF folder_id,account_id,status ON webinars WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.account_id IS NOT NEW.account_id OR (OLD.status <> 'archived') IS NOT (NEW.status <> 'archived') BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_scope_field_delete AFTER DELETE ON friend_field_scopes BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=(SELECT folder_id FROM friend_fields WHERE id=OLD.field_id) UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_scope_field_insert AFTER INSERT ON friend_field_scopes BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=(SELECT folder_id FROM friend_fields WHERE id=NEW.field_id) UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_scope_field_update AFTER UPDATE OF field_id,line_account_id,tenant_id ON friend_field_scopes WHEN OLD.field_id IS NOT NEW.field_id OR OLD.line_account_id IS NOT NEW.line_account_id OR OLD.tenant_id IS NOT NEW.tenant_id BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id IN (SELECT folder_id FROM friend_fields WHERE id=OLD.field_id OR id=NEW.field_id) UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_scope_form_delete AFTER DELETE ON form_accounts BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=(SELECT folder_id FROM forms WHERE id=OLD.form_id) UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_scope_form_insert AFTER INSERT ON form_accounts BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=(SELECT folder_id FROM forms WHERE id=NEW.form_id) UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folder_scope_form_update AFTER UPDATE OF form_id,line_account_id ON form_accounts WHEN OLD.form_id IS NOT NEW.form_id OR OLD.line_account_id IS NOT NEW.line_account_id BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id IN (SELECT folder_id FROM forms WHERE id=OLD.form_id OR id=NEW.form_id) UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

CREATE TRIGGER folders_friend_add_rename AFTER UPDATE OF name ON folders WHEN NEW.kind='friend_add_rule' AND NEW.name IS NOT OLD.name BEGIN UPDATE friend_add_rules SET folder_name=NEW.name,lock_version=lock_version+1,updated_at=NEW.updated_at WHERE folder_id=NEW.id AND line_account_id=NEW.account_id; END;

CREATE TRIGGER folders_friend_add_rule_legacy_delete AFTER DELETE ON folders WHEN OLD.kind='friend_add_rule' BEGIN DELETE FROM friend_add_rule_folders WHERE id=OLD.id AND line_account_id=OLD.account_id; END;

CREATE TRIGGER folders_friend_add_rule_legacy_insert AFTER INSERT ON folders WHEN NEW.kind='friend_add_rule' BEGIN INSERT OR IGNORE INTO friend_add_rule_folders(id,line_account_id,name,color,created_at,updated_at,create_idempotency_key,created_by_staff_id) VALUES(NEW.id,NEW.account_id,NEW.name,NEW.color,NEW.created_at,NEW.updated_at,'common-'||NEW.id,'folder-api'); END;

CREATE TRIGGER folders_friend_add_rule_legacy_update
AFTER UPDATE OF id, kind, account_id, name, color, updated_at ON folders
WHEN NEW.kind = 'friend_add_rule'
BEGIN
  UPDATE friend_add_rule_folders
     SET name = NEW.name, color = NEW.color, updated_at = NEW.updated_at
   WHERE id = NEW.id AND line_account_id = NEW.account_id
     AND (name IS NOT NEW.name OR color IS NOT NEW.color); END;

CREATE TRIGGER folders_mileage_reward_legacy_delete AFTER DELETE ON folders WHEN OLD.kind='mileage_reward' BEGIN DELETE FROM mileage_reward_folders WHERE id=OLD.id AND line_account_id=OLD.account_id; END;

CREATE TRIGGER folders_mileage_reward_legacy_insert AFTER INSERT ON folders WHEN NEW.kind='mileage_reward' BEGIN INSERT OR IGNORE INTO mileage_reward_folders(id,line_account_id,name,display_order,created_at,updated_at) VALUES(NEW.id,NEW.account_id,NEW.name,NEW.display_order,NEW.created_at,NEW.updated_at); END;

CREATE TRIGGER folders_mileage_reward_legacy_update
AFTER UPDATE OF id, kind, account_id, name, display_order, updated_at ON folders
WHEN NEW.kind = 'mileage_reward'
BEGIN
  UPDATE mileage_reward_folders
     SET name = NEW.name, display_order = NEW.display_order, updated_at = NEW.updated_at
   WHERE id = NEW.id AND line_account_id = NEW.account_id
     AND (name IS NOT NEW.name OR display_order IS NOT NEW.display_order); END;

CREATE TRIGGER friend_add_rule_folders_common_delete AFTER DELETE ON friend_add_rule_folders BEGIN DELETE FROM folders WHERE id=OLD.id AND kind='friend_add_rule' AND account_id=OLD.line_account_id; END;

CREATE TRIGGER friend_add_rule_folders_common_insert AFTER INSERT ON friend_add_rule_folders WHEN NOT EXISTS(SELECT 1 FROM folders WHERE id=NEW.id) BEGIN INSERT INTO folders(id,kind,account_id,name,color,created_at,updated_at) VALUES(NEW.id,'friend_add_rule',NEW.line_account_id,NEW.name,NEW.color,NEW.created_at,NEW.updated_at); END;

CREATE TRIGGER friend_add_rule_folders_common_update AFTER UPDATE ON friend_add_rule_folders WHEN EXISTS(SELECT 1 FROM folders WHERE id=NEW.id AND (name IS NOT NEW.name OR color IS NOT NEW.color)) BEGIN UPDATE folders SET name=NEW.name,color=NEW.color,revision=revision+1,updated_at=NEW.updated_at WHERE id=NEW.id AND kind='friend_add_rule' AND account_id=NEW.line_account_id; END;

CREATE TRIGGER friend_add_rules_folder_id_insert AFTER INSERT ON friend_add_rules WHEN NEW.folder_id IS NOT NULL BEGIN UPDATE friend_add_rules SET folder_name=(SELECT name FROM folders WHERE id=NEW.folder_id) WHERE id=NEW.id AND folder_name IS NOT (SELECT name FROM folders WHERE id=NEW.folder_id); END;

CREATE TRIGGER friend_add_rules_folder_id_update AFTER UPDATE OF folder_id ON friend_add_rules WHEN NEW.folder_id IS NOT OLD.folder_id BEGIN UPDATE friend_add_rules SET folder_name=(SELECT name FROM folders WHERE id=NEW.folder_id),lock_version=lock_version+1 WHERE id=NEW.id AND folder_name IS NOT (SELECT name FROM folders WHERE id=NEW.folder_id); END;

CREATE TRIGGER friend_add_rules_folder_insert BEFORE INSERT ON friend_add_rules WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM folders WHERE id=NEW.folder_id AND kind='friend_add_rule' AND account_id=NEW.line_account_id) BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

CREATE TRIGGER friend_add_rules_folder_name_insert AFTER INSERT ON friend_add_rules WHEN NEW.folder_name IS NOT NULL AND NEW.folder_id IS NULL BEGIN INSERT OR IGNORE INTO folders(id,kind,account_id,name) SELECT 'friend-add-name-'||hex(NEW.line_account_id)||'-'||hex(NEW.folder_name)||'-'||lower(hex(randomblob(8))),'friend_add_rule',NEW.line_account_id,NEW.folder_name WHERE NOT EXISTS(SELECT 1 FROM folders WHERE kind='friend_add_rule' AND account_id=NEW.line_account_id AND name=NEW.folder_name); UPDATE friend_add_rules SET folder_id=(SELECT id FROM folders WHERE kind='friend_add_rule' AND account_id=NEW.line_account_id AND name=NEW.folder_name) WHERE id=NEW.id; END;

CREATE TRIGGER friend_add_rules_folder_name_update AFTER UPDATE OF folder_name ON friend_add_rules WHEN NEW.folder_name IS NOT OLD.folder_name BEGIN INSERT INTO folders(id,kind,account_id,name) SELECT 'friend-add-name-'||hex(NEW.line_account_id)||'-'||hex(NEW.folder_name)||'-'||lower(hex(randomblob(8))),'friend_add_rule',NEW.line_account_id,NEW.folder_name WHERE NEW.folder_name IS NOT NULL AND NOT EXISTS (SELECT 1 FROM folders WHERE kind='friend_add_rule' AND account_id=NEW.line_account_id AND name=NEW.folder_name); UPDATE friend_add_rules SET folder_id=(SELECT id FROM folders WHERE kind='friend_add_rule' AND account_id=NEW.line_account_id AND name=NEW.folder_name) WHERE id=NEW.id; END;

CREATE TRIGGER friend_add_rules_folder_update BEFORE UPDATE OF folder_id,line_account_id ON friend_add_rules WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM folders WHERE id=NEW.folder_id AND kind='friend_add_rule' AND account_id=NEW.line_account_id) BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

CREATE TRIGGER hq_template_folder_insert BEFORE INSERT ON hq_templates
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hq_template_folders WHERE id=NEW.folder_id AND tenant_id=NEW.tenant_id AND archived_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'HQ_FOLDER_SCOPE_INVALID'); END;

CREATE TRIGGER hq_template_folder_update BEFORE UPDATE OF folder_id, tenant_id ON hq_templates
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hq_template_folders WHERE id=NEW.folder_id AND tenant_id=NEW.tenant_id AND archived_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'HQ_FOLDER_SCOPE_INVALID'); END;

CREATE TRIGGER incoming_webhooks_folder_delete AFTER DELETE ON folders
BEGIN UPDATE incoming_webhooks SET folder_id = NULL WHERE folder_id = OLD.id; END;

CREATE TRIGGER incoming_webhooks_folder_insert BEFORE INSERT ON incoming_webhooks
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.folder_id AND kind = 'webhook' AND account_id = NEW.line_account_id
) BEGIN SELECT RAISE(ABORT, 'folder_assignment_invalid'); END;

CREATE TRIGGER incoming_webhooks_folder_update BEFORE UPDATE OF folder_id, line_account_id ON incoming_webhooks
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.folder_id AND kind = 'webhook' AND account_id = NEW.line_account_id
) BEGIN SELECT RAISE(ABORT, 'folder_assignment_invalid'); END;

CREATE TRIGGER mileage_reward_folders_common_delete AFTER DELETE ON mileage_reward_folders BEGIN DELETE FROM folders WHERE id=OLD.id AND kind='mileage_reward' AND account_id=OLD.line_account_id; END;

CREATE TRIGGER mileage_reward_folders_common_insert AFTER INSERT ON mileage_reward_folders WHEN NOT EXISTS(SELECT 1 FROM folders WHERE id=NEW.id) BEGIN INSERT INTO folders(id,kind,account_id,name,display_order,created_at,updated_at) VALUES(NEW.id,'mileage_reward',NEW.line_account_id,NEW.name,NEW.display_order,NEW.created_at,NEW.updated_at); END;

CREATE TRIGGER mileage_reward_folders_common_update AFTER UPDATE ON mileage_reward_folders WHEN EXISTS(SELECT 1 FROM folders WHERE id=NEW.id AND (name IS NOT NEW.name OR display_order IS NOT NEW.display_order)) BEGIN UPDATE folders SET name=NEW.name,display_order=NEW.display_order,revision=revision+1,updated_at=NEW.updated_at WHERE id=NEW.id AND kind='mileage_reward' AND account_id=NEW.line_account_id; END;

CREATE TRIGGER mileage_rewards_folder_insert BEFORE INSERT ON mileage_rewards WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM folders WHERE id=NEW.folder_id AND kind='mileage_reward' AND account_id=NEW.line_account_id) BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

CREATE TRIGGER mileage_rewards_folder_update BEFORE UPDATE OF folder_id,line_account_id ON mileage_rewards WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM folders WHERE id=NEW.folder_id AND kind='mileage_reward' AND account_id=NEW.line_account_id) BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;

CREATE TRIGGER outgoing_webhook_config_version
AFTER UPDATE OF name, url, event_types, secret, secret_encrypted, is_active, max_retries, deleted_at
ON outgoing_webhooks
WHEN NEW.version = OLD.version
BEGIN
  UPDATE outgoing_webhooks SET version = OLD.version + 1, updated_by_staff_id = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours') || '+09:00'
  WHERE id = NEW.id; END;

CREATE TRIGGER outgoing_webhooks_folder_delete AFTER DELETE ON folders
BEGIN UPDATE outgoing_webhooks SET folder_id = NULL WHERE folder_id = OLD.id; END;

CREATE TRIGGER outgoing_webhooks_folder_insert BEFORE INSERT ON outgoing_webhooks
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.folder_id AND kind = 'webhook' AND account_id = NEW.line_account_id
) BEGIN SELECT RAISE(ABORT, 'folder_assignment_invalid'); END;

CREATE TRIGGER outgoing_webhooks_folder_update BEFORE UPDATE OF folder_id, line_account_id ON outgoing_webhooks
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.folder_id AND kind = 'webhook' AND account_id = NEW.line_account_id
) BEGIN SELECT RAISE(ABORT, 'folder_assignment_invalid'); END;

CREATE TRIGGER rt_followup_published AFTER UPDATE OF current_published_version_id ON scenarios WHEN NEW.current_published_version_id IS NOT OLD.current_published_version_id BEGIN UPDATE rt_store_followup_templates SET template_version=template_version+1,sending_status='stopped',approved_version_id=NULL,approval_id=NULL WHERE scenario_id=NEW.id; END;

CREATE TRIGGER trg_forms_activation_requires_published_version
BEFORE UPDATE OF is_active ON forms
WHEN NEW.is_active = 1 AND NEW.current_published_version_id IS NULL
BEGIN SELECT RAISE(ABORT, 'form publish is required before activation'); END;

CREATE TRIGGER trg_forms_initial_published_version
AFTER INSERT ON forms
WHEN NEW.status = 'active' AND NEW.is_active = 1
BEGIN INSERT INTO form_versions (id, form_id, version_number, source_content_revision, name, description, fields, layout, on_submit_tag_id, on_submit_scenario_id, on_submit_message_type, on_submit_message_content, on_submit_webhook_url, on_submit_webhook_headers, on_submit_webhook_fail_message, save_to_metadata, og_title, og_description, og_image_url, status, published_at, created_at) VALUES ('form-version-v1-' || NEW.id, NEW.id, 1, NEW.content_revision, NEW.name, NEW.description, NEW.fields, NEW.layout, NEW.on_submit_tag_id, NEW.on_submit_scenario_id, NEW.on_submit_message_type, NEW.on_submit_message_content, NEW.on_submit_webhook_url, NEW.on_submit_webhook_headers, NEW.on_submit_webhook_fail_message, NEW.save_to_metadata, NEW.og_title, NEW.og_description, NEW.og_image_url, 'published', NEW.updated_at, NEW.updated_at); UPDATE forms SET current_published_version_id = 'form-version-v1-' || NEW.id WHERE id = NEW.id; END;

CREATE TRIGGER trg_forms_published_version_ownership_insert
BEFORE INSERT ON forms
WHEN NEW.current_published_version_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM form_versions
   WHERE id = NEW.current_published_version_id AND form_id = NEW.id
 )
BEGIN SELECT RAISE(ABORT, 'published version belongs to another form'); END;

CREATE TRIGGER trg_forms_published_version_ownership_update
BEFORE UPDATE OF current_published_version_id ON forms
WHEN NEW.current_published_version_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM form_versions
   WHERE id = NEW.current_published_version_id AND form_id = NEW.id
 )
BEGIN SELECT RAISE(ABORT, 'published version belongs to another form'); END;

CREATE TRIGGER trg_scenarios_pointer_ownership
BEFORE UPDATE OF current_published_version_id ON scenarios
WHEN NEW.current_published_version_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM scenario_versions
   WHERE id = NEW.current_published_version_id AND scenario_id = NEW.id
 )
BEGIN SELECT RAISE(ABORT, 'published version belongs to another scenario'); END;

ALTER TABLE menus ADD COLUMN folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;
CREATE INDEX idx_menus_folder ON menus(line_account_id,folder_id) WHERE deleted_at IS NULL;
CREATE TRIGGER menus_folder_insert BEFORE INSERT ON menus
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM folders WHERE id=NEW.folder_id AND kind='booking_menu' AND account_id=NEW.line_account_id)
BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;
CREATE TRIGGER menus_folder_update BEFORE UPDATE OF folder_id,line_account_id ON menus
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM folders WHERE id=NEW.folder_id AND kind='booking_menu' AND account_id=NEW.line_account_id)
BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;
CREATE TRIGGER menus_folder_revision_insert AFTER INSERT ON menus WHEN NEW.folder_id IS NOT NULL
BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;
CREATE TRIGGER menus_folder_revision_move AFTER UPDATE OF folder_id,line_account_id ON menus WHEN NEW.folder_id IS NOT OLD.folder_id OR NEW.line_account_id IS NOT OLD.line_account_id
BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id OR id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;
CREATE TRIGGER menus_folder_revision_delete AFTER DELETE ON menus WHEN OLD.folder_id IS NOT NULL
BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=OLD.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;
ALTER TABLE menu_versions ADD COLUMN folder_id TEXT;


CREATE TRIGGER menus_folder_revision_visibility AFTER UPDATE OF deleted_at ON menus
WHEN (NEW.deleted_at IS NULL) IS NOT (OLD.deleted_at IS NULL) AND NEW.folder_id IS NOT NULL
BEGIN UPDATE folders SET revision=revision+1 WHERE id IN (WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM folders WHERE id=NEW.folder_id UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id) SELECT id FROM ancestors); END;

ALTER TABLE menu_versions ADD COLUMN folder_name TEXT;
