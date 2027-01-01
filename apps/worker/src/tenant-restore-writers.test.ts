import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';

/*
 * 統括の契約の状態（tenants.plan_status）と musubo の契約の行（musubo_tenant_billing）を書く口の全部。
 * 顧客データを消し終えた統括が契約に戻る時に、消し終えた印（data_purged_at）と削除の予定が残ると、
 * 共有相手の削除でその統括の共有の行が消える。だから契約の状態を書く口は、印を空にするか、新しい統括を作る口に限る。
 * 口が増えたら、ここで一覧と食い違って落ちる。増えた口が印を空にするかを確かめてから一覧に足す。
 */

const ROOT = resolve('../..');
const WRITE = /\b(?:UPDATE|INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO)\s+(tenants|musubo_tenant_billing)\b/i;

/** 文を作る口の数（ファイルごと・表ごと）。契約の状態を書くかと、書く時に印をどう扱うかを添える。 */
const WRITERS: Record<string, { tenants?: number; musubo_tenant_billing?: number; note: string }> = {
  'packages/db/src/auth-email.ts': { tenants: 1, note: '新しい統括を作る（印は無い）' },
  'packages/db/src/company-settings.ts': { tenants: 1, note: '会社の表示名・ロゴだけ' },
  'packages/db/src/musubo-existing-tenant.ts': { tenants: 1, musubo_tenant_billing: 1, note: '新料金へ移す。同じ batch で削除の予定と印を空にする' },
  'packages/db/src/musubo-tenant-billing.ts': { tenants: 1, musubo_tenant_billing: 4, note: '申し込みで新しい統括と契約の行を作り、その行を進める' },
  'packages/db/src/tenant-billing.ts': { tenants: 1, note: '契約の状態の更新。解約以外へ変える時は削除の予定と印を空にする（文は組み立て）' },
  'packages/db/src/tenant-company-contact.ts': { tenants: 1, note: '会社の連絡先だけ' },
  'packages/db/src/tenant-data-retention.ts': { tenants: 5, note: '削除の起点（体験・musubo の終了）・要請・完了印と、会社ID・旧完了印一致の再処理を書く（契約の状態は書かない）' },
  'apps/worker/src/features/restaurant-payment/review-fixture.ts': { tenants: 1, note: '試験用の見本（機能の段だけ）' },
  'apps/worker/src/routes/ops.ts': { tenants: 2, note: '利用の停止・機能の段だけ' },
  'apps/worker/src/routes/restaurant-delivery-intake-sync.harness.ts': { tenants: 2, note: '配達試験の見本。機能の段だけを更新し、新しい別会社を作る。既存の契約状態は書き換えない' },
  'apps/worker/src/routes/staging-qa.ts': { tenants: 2, note: '検証用の統括を作る・しまう' },
  'apps/worker/src/routes/tenants.ts': { tenants: 4, note: '統括を作る・利用の停止・機能の段・名前だけ' },
  'apps/worker/src/services/musubo-billing-webhook.ts': { musubo_tenant_billing: 5, note: '支払いの結果と、未払いの請求が無効になった時の復帰（終了した契約は戻さない）。musubo の契約の行がある統括だけ（申し込みか新料金への移行で印は空）' },
  'apps/worker/src/services/musubo-core-subscription.ts': { musubo_tenant_billing: 2, note: '支払いの番号だけ' },
  'apps/worker/src/services/musubo-final-line-end.ts': { tenants: 1, musubo_tenant_billing: 6, note: '契約の終了と、順番を回すための更新時刻。同じ batch で保存の起点を終了時刻にする' },
  'apps/worker/src/services/musubo-line-resumption-review.ts': { musubo_tenant_billing: 1, note: '再開の申し出の記録だけ' },
  'apps/worker/src/services/musubo-line-resumption.ts': { tenants: 1, musubo_tenant_billing: 2, note: '再開。同じ batch で削除の予定と印を空にする' },
  'apps/worker/src/services/musubo-recurring-prices.ts': { musubo_tenant_billing: 2, note: '次の請求日と更新時刻だけ' },
  'apps/worker/src/services/musubo-suspended-hold.ts': { musubo_tenant_billing: 1, note: '戻った日から始め直した時の、次の請求日だけ' },
  'apps/worker/src/services/musubo-trial-notification.ts': { musubo_tenant_billing: 1, note: '通知を送った時刻だけ' },
  'apps/worker/src/services/style-setup.ts': { tenants: 1, note: '機能の段だけ' },
};

function* sources(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!['node_modules', 'dist', 'test-utils', 'test', '__tests__'].includes(name)) yield* sources(path);
    } else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts')) {
      yield path;
    }
  }
}

interface Statement { file: string; table: string; text: string }

function statements(): Statement[] {
  const found: Statement[] = [];
  for (const base of ['packages/db/src', 'apps/worker/src']) {
    for (const path of sources(join(ROOT, base))) {
      const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
          const text = node.getText(source);
          const match = WRITE.exec(text);
          if (match) {
            found.push({ file: relative(ROOT, path), table: match[1].toLowerCase(), text });
            return;
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  }
  return found;
}

test('契約の状態と musubo の契約の行を書く口は、一覧と同じ数だけある（増えたら印の扱いを確かめて足す）', () => {
  const counted: Record<string, Record<string, number>> = {};
  for (const { file, table } of statements()) {
    counted[file] ??= {};
    counted[file][table] = (counted[file][table] ?? 0) + 1;
  }
  const expected = Object.fromEntries(Object.entries(WRITERS).map(([file, { note: _note, ...tables }]) => [file, tables]));
  expect(counted).toEqual(expected);
}, 120_000);

test('契約の状態を書き換える文は、削除の予定と消し終えた印を空にする。新しい統括を作る文は、既にある統括を書き換えない', () => {
  const problems: string[] = [];
  for (const { file, table, text } of statements()) {
    if (table !== 'tenants') continue;
    const inserts = /\bINSERT\b/i.test(text);
    if (inserts) {
      if (/ON\s+CONFLICT|REPLACE/i.test(text)) problems.push(`${file}: 作る文が既にある統括を書き換える`);
      continue;
    }
    if (!/\bplan_status\s*=\s*'/i.test(text.split(/\bWHERE\b/i)[0] ?? '')) continue;
    for (const column of ['retention_anchor_at', 'purge_requested_at', 'data_purged_at']) {
      if (!new RegExp(`\\b${column}\\s*=\\s*NULL`, 'i').test(text)) problems.push(`${file}: ${column} を空にしない`);
    }
  }
  expect(problems).toEqual([]);
}, 120_000);
