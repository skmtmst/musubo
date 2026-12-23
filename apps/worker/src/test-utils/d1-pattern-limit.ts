import type Database from 'better-sqlite3';

/** D1 が受け付ける LIKE / GLOB の模様の上限（バイト）。日本語は1文字3バイト。 */
export const D1_PATTERN_LIMIT = 50;

const literal = (char: string) => char.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

function checked(pattern: unknown): string | null {
  if (pattern === null) return null;
  const text = String(pattern);
  if (Buffer.byteLength(text) > D1_PATTERN_LIMIT) throw new Error('LIKE or GLOB pattern too complex');
  return text;
}

/** SQLite の LIKE と同じ判定。英字だけ大小を区別しない。 */
function like(pattern: unknown, value: unknown, escape?: unknown): number | null {
  const text = checked(pattern);
  if (text === null || value === null) return null;
  const chars = [...text];
  let source = '';
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]!;
    if (escape !== undefined && char === escape) source += literal(chars[++i] ?? '');
    else if (char === '%') source += '[^]*';
    else if (char === '_') source += '[^]';
    else source += /[a-z]/i.test(char) ? `[${char.toLowerCase()}${char.toUpperCase()}]` : literal(char);
  }
  return new RegExp(`^${source}$`, 'u').test(String(value)) ? 1 : 0;
}

/** SQLite の GLOB と同じ判定。大小を区別する。 */
function glob(pattern: unknown, value: unknown): number | null {
  const text = checked(pattern);
  if (text === null || value === null) return null;
  const chars = [...text];
  let source = '';
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]!;
    if (char === '*') source += '[^]*';
    else if (char === '?') source += '[^]';
    else if (char === '[') {
      let set = '';
      if (chars[i + 1] === '^') { set = '^'; i++; }
      if (chars[i + 1] === ']') { set += '\\]'; i++; }
      while (++i < chars.length && chars[i] !== ']') set += '\\[^'.includes(chars[i]!) ? `\\${chars[i]}` : chars[i];
      source += `[${set}]`;
    } else source += literal(char);
  }
  return new RegExp(`^${source}$`, 'u').test(String(value)) ? 1 : 0;
}

/**
 * better-sqlite3 に D1 と同じ上限を付ける。上限のない手元の SQLite では、本番だけで落ちる
 * 長い模様を試験で見つけられないため。長さの見張り用の近似で、NUL 文字・壊れた ESCAPE・
 * 閉じていない `[` や逆順の範囲の判定は D1 と違う。引数の数ごとに登録しないと SQLite は元の関数を使い続ける。
 */
export function limitD1Patterns(raw: Database.Database): void {
  raw.function('like', { deterministic: true }, (pattern: unknown, value: unknown) => like(pattern, value));
  raw.function('like', { deterministic: true }, (pattern: unknown, value: unknown, escape: unknown) => like(pattern, value, escape));
  raw.function('glob', { deterministic: true }, (pattern: unknown, value: unknown) => glob(pattern, value));
}
