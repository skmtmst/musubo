import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

/*
 * D1 は LIKE / GLOB の模様が50バイト（日本語16文字）を超えると実行時に断る。手元の SQLite には
 * この上限がなく、普通の試験は通ってしまうので、書き方と固定の模様の長さを静的に見張る。
 */
export const D1_PATTERN_LIMIT = 50;

/** 差し込み（`${}`）を含まない、閉じた固定の文字列。 */
const LITERAL = String.raw`'(?:(?!\$\{\})[^'\n]|'')*'(?!')`;
/** 括弧で包んだ物・後ろで連結する物も見る。 */
const FIXED_PATTERN = String.raw`(?:\(\s*)*(${LITERAL})(?!(?:\s*\))*\s*\|\|)`;
const FIXED = new RegExp(String.raw`\b(?:LIKE|GLOB)\b\s*${FIXED_PATTERN}`, 'gi');
/** 右側が固定の文字列だけでない LIKE / GLOB。`?`・列・関数・括弧・連結・差し込み・文の途中で終わる物を含む。 */
const VARIABLE = new RegExp(String.raw`\b(?:LIKE|GLOB)\b(?!\s*${FIXED_PATTERN})`, 'gi');

/** 引用符の中の `--` や `/*` はコメントではないので、引用符ごと読み飛ばす。 */
const withoutSqlComments = (sql: string) => sql
  .replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|\/\*[\s\S]*?\*\/|--[^\n]*/g, (token) => /^['"]/.test(token) ? token : token.replace(/[^\n]/g, ' '));

type SqlText = { line: number; text: string; joinedEndLine: number | null };
const isPlus = (node: ts.Node): node is ts.BinaryExpression => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;

/** TypeScript の中の文字列だけを取り出す。差し込みは `${}` に置き換え、行番号と、`+` でつなぐ式の終わりの行を付ける。 */
function strings(source: string): SqlText[] {
  if (!/\b(?:LIKE|GLOB)\b/i.test(source)) return [];
  const file = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true);
  const lineAt = (position: number) => file.getLineAndCharacterOfPosition(position).line + 1;
  const found: SqlText[] = [];
  const visit = (node: ts.Node) => {
    const text = ts.isStringLiteralLike(node) ? node.text
      : ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map((span) => `\${}${span.literal.text}`).join('')
        : null;
    // 「いいね」の名札などの、like だけの文字列は SQL ではない。
    if (text !== null && text !== 'like') {
      let outer = node;
      while (isPlus(outer.parent)) outer = outer.parent;
      // つなぐ途中の文字列は引用符の対が欠けることがあり、コメントを見分けられないので、そのまま調べる。
      const joined = outer !== node;
      found.push({ line: lineAt(node.getStart(file)), text: joined ? text : withoutSqlComments(text), joinedEndLine: joined ? lineAt(outer.end) : null });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** 変数や連結で模様を作る LIKE / GLOB がある行と、その模様が終わる行。 */
function variablePatterns(source: string): { line: number; endLine: number }[] {
  return strings(source).flatMap(({ line, text, joinedEndLine }) => [...text.matchAll(VARIABLE)].map((match) => {
    const lineOf = (index: number) => line + text.slice(0, index).split('\n').length - 1;
    const rest = text.slice(match.index), next = /\b(?:AND|OR|ORDER|GROUP|HAVING|LIMIT|THEN|ELSE|END|UNION)\b/i.exec(rest);
    const endLine = lineOf(match.index + rest.slice(0, next?.index).trimEnd().length);
    return { line: lineOf(match.index), endLine: next ? endLine : Math.max(endLine, joinedEndLine ?? 0) };
  }));
}
export const variablePatternLines = (source: string): number[] => variablePatterns(source).map(({ line }) => line);

/** 変数の模様がある行が、許した行と数・順・文字のどれかで違えば、その行番号を返す。模様が次の行へ続く時は、終わりの行までを空白1つでつないで照らす。 */
export function mismatchedPatterns(source: string, allowed: string[]): number[] | null {
  const rows = source.split('\n'), patterns = variablePatterns(source);
  const same = patterns.length === allowed.length && patterns.every(({ line, endLine }, index) =>
    rows.slice(line - 1, endLine).map((row) => row.trim()).join(' ') === allowed[index]);
  return same ? null : patterns.map(({ line }) => line);
}

/** SQL の中の、上限を超える固定の模様。 */
export function longFixedPatterns(sql: string): string[] {
  return [...withoutSqlComments(sql).matchAll(FIXED)]
    .map((match) => match[1]!.slice(1, -1).replaceAll("''", "'"))
    .filter((pattern) => Buffer.byteLength(pattern) > D1_PATTERN_LIMIT);
}
export const longFixedPatternsInCode = (source: string) => strings(source).flatMap(({ text }) => longFixedPatterns(text));

export function sqlSourceFiles(root: string): string[] {
  const files: string[] = [];
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { if (!['node_modules', 'dist', 'test-utils'].includes(entry.name)) visit(path); }
      else if (/\.ts$/.test(entry.name) && !/\.(?:test|d)\.ts$/.test(entry.name)) files.push(relative(root, path));
    }
  };
  for (const directory of ['apps/worker/src', 'packages/db/src']) visit(join(root, directory));
  return files.sort();
}

export const readSource = (root: string, file: string) => readFileSync(join(root, file), 'utf8');

/** 許した行と違うファイルと、その行番号。余った許可も出す。 */
export function unexpectedVariablePatterns(root: string, allowed: Record<string, string[]>): Record<string, number[]> {
  const found: Record<string, number[]> = {};
  for (const file of new Set([...sqlSourceFiles(root), ...Object.keys(allowed)])) {
    const lines = mismatchedPatterns(readSource(root, file), allowed[file] ?? []);
    if (lines) found[file] = lines;
  }
  return found;
}

/** 出来上がりの DB を作る SQL から、上限を超える固定の模様を持つ表・索引・トリガー・ビューの名前を集める。 */
export function schemaObjectsWithLongPattern(bootstrapSql: string): string[] {
  return bootstrapSql.split(/^(?=CREATE\s)/im)
    .filter((statement) => longFixedPatterns(statement).length > 0)
    .map((statement) => /^CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|TRIGGER|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)/i.exec(statement)?.[1] ?? statement.slice(0, 60))
    .sort();
}
