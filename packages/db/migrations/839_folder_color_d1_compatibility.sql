-- The old color checks exceed D1's GLOB pattern limit. Keep the old columns
-- for older Workers; the new fields have a short equivalent check.
-- No table rebuild or existing-row rewrite is needed. In the friend-add
-- mirror, folders.color is authoritative. Still mirror updated_at on color
-- changes because deletion uses it to detect concurrent edits.
-- Apply as one atomic file. ADD COLUMN cannot be repeated: if the ledger write
-- alone failed, verify all three columns and trigger definitions before recording
-- the migration. If a partial application is found, stop and inspect; add only
-- missing columns and rerun the three DROP/CREATE pairs in one approved repair.
ALTER TABLE hq_template_folders ADD COLUMN folder_color TEXT CHECK (folder_color IS NULL OR (length(folder_color)=7 AND substr(folder_color,1,1)='#' AND substr(folder_color,2) NOT GLOB '*[^0-9A-Fa-f]*'));
ALTER TABLE hq_broadcast_folders ADD COLUMN folder_color TEXT CHECK (folder_color IS NULL OR (length(folder_color)=7 AND substr(folder_color,1,1)='#' AND substr(folder_color,2) NOT GLOB '*[^0-9A-Fa-f]*'));
ALTER TABLE hq_banner_folders ADD COLUMN folder_color TEXT CHECK (folder_color IS NULL OR (length(folder_color)=7 AND substr(folder_color,1,1)='#' AND substr(folder_color,2) NOT GLOB '*[^0-9A-Fa-f]*'));

DROP TRIGGER IF EXISTS folders_legacy_insert;
CREATE TRIGGER folders_legacy_insert
AFTER INSERT ON folders
BEGIN
  INSERT OR IGNORE INTO friend_add_rule_folders(id,line_account_id,name,created_at,updated_at,create_idempotency_key,created_by_staff_id)
  SELECT NEW.id,NEW.account_id,NEW.name,NEW.created_at,NEW.updated_at,'common-'||NEW.id,'folder-api'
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

DROP TRIGGER IF EXISTS folders_legacy_update;
CREATE TRIGGER folders_legacy_update
AFTER UPDATE OF id, kind, account_id, name, color, display_order, updated_at ON folders
BEGIN
  UPDATE friend_add_rule_folders
     SET name=NEW.name, updated_at=NEW.updated_at
   WHERE NEW.kind='friend_add_rule' AND id=NEW.id AND line_account_id=NEW.account_id
     AND (name IS NOT NEW.name OR NEW.color IS NOT OLD.color)
  ; UPDATE mileage_reward_folders
     SET name=NEW.name, display_order=NEW.display_order, updated_at=NEW.updated_at
   WHERE NEW.kind='mileage_reward' AND id=NEW.id AND line_account_id=NEW.account_id
     AND (name IS NOT NEW.name OR display_order IS NOT NEW.display_order)
  ; UPDATE friend_add_rules
     SET folder_name=NEW.name, lock_version=lock_version+1, updated_at=NEW.updated_at
   WHERE NEW.kind='friend_add_rule' AND NEW.name IS NOT OLD.name
     AND folder_id=NEW.id AND line_account_id=NEW.account_id; END;

DROP TRIGGER IF EXISTS friend_add_rule_folders_common_update;
CREATE TRIGGER friend_add_rule_folders_common_update AFTER UPDATE ON friend_add_rule_folders WHEN EXISTS(SELECT 1 FROM folders WHERE id=NEW.id AND name IS NOT NEW.name) BEGIN UPDATE folders SET name=NEW.name,revision=revision+1,updated_at=NEW.updated_at WHERE id=NEW.id AND kind='friend_add_rule' AND account_id=NEW.line_account_id; END;
