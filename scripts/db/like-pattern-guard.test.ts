import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  longFixedPatterns, longFixedPatternsInCode, readSource, schemaObjectsWithLongPattern, sqlSourceFiles, variablePatternLines,
} from './like-pattern-guard';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * 模様が50バイトを超えない物と、超えた時に安全な側で止まる物だけを残す。数はそのファイルの中の件数。
 * 検索語や条件の言葉を入れる物は足さず、packages/db/src/text-search.ts の部品を使う。
 */
const BOUNDED: Record<string, { count: number; reason: string }> = {
  'apps/worker/src/features/scenarios/scenario-question-answer.ts': { count: 1, reason: '版の ID（36）と :%' },
  'apps/worker/src/features/scenarios/scenario-question.ts': { count: 1, reason: '質問の押下 sq:v:<UUID>:%（最大43）' },
  'apps/worker/src/routes/hq-templates.ts': { count: 2, reason: '画像の URL。長いと確認が失敗して画像を残す側に倒れる。消す条件の確かめが足りないので、ここだけ通すと使用中の画像を消す' },
  'apps/worker/src/services/getting-started-first-message.ts': { count: 1, reason: '設定キーの固定の接頭辞' },
  'packages/db/src/ops-support-templates.ts': { count: 2, reason: '設定キーの固定の接頭辞' },
  'packages/db/src/webhooks-secrets.ts': { count: 4, reason: '鍵の番号の接頭辞 k<番号>.%' },
};

/** 色の検査が67バイトの GLOB で、色を保存できなかった4つの表。839 は新しい列へ移すだけで古い CHECK を残すので、消せない。 */
const KNOWN_LONG_SCHEMA_PATTERNS = ['friend_add_rule_folders', 'hq_banner_folders', 'hq_broadcast_folders', 'hq_template_folders'];

describe('D1 が断る長い LIKE / GLOB を増やさない', () => {
  it('検索語などの変数を LIKE / GLOB の模様に入れない', () => {
    const files = sqlSourceFiles(ROOT);
    expect(files.length).toBeGreaterThan(500);
    const found = Object.fromEntries(files
      .map((file) => [file, variablePatternLines(readSource(ROOT, file))] as const)
      .filter(([file, lines]) => lines.length !== (BOUNDED[file]?.count ?? 0)));
    expect(found, 'LIKE ? を足さず、@line-crm/db の text-search の containsText などを使ってください').toEqual({});
  });

  it('コードと出来上がりの DB の固定の模様は50バイトまで', () => {
    const code = sqlSourceFiles(ROOT).filter((file) => longFixedPatternsInCode(readSource(ROOT, file)).length > 0);
    expect(code).toEqual([]);
    const bootstrap = readFileSync(join(ROOT, 'packages/db/bootstrap.sql'), 'utf8');
    expect(schemaObjectsWithLongPattern(bootstrap)).toEqual(KNOWN_LONG_SCHEMA_PATTERNS);
  });
});

describe('見張りの見分け方', () => {
  it.each([
    "db.prepare('SELECT 1 FROM t WHERE a LIKE ?')",
    "db.prepare(`SELECT 1 FROM t WHERE a NOT LIKE ?1 ESCAPE '\\\\'`)",
    "db.prepare(`SELECT 1 FROM t WHERE a LIKE '%' || ? || '%'`)",
    'db.prepare(`SELECT 1 FROM t WHERE a\n LIKE ${pattern}`)',
    "db.prepare('SELECT 1 FROM t WHERE a LIKE ' + pattern)",
    "db.prepare(\"SELECT 1 FROM t WHERE a LIKE '%\" + q + \"%'\")",
    "db.prepare('select 1 from t where a like ?')",
    "db.prepare('SELECT 1 FROM t WHERE a GLOB b.pattern')",
    "app.use('/api/*', x); db.prepare('SELECT 1 FROM t WHERE a LIKE ?'); /** 説明 */",
  ])('赤にする: %s', (source) => expect(variablePatternLines(source)).toHaveLength(1));

  it.each([
    "db.prepare(\"SELECT 1 FROM t WHERE a LIKE 'sq:%' AND b NOT LIKE 'simulation_%'\")",
    '// LIKE ? は使わない\n/* a LIKE ? */\nconst label = "I like tea";',
    'db.prepare(`SELECT 1 -- a LIKE ? は使わない\n FROM t`)',
  ])('赤にしない: %s', (source) => expect(variablePatternLines(source)).toEqual([]));

  it('行番号と、バイトで数えた長さを出す', () => {
    expect(variablePatternLines('const a = 1;\ndb.prepare(`SELECT 1\n FROM t\n WHERE a LIKE ?`);')).toEqual([4]);
    expect(longFixedPatterns(`a LIKE '${'あ'.repeat(16)}%%'`)).toEqual([]);
    expect(longFixedPatterns(`a LIKE '${'あ'.repeat(17)}'`)).toHaveLength(1);
    expect(longFixedPatterns(`a GLOB '#${'[0-9A-F]'.repeat(7)}'`)).toHaveLength(1);
    expect(schemaObjectsWithLongPattern(`CREATE TABLE ok (a);\nCREATE TRIGGER IF NOT EXISTS bad BEFORE INSERT ON ok WHEN NEW.a GLOB '${'x'.repeat(51)}' BEGIN SELECT 1; END;`)).toEqual(['bad']);
  });
});
