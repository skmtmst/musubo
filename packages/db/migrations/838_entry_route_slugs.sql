-- Keep every published URL attached to its original attribution key.
CREATE TABLE IF NOT EXISTS entry_route_slugs (
  slug TEXT PRIMARY KEY NOT NULL,
  entry_route_id TEXT NOT NULL REFERENCES entry_routes(id) ON DELETE CASCADE,
  is_current INTEGER NOT NULL CHECK (is_current IN (0, 1)),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_entry_route_slugs_route ON entry_route_slugs(entry_route_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_entry_route_slugs_current ON entry_route_slugs(entry_route_id) WHERE is_current = 1;
