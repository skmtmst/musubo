import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  longFixedPatterns, longFixedPatternsInCode, mismatchedPatterns, readSource, schemaObjectsWithLongPattern, sqlSourceFiles, unexpectedVariablePatterns, variablePatternLines,
} from './like-pattern-guard';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * 模様が50バイトを超えない物と、別の枝で直す物だけを、理由を書いて残す。件数だけだと別の1件に差し替わっても
 * 気づけないので、行の全文で照らす。検索語や条件の言葉を入れる物は足さず、text-search.ts の部品を使う。
 */
const BOUNDED: Record<string, { lines: string[]; reason: string }> = {
  'apps/worker/src/features/scenarios/scenario-question-answer.ts': {
    reason: '版の ID（36）と :%',
    lines: [
      "OR EXISTS(SELECT 1 FROM scenario_versions sv WHERE sv.scenario_id=? AND m.scenario_version_step_id LIKE sv.id || ':%'))",
    ],
  },
  'apps/worker/src/features/scenarios/scenario-question.ts': {
    reason: '質問の押下 sq:v:<UUID>:%（最大43）',
    lines: [
      'AND content LIKE ?',
    ],
  },
  'apps/worker/src/routes/ec-commerce.ts': {
    reason: '定期便の状態を見分けるコード内の固定の言葉（最大8バイト）',
    lines: [
      ".map((needle) => `lower(${expr}) LIKE '%${needle}%'`)",
    ],
  },
  // 安全だから残すのではない。文字の行が無い統括では LIKE が評価されず、確かめないまま削除まで進む。
  // 取り消しで画像を消さなくなれば LIKE ごと無くなり、この行が余って赤になる。その時に除く。
  'apps/worker/src/routes/hq-templates.ts': {
    reason: '画像の URL。別の枝で直す',
    lines: [
      "SELECT 1 FROM hq_template_versions v,json_tree(v.definition_json) j WHERE v.tenant_id=? AND j.type='text' AND (j.value=? OR j.value LIKE ?))",
      "OR EXISTS(SELECT 1 FROM hq_broadcast_runs r,json_tree(r.input_json) j WHERE r.tenant_id=? AND j.type='text' AND (j.value=? OR j.value LIKE ?))`)",
    ],
  },
  'apps/worker/src/services/getting-started-first-message.ts': {
    reason: '設定キーの固定の接頭辞',
    lines: [
      'WHERE line_account_id=? AND key LIKE ? AND json_valid(value) AND json_extract(value, ?) = ?`)',
    ],
  },
  'packages/db/src/ops-support-templates.ts': {
    reason: '設定キーの固定の接頭辞',
    lines: [
      "db.prepare('SELECT value FROM platform_settings WHERE key LIKE ? ORDER BY updated_at ASC').bind(`${FOLDER_PREFIX}%`).all<{ value: string }>(),",
      "db.prepare('SELECT value FROM platform_settings WHERE key LIKE ? ORDER BY updated_at DESC').bind(`${TEMPLATE_PREFIX}%`).all<{ value: string }>(),",
    ],
  },
  'packages/db/src/webhooks-secrets.ts': {
    reason: '鍵の番号の接頭辞 k<番号>.%',
    lines: [
      '? `secret_encrypted IS NOT NULL AND secret_encrypted NOT LIKE ?`',
      ': `line_account_id = ? AND secret_encrypted IS NOT NULL AND secret_encrypted NOT LIKE ?`;',
      '? `secret IS NOT NULL OR (secret_encrypted IS NOT NULL AND secret_encrypted NOT LIKE ?)`',
      ': `line_account_id = ? AND (secret IS NOT NULL OR (secret_encrypted IS NOT NULL AND secret_encrypted NOT LIKE ?))`;',
    ],
  },
};

/** 色の検査が67バイトの GLOB で、色を保存できなかった4つの表。839 は新しい列へ移すだけで古い CHECK を残すので、消せない。 */
const KNOWN_LONG_SCHEMA_PATTERNS = ['friend_add_rule_folders', 'hq_banner_folders', 'hq_broadcast_folders', 'hq_template_folders'];

