/**
 * 検証環境のアカウント1つを本番へ移す。
 *   plan   検証と本番のDBを書き出し、手元で取り込み・照合・取り消しまで試す。本番へは書き込まない。
 *   apply  plan と同じ確認の後、画像を写し、本番へ取り込み、もう一度書き出して照合する。
 *          照合に失敗したら、取り込んだ行だけを消して、取り込む前と同じかをもう一度照合する。
 * 書き出したDBはお客さまの情報を含むため、作業用の場所だけに置き、終わったら消す。画面には件数だけを出す。
 */
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { command, requireValue } from '../deploy/production/common.js';
import { planTransfer, TransferBlocked, verifyTransfer, type TransferPlan, type TransferReport } from './transfer.js';

const SOURCE = { database: 'nen-line-stg', bucket: 'nen-line-stg-images', origin: 'https://stg-api.musubo.jp' };
const TARGET = { database: 'nen-line', bucket: 'nen-line-images', origin: 'https://api.musubo.jp' };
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
  const waiting = Object.entries(report.excluded).filter(([, item]) => item.byStatus)
    .map(([name, item]) => `${name}(${list(item.byStatus!)})`).join(', ') || 'なし';
  return [
    `移す行: ${Object.keys(report.selected).length}表・${total}行`,
    `本番にすでにある共通の行: ${list(report.alreadyThere)}`,
    `動き出さないように止めた予約・途中の送信: ${list(report.stopped)}`,
    `移さない送信待ち・実行の記録: ${waiting}`,
    `本番で登録し直す値: ${list(report.clearedSecrets)}`,
    `画像などのファイル: ${report.objectKeys.length}件`,
    `担当者: 同じメールで対応付け ${report.mappedStaff}人・本番にいない人への参照を外した ${report.unmappedStaff}人`,
  ].join('\n');
}

function copyObjects(keys: string[], dir: string): void {
  let missing = 0;
  for (const [index, key] of keys.entries()) {
    const path = join(dir, `object-${index}`);
    try {
      command('npx', ['wrangler', 'r2', 'object', 'get', `${SOURCE.bucket}/${key}`, `--file=${path}`, '--remote']);
    } catch { missing += 1; continue; }
    command('npx', ['wrangler', 'r2', 'object', 'put', `${TARGET.bucket}/${key}`, `--file=${path}`, '--remote']);
    rmSync(path, { force: true });
  }
  output(`写したファイル: ${keys.length - missing}件・検証に見つからなかったファイル: ${missing}件`);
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

async function main(mode: string): Promise<void> {
  if (!['plan', 'apply'].includes(mode)) throw new Error('mode');
  const accountId = requireValue(process.env.TRANSFER_ACCOUNT_ID);
  if (!/^[0-9a-f-]{36}$/.test(accountId)) throw new Error('account_id');
  const dir = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), 'account-transfer-'));
  try {
    const source = openExport(exportDatabase(SOURCE.database, dir, 'source'));
    const targetSql = exportDatabase(TARGET.database, dir, 'target');
    const target = openExport(targetSql);
    const plan = planTransfer(source, target, { accountId, replaceText: ORIGINS });
    rehearse(() => openExport(targetSql), plan);
    output(`${describe(plan.report)}\n手元の写しで、取り込み・照合・取り消しに成功しました。`);
    if (mode !== 'apply') return;
    copyObjects(plan.report.objectKeys, dir);
    execute(plan.importSql, dir);
    try {
      verifyTransfer(target, openExport(exportDatabase(TARGET.database, dir, 'after')), plan);
    } catch (error) {
      execute(plan.rollbackSql, dir);
      verifyTransfer(target, openExport(exportDatabase(TARGET.database, dir, 'undone')), { ...plan, rows: new Map() });
      output('照合に失敗したため取り込みを取り消し、取り込む前と同じ状態に戻しました。');
      throw error;
    }
    output('本番への取り込みと照合に成功しました。アカウントは停止した状態です。');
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
