import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const CHANGE_WORD = /変える\s*<\/Button>|(?:confirmLabel|aria-label)=(?:"|\{[^}\n]*['"])[^'"\n]*変える['"]|<Button\b[^>]*>\s*\{[^<{}]*変える[^<{}]*\}\s*<\/Button>|^\s*\{[^<{}\n]*['"][^'"\n]*変える[^'"\n]*['"][^<{}\n]*\}\s*$/m;

function screens(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return screens(file);
    return entry.name.endsWith('.tsx') && !entry.name.includes('.test.') ? [file] : [];
  });
}

it('お客さまの画面のボタンは「変える」ではなく「変更する」と書く', () => {
  const hits = screens(__dirname).filter((file) => CHANGE_WORD.test(fs.readFileSync(file, 'utf8')));
  expect(hits.map((file) => path.relative(__dirname, file))).toEqual([]);
});

it.each([
  '<Button>日時を変える</Button>',
  '<Button onClick={() => open()}>\n  日時を変える\n</Button>',
  'confirmLabel="この時間に変える"',
  "aria-label={target ? 'この内容に変える' : '予約を確定する'}",
  "  {loading ? '読み込んでいます…' : '予約を変える・取り消す'}",
])('見張りが拾う書き方: %s', (source) => expect(CHANGE_WORD.test(source)).toBe(true));
