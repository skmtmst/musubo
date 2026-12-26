/**
 * 検証環境のアカウント1つを本番へ移す。
 *   plan   検証と本番のDBを書き出し、手元で取り込み・照合・取り消しまで試す。本番へは書き込まない。
 *   apply  plan と同じ確認の後、画像を写し、本番へ取り込み、もう一度書き出して照合する。
 *          合わなければ取り込んだ行だけを消し、残っていないかを数える。
 * 書き出したDBはお客さまの情報を含むため、作業用の場所だけに置き、終わったら消す。画面には件数だけを出す。
 */
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { command, requireValue } from '../deploy/production/common.js';
import { copyObject, objectCredentials } from './objects.js';
import { importedRows, planTransfer, schemaChanges, TransferBlocked, verifyTransfer, type TransferPlan, type TransferReport } from './transfer.js';

const SOURCE = { database: 'nen-line-stg', bucket: 'nen-line-stg-images', origin: 'https://stg-api.musubo.jp' };
const TARGET = { database: 'nen-line', bucket: 'nen-line-images', origin: 'https://api.musubo.jp' };
/** Shed Products の統括。ほかの契約者のアカウントは、この道具では移さない。 */
const TENANT = '00000000-0000-4000-8000-000000000001';
/** 取り込みから利用開始までの間に期限が来る予定は、遅れて届かないように止める。 */
const KEEP_AFTER_MS = 24 * 60 * 60 * 1000;
const ORIGINS = [[SOURCE.origin, TARGET.origin], ['https://stg-admin.musubo.jp', 'https://admin.musubo.jp']] as const;

function openExport(sql: string): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=OFF');
  db.exec(sql);
  return db;
}

function exportDatabase(database: string, dir: string, name: string): string {
  const path = join(dir, `${name}.sql`);
  command('npx', ['wrangler', 'd1', 'export', database, '--remote', `--output=${path}`]);
  const sql = readFileSync(path, 'utf8');
  if (!/CREATE TABLE\b/i.test(sql)) throw new Error('export_empty');
  return sql;
}

/** 手元の写しで取り込みと取り消しを行い、どちらも予定どおりかを確かめる。 */
export function rehearse(open: () => DatabaseSync, plan: TransferPlan): void {
  const before = open(), after = open();
  try {
    after.exec('PRAGMA foreign_keys=ON');
    const run = (sql: string[]) => after.exec(`BEGIN;\n${sql.join('\n')}\nCOMMIT;`);
    run(plan.importSql);
    verifyTransfer(before, after, plan);
    run(plan.rollbackSql);
    verifyTransfer(before, after, { ...plan, rows: new Map() });
  } finally {
    before.close();
    after.close();
  }
}

export function describe(report: TransferReport): string {
  const total = Object.values(report.selected).reduce((sum, count) => sum + count, 0);
  const list = (items: Record<string, number>) => Object.entries(items).map(([name, count]) => `${name}=${count}`).join(', ') || 'なし';
  const excluded = Object.entries(report.excluded)
    .map(([name, item]) => `  - ${name}: ${item.rows}行${item.shared ? '（環境全体の件数）' : ''}・${item.reason}${item.byStatus ? `（${list(item.byStatus)}）` : ''}`);
  return [
    `移す行: ${Object.keys(report.selected).length}表・${total}行`,
    `本番にすでにある共通の行: ${list(report.alreadyThere)}`,
    `動き出さないように止めた予約・途中の送信: ${list(report.stopped)}`,
    `本番でも続けて動く、これからの予定: ${list(report.keptSchedules)}`,
    `移さない行を指していたため空にした参照: ${list(report.clearedReferences)}`,
    `統括で共有していて移さない行: ${list(report.sharedLeft)}`,
    `本番で登録し直す値: ${list(report.clearedSecrets)}`,
    `画像などのファイル: ${report.objectKeys.length}件`,
    `担当者: 同じメールで対応付け ${report.mappedStaff}人・本番にいない人への参照を外した ${report.unmappedStaff}人`,
    `移さない表:\n${excluded.join('\n') || '  なし'}`,
  ].join('\n');
}

