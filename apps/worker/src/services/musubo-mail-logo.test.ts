import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { MAIL_LOGO_ROW, musuboMailShell } from './musubo-mail-layout.js';
import { signupMailHtml } from './signup-mail-design.js';

it('musubo のメールは、どれも公式のロゴの画像を使う', () => {
  expect(MAIL_LOGO_ROW).toMatch(/src="https:\/\/admin\.musubo\.jp\/brand\/musubo-color-188-2x\.png"[^>]*alt="musubo"/);
  readFileSync(new URL('../../../web/public/brand/musubo-color-188-2x.png', import.meta.url));
  expect(musuboMailShell('')).toContain(MAIL_LOGO_ROW);
  expect(signupMailHtml('https://admin.musubo.jp/x', false)).toContain(MAIL_LOGO_ROW);
  // 文字を並べてロゴに見せたメールを、また作らない。
  const folder = new URL('./', import.meta.url);
  const imitations = readdirSync(folder).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && readFileSync(new URL(name, folder), 'utf8').includes('>m</span>'));
  expect(imitations).toEqual([]);
});
