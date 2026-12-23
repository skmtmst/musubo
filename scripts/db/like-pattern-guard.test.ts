import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  longFixedPatterns, longFixedPatternsInCode, readSource, schemaObjectsWithLongPattern, sqlSourceFiles, variablePatternLines,
} from './like-pattern-guard';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * 模様が50バイトを超えない物と、別の枝で直す物だけを、理由を書いて残す。件数だけだと別の1件に差し替わっても
 * 気づけないので、その行に必ずある文字で照らす。検索語や条件の言葉を入れる物は足さず、text-search.ts の部品を使う。
 */
const BOUNDED: Record<string, { lines: string[]; reason: string }> = {
  'apps/worker/src/features/scenarios/scenario-question-answer.ts': { lines: ["m.scenario_version_step_id LIKE sv.id || ':%'"], reason: '版の ID（36）と :%' },
  'apps/worker/src/features/scenarios/scenario-question.ts': { lines: ['AND content LIKE ?'], reason: '質問の押下 sq:v:<UUID>:%（最大43）' },
  'apps/worker/src/routes/ec-commerce.ts': { lines: ["lower(${expr}) LIKE '%${needle}%'"], reason: '定期便の状態を見分けるコード内の固定の言葉（最大8バイト）' },
  // 安全だから残すのではない。文字の行が無い統括では LIKE が評価されず、確かめないまま削除まで進む。
  // codex/kenta-hq-image-keep-1223 で確かめ方ごと作り直すので、それが入ったらこの行を消す。
  'apps/worker/src/routes/hq-templates.ts': { lines: ['FROM hq_template_versions v,json_tree', 'FROM hq_broadcast_runs r,json_tree'], reason: '画像の URL。別の枝で直す' },
  'apps/worker/src/services/getting-started-first-message.ts': { lines: ['AND key LIKE ? AND json_valid(value)'], reason: '設定キーの固定の接頭辞' },
  'packages/db/src/ops-support-templates.ts': { lines: ['.bind(`${FOLDER_PREFIX}%`)', '.bind(`${TEMPLATE_PREFIX}%`)'], reason: '設定キーの固定の接頭辞' },
  'packages/db/src/webhooks-secrets.ts': { lines: Array<string>(4).fill('secret_encrypted NOT LIKE ?'), reason: '鍵の番号の接頭辞 k<番号>.%' },
};

/** 色の検査が67バイトの GLOB で、色を保存できなかった4つの表。839 は新しい列へ移すだけで古い CHECK を残すので、消せない。 */
const KNOWN_LONG_SCHEMA_PATTERNS = ['friend_add_rule_folders', 'hq_banner_folders', 'hq_broadcast_folders', 'hq_template_folders'];

describe('D1 が断る長い LIKE / GLOB を増やさない', () => {
  it('検索語などの変数を LIKE / GLOB の模様に入れない', () => {
    const files = sqlSourceFiles(ROOT);
    expect(files.length).toBeGreaterThan(500);
    const found = Object.fromEntries(files.flatMap((file) => {
      const source = readSource(ROOT, file), text = source.split('\n');
      const lines = variablePatternLines(source).map((line) => text[line - 1]!.trim());
      const allowed = BOUNDED[file]?.lines ?? [];
      return lines.length === allowed.length && lines.every((line, index) => line.includes(allowed[index]!)) ? [] : [[file, lines]];
    }));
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
    "db.prepare('SELECT 1 FROM t WHERE a Like ?')",
    "db.prepare('SELECT 1 FROM t WHERE a LIKE(?)')",
    "db.prepare('SELECT 1 FROM t WHERE a LIKE ( ?1 )')",
    "db.prepare('select 1 from t where a like lower(?)')",
    "db.prepare('select 1 from t where a like(lower(?))')",
    "db.prepare('select 1 from t where a like b.pattern')",
    "db.prepare('select 1 from t where a like pattern')",
    "db.prepare('select 1 from t where a like :word')",
    "db.prepare('select 1 from t where like(?, a)')",
    "db.prepare('select 1 from t where a Glob(?)')",
    "db.prepare(\"select 1 from t where a like ('%' || ? || '%')\")",
    "db.prepare(\"select 1 from t where a like ('%') || ?\")",
    "db.prepare(\"SELECT 1 FROM t WHERE a LIKE 'it''s' || ?\")",
    "db.prepare('select 1 from t where a like ' + pattern)",
    "db.prepare(`SELECT 1 FROM t WHERE a LIKE '%${word}%'`)",
    "db.prepare(`SELECT 1 FROM t WHERE a LIKE/* 説明 */?`)",
    "app.use('/api/*', x); db.prepare('SELECT 1 FROM t WHERE a LIKE ?'); /** 説明 */",
  ])('赤にする: %s', (source) => expect(variablePatternLines(source)).toHaveLength(1));

  it.each([
    "db.prepare(\"SELECT 1 FROM t WHERE a LIKE 'sq:%' AND b NOT LIKE 'simulation_%'\")",
    "db.prepare(\"select 1 from t where a like('sq:%') and b Like ( 'it''s%' ) and c glob'k*'\")",
    '// LIKE ? は使わない\n/* a LIKE ? */\nconst liked = { like: true, label: "likely" };\nconst reaction = ["like", "いいね"];',
    'db.prepare(`SELECT 1 -- a LIKE ? は使わない\n FROM t`)',
  ])('赤にしない: %s', (source) => expect(variablePatternLines(source)).toEqual([]));

  it('行番号と、バイトで数えた長さを出す', () => {
    expect(variablePatternLines('const a = 1;\ndb.prepare(`SELECT 1\n FROM t\n WHERE a LIKE ?`);')).toEqual([4]);
    expect(longFixedPatterns(`a LIKE '${'あ'.repeat(16)}%%'`)).toEqual([]);
    expect(longFixedPatterns(`a LIKE '${'あ'.repeat(17)}'`)).toHaveLength(1);
    expect(longFixedPatterns(`a like('${'x'.repeat(51)}') AND b Like ( '${'y'.repeat(51)}' )`)).toHaveLength(2);
    expect(longFixedPatterns(`a GLOB '#${'[0-9A-F]'.repeat(7)}'`)).toHaveLength(1);
    expect(schemaObjectsWithLongPattern(`CREATE TABLE ok (a);\nCREATE TRIGGER IF NOT EXISTS bad BEFORE INSERT ON ok WHEN NEW.a GLOB '${'x'.repeat(51)}' BEGIN SELECT 1; END;`)).toEqual(['bad']);
  });
});