async function copyObjects(keys: string[]): Promise<void> {
  if (!keys.length) return;
  const credentials = await objectCredentials();
  const missing: string[] = [];
  for (const key of keys) {
    if (await copyObject(key, { source: SOURCE.bucket, target: TARGET.bucket }, credentials) === 'missing') missing.push(key);
  }
  output(`写したファイル: ${keys.length - missing.length}件・検証に無かったファイル: ${missing.length}件`);
}

function output(message: string): void {
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${message}\n\n`);
}

function execute(sql: string[], dir: string): void {
  const path = join(dir, 'execute.sql');
  writeFileSync(path, sql.join('\n'), { mode: 0o600 });
  command('npx', ['wrangler', 'd1', 'execute', TARGET.database, '--remote', '--yes', `--file=${path}`]);
}

/** 途中で通信が切れても、本番に何行入ったかを必ず数えてから結論を出す。 */
function applyPlan(target: DatabaseSync, plan: TransferPlan, dir: string): void {
  let failed = false;
  try { execute(plan.importSql, dir); } catch { failed = true; }
  const after = openExport(exportDatabase(TARGET.database, dir, 'after'));
  const rows = importedRows(after, plan);
  const changes = schemaChanges(target, after);
  if (!failed && !changes.length && rows.matching === rows.expected) {
    output(`本番へ${rows.expected}行を取り込み、すべて一致しました。アカウントは停止した状態です。`);
    return;
  }
  output(`取り込みを確かめられませんでした。予定 ${rows.expected}行・入った行 ${rows.present}行・一致 ${rows.matching}行。${changes.join('')}`);
  if (rows.present) {
    try { execute(plan.rollbackSql, dir); } catch { output('取り消しを実行できませんでした。'); }
    const left = importedRows(openExport(exportDatabase(TARGET.database, dir, 'undone')), plan).present;
    output(left ? `取り消した後も${left}行が残っています。アカウントは停止したままです。人の確認が必要です。` : '取り込んだ行をすべて取り消しました。');
  } else output('本番には1行も入っていません。');
  throw new Error('apply_not_confirmed');
}

async function main(mode: string): Promise<void> {
  if (!['plan', 'apply'].includes(mode)) throw new Error('mode');
  const accountId = requireValue(process.env.TRANSFER_ACCOUNT_ID);
  if (!/^[0-9a-f-]{36}$/.test(accountId)) throw new Error('account_id');
  const dir = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), 'account-transfer-'));
  try {
    const source = openExport(exportDatabase(SOURCE.database, dir, 'source'));
    const owner = source.prepare('SELECT tenant_id FROM line_accounts WHERE id=?').get(accountId) as { tenant_id: string | null } | undefined;
    if (owner?.tenant_id !== TENANT) throw new TransferBlocked(['Shed Products の統括のアカウントではありません']);
    const prepare = (name: string) => {
      const targetSql = exportDatabase(TARGET.database, dir, name);
      const target = openExport(targetSql);
      const plan = planTransfer(source, target, { accountId, replaceText: ORIGINS, keepAfter: new Date(Date.now() + KEEP_AFTER_MS) });
      rehearse(() => openExport(targetSql), plan);
      return { target, plan };
    };
    const first = prepare('target');
    output(`${describe(first.plan.report)}\n手元の写しで、取り込み・照合・取り消しに成功しました。`);
    if (mode !== 'apply') return;
    await copyObjects(first.plan.report.objectKeys);
    // ファイルを写す間に本番が進むので、取り込む直前の本番で計画を作り直す。
    const { target, plan } = prepare('target-latest');
    applyPlan(target, plan, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1]?.endsWith('account-transfer/run.ts')) {
  main(process.argv[2] ?? '').catch(error => {
    output(error instanceof TransferBlocked ? `止めました。\n${error.problems.join('\n')}` : `失敗しました: ${error instanceof Error ? error.message.split('\n')[0].slice(0, 80) : 'unknown'}`);
    process.exitCode = 1;
  });
}
