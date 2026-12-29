import Database from "better-sqlite3";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/*
 * 退会後の顧客データ削除で使う「表どうしの外部キー」の一覧を bootstrap.sql から作る。
 *
 * 削除の順番（子が先、親が後）と、残す記録に指されている行を守る条件は、
 * この一覧から組み立てる。Worker では bootstrap.sql を読めないので JSON にして持つ。
 * migration で表や外部キーが増えたのに作り直し忘れると、
 * data-retention-tables.test.ts が bootstrap.sql と突き合わせて落とす。
 *
 *   作り直す: pnpm --filter @line-crm/db generate:retention-fk
 */

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = join(SCRIPT_DIR, "..");
const BOOTSTRAP_PATH = join(PKG_ROOT, "bootstrap.sql");
export const RETENTION_FOREIGN_KEYS_PATH = join(PKG_ROOT, "src", "data-retention-foreign-keys.json");

/**
 * 開いた SQLite から外部キーを読み、子の表ごとに
 * [親の表, 子の列(カンマ区切り), 親の列(カンマ区切り), 削除時の動き] を並べる。
 * 親の列が省略された外部キーは、親の主キーの列で埋める。
 */
export function extractRetentionForeignKeys(db) {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => row.name);
  const primaryKey = (table) => db
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .filter((column) => column.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((column) => column.name);
  const result = {};
  for (const child of tables) {
    const groups = new Map();
    for (const row of db.prepare(`PRAGMA foreign_key_list("${child}")`).all()) {
      const group = groups.get(row.id) ?? { parent: row.table, from: [], to: [], onDelete: row.on_delete };
      group.from[row.seq] = row.from;
      group.to[row.seq] = row.to;
      groups.set(row.id, group);
    }
    const edges = [...groups.values()].map((group) => {
      const to = group.to.every((column) => column == null) ? primaryKey(group.parent) : group.to;
      return [group.parent, group.from.join(","), to.join(","), group.onDelete];
    });
    if (!edges.length) continue;
    edges.sort((a, b) => a.join("|").localeCompare(b.join("|")));
    result[child] = edges;
  }
  return result;
}

export function retentionForeignKeysFromBootstrap() {
  const db = new Database(":memory:");
  try {
    db.exec(readFileSync(BOOTSTRAP_PATH, "utf8"));
    return extractRetentionForeignKeys(db);
  } finally {
    db.close();
  }
}

export function formatRetentionForeignKeys(value) {
  const lines = Object.entries(value).map(([child, edges]) => `  ${JSON.stringify(child)}: ${JSON.stringify(edges)}`);
  return `{\n${lines.join(",\n")}\n}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const expected = formatRetentionForeignKeys(retentionForeignKeysFromBootstrap());
  if (process.argv.includes("--check")) {
    const actual = readFileSync(RETENTION_FOREIGN_KEYS_PATH, "utf8");
    if (actual !== expected) {
      console.error("data-retention-foreign-keys.json が bootstrap.sql と合っていません。pnpm --filter @line-crm/db generate:retention-fk で作り直してください。");
      process.exit(1);
    }
  } else {
    writeFileSync(RETENTION_FOREIGN_KEYS_PATH, expected);
  }
}
