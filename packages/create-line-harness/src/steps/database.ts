import * as p from "@clack/prompts";
import { migrationBaselineSql, migrationRecordSql } from "@line-harness/update-engine";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wrangler, WranglerError } from "../lib/wrangler.js";

interface DatabaseResult {
  databaseId: string;
  databaseName: string;
}

export interface DatabaseProgress extends DatabaseResult {
  stage: 'created' | 'initializing' | 'recording' | 'verifying' | 'ready';
  operation?: string;
}

export class ExistingDatabaseError extends Error {
  constructor(public readonly databaseId: string, public readonly databaseName: string) {
    super('既存D1にはsetupのSQLを再実行しません。適用履歴・バックアップと承認済みの復旧手順を確認してください。');
    this.name = 'ExistingDatabaseError';
  }
}

interface BootstrapMeta {
  includedMigrations: string[];
  migrationCount: number;
}

const MIGRATION_NAME = /^\d{3,}_[A-Za-z0-9_-]+\.sql$/;

// Only call after successful application on a database created by this run.
// A file avoids command-line length limits when recording the whole baseline.
async function recordMigrations(databaseName: string, names: string[], migrationsDir: string, initialize = false): Promise<void> {
  if (!names.every(name => MIGRATION_NAME.test(name))) {
    throw new Error("適用記録のファイル名が不正です");
  }
  const dir = mkdtempSync(join(tmpdir(), "line-harness-migration-ledger-"));
  try {
    const file = join(dir, "ledger.sql");
    const files = new Map(names.map(name => [name, readFileSync(join(migrationsDir, name))]));
    writeFileSync(file, initialize ? migrationBaselineSql(files, 'fresh-install-bootstrap', {ready: false})
      : Array.from(files, ([name, sql]) => migrationRecordSql(name, sql)).join('\n'));
    await runD1WithRetry(["d1", "execute", databaseName, "--remote", "--file", file], "適用記録の保存");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const TRANSIENT_D1_ERROR = /code[:\s]*10043|cloudflarestatus|temporarily unavailable|internal error|timed out|timeout|fetch failed|network|connection reset/i;
const D1_RETRY_ATTEMPTS = 3;

function isTransientD1Error(err: unknown): boolean {
  if (!(err instanceof WranglerError)) return false;
  const text = `${err.message}\n${err.stderr}`;
  return TRANSIENT_D1_ERROR.test(text);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runD1WithRetry(
  args: string[],
  contextLabel: string,
): Promise<string> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= D1_RETRY_ATTEMPTS; attempt++) {
    try {
      return await wrangler(args);
    } catch (err) {
      lastErr = err;
      if (args[0] === 'd1' && args[1] === 'execute' || !isTransientD1Error(err) || attempt === D1_RETRY_ATTEMPTS) {
        throw err;
      }
      p.log.warn(
        `${contextLabel}: Cloudflare D1 の一時エラーのため再試行します (${attempt}/${D1_RETRY_ATTEMPTS})...`,
      );
      await sleep(attempt * 2_000);
    }
  }
  throw lastErr;
}

async function verifyLatestSchema(databaseName: string): Promise<void> {
  const verify = await runD1WithRetry(
    [
      "d1",
      "execute",
      databaseName,
      "--remote",
      "--command",
      "SELECT name FROM sqlite_master WHERE type='table' AND name='line_accounts'",
    ],
    "テーブル検証",
  );

  if (!verify.includes("line_accounts")) {
    throw new Error(
      "schema/bootstrap を適用したのに line_accounts テーブルが見当たりません。`packages/db/bootstrap.sql` または migration 適用に問題があります。",
    );
  }
}

function loadBootstrapMeta(repoDir: string): BootstrapMeta | null {
  const metaPath = join(repoDir, "packages/db/bootstrap-meta.json");
  if (!existsSync(metaPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as BootstrapMeta;
    if (
      !Number.isSafeInteger(parsed.migrationCount) ||
      !Array.isArray(parsed.includedMigrations) ||
      !parsed.includedMigrations.every((value) => typeof value === "string" && MIGRATION_NAME.test(value)) ||
      parsed.migrationCount !== parsed.includedMigrations.length ||
      new Set(parsed.includedMigrations).size !== parsed.includedMigrations.length
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function createDatabase(
  repoDir: string,
  databaseName: string,
  onProgress?: (progress: DatabaseProgress) => void | Promise<void>,
): Promise<DatabaseResult> {
  const s = p.spinner();

  // Create D1 database — keep this in pipe mode so we can parse the ID and
  // detect the "already exists" case via captured stderr.
  s.start("D1 データベース作成中...");
  let databaseId: string;
  let createdNow = false;
  try {
    const output = await runD1WithRetry(
      ["d1", "create", databaseName],
      "D1 データベース作成",
    );
    // Parse database_id from TOML or JSON format
    const tomlMatch = output.match(/database_id\s*=\s*"([^"]+)"/);
    const jsonMatch = output.match(/"database_id"\s*:\s*"([^"]+)"/);
    const uuidMatch = output.match(
      /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i,
    );
    const match = tomlMatch || jsonMatch || uuidMatch;
    if (!match) {
      throw new Error(`D1 ID をパースできません: ${output}`);
    }
    databaseId = match[1];
    createdNow = true;
    s.stop("D1 データベース作成完了");
  } catch (error) {
    if (
      error instanceof WranglerError &&
      error.stderr.includes("already exists")
    ) {
      s.stop("D1 データベースは既に存在します");
      const listOutput = await runD1WithRetry(
        ["d1", "list", "--json"],
        "D1 一覧取得",
      );
      const databases = JSON.parse(listOutput);
      const db = databases.find(
        (d: { name: string }) => d.name === databaseName,
      );
      if (!db) {
        throw new Error("既存の D1 データベースが見つかりません");
      }
      databaseId = db.uuid;
    } else {
      s.stop("D1 データベース作成失敗");
      throw error;
    }
  }

  if (!createdNow) {
    throw new ExistingDatabaseError(databaseId, databaseName);
  }

  const report = async (stage: DatabaseProgress['stage'], operation?: string) => {
    await onProgress?.({ databaseId, databaseName, stage, ...(operation ? { operation } : {}) });
  };
  // 作成の記録が保存できなければ、DBの中身には一切手を付けない。
  await report('created');

  const bootstrapFile = join(repoDir, "packages/db/bootstrap.sql");
  const migrationsDir = join(repoDir, "packages/db/migrations");
  const migrationFiles = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => Number(a.split('_')[0]) - Number(b.split('_')[0]) || a.localeCompare(b));
  const bootstrapMeta = loadBootstrapMeta(repoDir);
  const includedMigrations = new Set(bootstrapMeta?.includedMigrations ?? []);
  const canUseBootstrap =
    createdNow &&
    existsSync(bootstrapFile) &&
    bootstrapMeta !== null &&
    bootstrapMeta.includedMigrations.every((file) => migrationFiles.includes(file));

  if (canUseBootstrap) {
    const pendingMigrations = migrationFiles.filter(
      (file) => !includedMigrations.has(file),
    );
    const label =
      pendingMigrations.length === 0
        ? "テーブル作成中（bootstrap）..."
        : `テーブル作成中（bootstrap + ${pendingMigrations.length} migrations）...`;
    s.start(label);
    await report('initializing', 'bootstrap');
    try {
      await runD1WithRetry(
        [
          "d1",
          "execute",
          databaseName,
          "--remote",
          "--file",
          bootstrapFile,
        ],
        "bootstrap 適用",
      );
    } catch (err) {
      // A new DB must accept the complete baseline. Even a duplicate error
      // can mean partial application, so it cannot justify ledger entries.
      s.stop("bootstrap 適用に失敗");
      throw err;
    }
    await report('recording', 'bootstrap');
    await recordMigrations(databaseName, bootstrapMeta.includedMigrations, migrationsDir, true);

    for (const file of pendingMigrations) {
      await report('initializing', file);
      try {
        await runD1WithRetry(
          [
            "d1",
            "execute",
            databaseName,
            "--remote",
            "--file",
            join(migrationsDir, file),
          ],
          `bootstrap 後 migration 適用: ${file}`,
        );
      } catch (err) {
        s.stop(`migration 失敗: ${file}`);
        throw err;
      }
      await report('recording', file);
      await recordMigrations(databaseName, [file], migrationsDir);
    }
  } else {
    throw new Error("新規導入には検証済みbootstrap.sqlと完全なbootstrap-meta.jsonが必要です。過去SQLの推測再実行は行いません。");
  }

  await report('verifying');
  try {
    await verifyLatestSchema(databaseName);
  } catch (err) {
      s.stop("テーブル検証失敗");
    throw err;
  }

  await report('recording', 'complete');
  await runD1WithRetry(["d1", "execute", databaseName, "--remote", "--command",
    "UPDATE _musubo_migration_history SET state='ready',updated_at=datetime('now') WHERE name='__lock__'"], "全適用の完了記録");
  s.stop("テーブル作成完了");
  await report('ready');

  return { databaseId, databaseName };
}
