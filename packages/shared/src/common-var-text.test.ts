import { expect, it } from 'vitest';
import { commonVarCustomerText, commonVarRawKey, commonVarRawValue } from './common-var-text.js';

it('はい・いいえと日時は、お客さまが読む言葉にする', () => {
  expect(commonVarCustomerText('boolean', 'true')).toBe('はい');
  expect(commonVarCustomerText('boolean', 'false')).toBe('いいえ');
  expect(commonVarCustomerText('datetime', '2026-09-16T10:00')).toBe('2026年9月16日 10:00');
  expect(commonVarCustomerText('datetime', '2026-12-31T00:05')).toBe('2026年12月31日 00:05');
  expect(commonVarCustomerText('datetime', '2026-01-01T23:59')).toBe('2026年1月1日 23:59');
});

it('形の違う値は落とさず、その文字のまま返す', () => {
  for (const value of ['', ' ', 'TRUE', '1', 'はい', ' true']) expect(commonVarCustomerText('boolean', value)).toBe(value);
  for (const value of ['', '2026-02-30T10:00', '2026-09-16T24:00', '2026-09-16', '2026-09-16T10:00:00Z', '明日']) {
    expect(commonVarCustomerText('datetime', value)).toBe(value);
  }
});

it('ほかの種別は、中身が似ていても変えない', () => {
  for (const type of ['text', 'long_text', 'number', 'url', 'image', 'date', undefined]) {
    for (const value of ['true', '2026-09-16T10:00', '2026-09-16']) expect(commonVarCustomerText(type, value)).toBe(value);
  }
});

it('保存した値は、見せる文字と組になっている時だけ取り出す', () => {
  const raw = commonVarRawKey('open');
  expect(commonVarRawValue({ open: 'はい', [raw]: 'true' }, 'open')).toBe('true');
  expect(commonVarRawValue({ open: '別の値', [raw]: 'true' }, 'open')).toBe('別の値');
  expect(commonVarRawValue({ open: 'true' }, 'open')).toBe('true');
  expect(commonVarRawValue({}, 'open')).toBeUndefined();
  expect(raw).not.toMatch(/^[a-z][a-z0-9_]*$/);
});