describe('D1 が断る長い LIKE / GLOB を増やさない', () => {
  it('検索語などの変数を LIKE / GLOB の模様に入れない', () => {
    expect(sqlSourceFiles(ROOT).length).toBeGreaterThan(500);
    const found = unexpectedVariablePatterns(ROOT, Object.fromEntries(Object.entries(BOUNDED).map(([file, { lines }]) => [file, lines])));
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
    "db.prepare(\"SELECT '--' AS marker FROM t WHERE a LIKE ?\")",
    "db.prepare(\"SELECT '/*' AS marker FROM t WHERE a LIKE ? AND b = '*/'\")",
    "db.prepare(\"SELECT 'it''s --' FROM t WHERE a LIKE ?\")",
    "db.prepare(\"x' AND b = '--' AND a LIKE ?\" + rest)",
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

  const allowed = ["db.prepare('SELECT 1 FROM t WHERE a LIKE ?').bind(id);"];
  const statement = (sql: string) => `const x = 1;\ndb.prepare(${sql}).bind(id);`;
  it('許した行と同じ物だけを通す', () => {
    expect(mismatchedPatterns(statement("'SELECT 1 FROM t WHERE a LIKE ?'"), allowed)).toBeNull();
    expect(mismatchedPatterns('const x = 1;', [])).toBeNull();
  });
  it.each([
    ['同じ行で長くする', statement(`"SELECT 1 FROM t WHERE a LIKE ? || '${'x'.repeat(51)}'"`)],
    ['次の行で長くする', "db.prepare(`SELECT 1 FROM t WHERE a LIKE ?\n || ?`).bind(id);"],
    ['別の文字列をつないで長くする', "db.prepare('SELECT 1 FROM t WHERE a LIKE ?'\n + suffix).bind(id);"],
    ['別の列にする', statement("'SELECT 1 FROM t WHERE b LIKE ?'")],
    ['渡す値を変える', "db.prepare('SELECT 1 FROM t WHERE a LIKE ?').bind(word);"],
    ['もう1つ足す', `${statement("'SELECT 1 FROM t WHERE a LIKE ?'")}\n${statement("'SELECT 1 FROM t WHERE a LIKE ?'")}`],
    ['無くなる', 'const x = 1;'],
  ])('許した行を変えると赤にする: %s', (_label, source) => expect(mismatchedPatterns(source, allowed)).not.toBeNull());
  it('続きの行も、許した文字に含める', () => {
    const source = "db.prepare(`SELECT 1 FROM t WHERE a LIKE ?\n || ':%'\n AND b = 1`)";
    expect(mismatchedPatterns(source, ["db.prepare(`SELECT 1 FROM t WHERE a LIKE ? || ':%'"])).toBeNull();
  });

  it('行番号と、バイトで数えた長さを出す', () => {
    expect(variablePatternLines('const a = 1;\ndb.prepare(`SELECT 1\n FROM t\n WHERE a LIKE ?`);')).toEqual([4]);
    expect(longFixedPatterns(`a LIKE '${'あ'.repeat(16)}%%'`)).toEqual([]);
    expect(longFixedPatterns(`a LIKE '${'あ'.repeat(17)}'`)).toHaveLength(1);
    expect(longFixedPatterns(`a like('${'x'.repeat(51)}') AND b Like ( '${'y'.repeat(51)}' )`)).toHaveLength(2);
    expect(longFixedPatterns(`a GLOB '#${'[0-9A-F]'.repeat(7)}'`)).toHaveLength(1);
    expect(schemaObjectsWithLongPattern(`CREATE TABLE ok (a);\nCREATE TRIGGER IF NOT EXISTS bad BEFORE INSERT ON ok WHEN NEW.a GLOB '${'x'.repeat(51)}' BEGIN SELECT 1; END;`)).toEqual(['bad']);
  });
});
