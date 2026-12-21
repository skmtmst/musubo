-- Folder deletion checks and ON DELETE SET NULL also visit deleted menus.
-- Keep folder_id first and include all rows; idx_menus_folder only covers live menus.
CREATE INDEX IF NOT EXISTS idx_menus_folder_id ON menus(folder_id);
