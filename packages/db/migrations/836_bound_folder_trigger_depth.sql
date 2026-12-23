-- D1 prepares trigger programs before evaluating WHEN. Reuse one program for
-- each folders operation so both legacy mirrors and the rule-name update do
-- not create separate nested programs around the same cycle.
-- Keep the reverse legacy triggers: old friend-add endpoints still write there.
-- New triggers are dropped first too, so the file can be applied again when only
-- the migration record failed to save.
DROP TRIGGER IF EXISTS folders_friend_add_rule_legacy_update;
DROP TRIGGER IF EXISTS folders_mileage_reward_legacy_update;
DROP TRIGGER IF EXISTS folders_friend_add_rename;
DROP TRIGGER IF EXISTS folders_legacy_update;
CREATE TRIGGER folders_legacy_update
AFTER UPDATE OF id, kind, account_id, name, color, display_order, updated_at ON folders
BEGIN
  UPDATE friend_add_rule_folders
     SET name=NEW.name, color=NEW.color, updated_at=NEW.updated_at
   WHERE NEW.kind='friend_add_rule' AND id=NEW.id AND line_account_id=NEW.account_id
     AND (name IS NOT NEW.name OR color IS NOT NEW.color)
  ; UPDATE mileage_reward_folders
     SET name=NEW.name, display_order=NEW.display_order, updated_at=NEW.updated_at
   WHERE NEW.kind='mileage_reward' AND id=NEW.id AND line_account_id=NEW.account_id
     AND (name IS NOT NEW.name OR display_order IS NOT NEW.display_order)
  ; UPDATE friend_add_rules
     SET folder_name=NEW.name, lock_version=lock_version+1, updated_at=NEW.updated_at
   WHERE NEW.kind='friend_add_rule' AND NEW.name IS NOT OLD.name
     AND folder_id=NEW.id AND line_account_id=NEW.account_id; END;

DROP TRIGGER IF EXISTS folders_friend_add_rule_legacy_insert;
DROP TRIGGER IF EXISTS folders_mileage_reward_legacy_insert;
DROP TRIGGER IF EXISTS folder_child_insert;
DROP TRIGGER IF EXISTS folders_legacy_insert;
CREATE TRIGGER folders_legacy_insert
AFTER INSERT ON folders
BEGIN
  INSERT OR IGNORE INTO friend_add_rule_folders(id,line_account_id,name,color,created_at,updated_at,create_idempotency_key,created_by_staff_id)
  SELECT NEW.id,NEW.account_id,NEW.name,NEW.color,NEW.created_at,NEW.updated_at,'common-'||NEW.id,'folder-api'
   WHERE NEW.kind='friend_add_rule'
  ; INSERT OR IGNORE INTO mileage_reward_folders(id,line_account_id,name,display_order,created_at,updated_at)
  SELECT NEW.id,NEW.account_id,NEW.name,NEW.display_order,NEW.created_at,NEW.updated_at
   WHERE NEW.kind='mileage_reward'
  ; UPDATE folders SET revision=revision+1 WHERE id IN (
    WITH RECURSIVE ancestors(id,parent_id) AS (
      SELECT id,parent_id FROM folders WHERE id=NEW.parent_id
      UNION SELECT f.id,f.parent_id FROM folders f JOIN ancestors a ON f.id=a.parent_id
    ) SELECT id FROM ancestors
  ); END;

DROP TRIGGER IF EXISTS folders_friend_add_rule_legacy_delete;
DROP TRIGGER IF EXISTS folders_mileage_reward_legacy_delete;
DROP TRIGGER IF EXISTS folders_legacy_delete;
CREATE TRIGGER folders_legacy_delete
AFTER DELETE ON folders
BEGIN
  DELETE FROM friend_add_rule_folders WHERE OLD.kind='friend_add_rule' AND id=OLD.id AND line_account_id=OLD.account_id
  ; DELETE FROM mileage_reward_folders WHERE OLD.kind='mileage_reward' AND id=OLD.id AND line_account_id=OLD.account_id; END;

-- A folder deletion also updates the rule's folder_id through its FK.
-- Keep the name-to-id and id-to-name paths in a single trigger program.
-- If both columns change, the original id takes precedence as before.
DROP TRIGGER IF EXISTS friend_add_rules_folder_name_update;
DROP TRIGGER IF EXISTS friend_add_rules_folder_id_update;
DROP TRIGGER IF EXISTS friend_add_rules_folder_sync_update;
CREATE TRIGGER friend_add_rules_folder_sync_update
AFTER UPDATE OF folder_name, folder_id ON friend_add_rules
WHEN NEW.folder_name IS NOT OLD.folder_name OR NEW.folder_id IS NOT OLD.folder_id
BEGIN
  INSERT INTO folders(id,kind,account_id,name)
  SELECT 'friend-add-name-'||hex(NEW.line_account_id)||'-'||hex(NEW.folder_name)||'-'||lower(hex(randomblob(8))),
         'friend_add_rule',NEW.line_account_id,NEW.folder_name
   WHERE NEW.folder_name IS NOT OLD.folder_name AND NEW.folder_name IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM folders WHERE kind='friend_add_rule' AND account_id=NEW.line_account_id AND name=NEW.folder_name)
  ; UPDATE friend_add_rules
     SET folder_id=(SELECT id FROM folders WHERE kind='friend_add_rule' AND account_id=NEW.line_account_id AND name=NEW.folder_name)
   WHERE id=NEW.id AND NEW.folder_name IS NOT OLD.folder_name
  ; UPDATE friend_add_rules
     SET folder_id=NEW.folder_id, folder_name=(SELECT name FROM folders WHERE id=NEW.folder_id), lock_version=lock_version+1
   WHERE id=NEW.id AND NEW.folder_id IS NOT OLD.folder_id
     AND folder_name IS NOT (SELECT name FROM folders WHERE id=NEW.folder_id); END;
