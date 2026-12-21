// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { CustomerStyleContext } from './customer-style-scope.js';
import Done from './done.js';

/** 受け付けました（VU6Xi）の札に、予約した担当を出す。確認の段で見た担当を、完了の後も確かめられるようにする。 */
vi.mock('./online-meeting-card.js', () => ({ default: () => null }));
afterEach(cleanup);
const slot = { date: '2099-10-20', start: '10:00' };
const rows = () => [...screen.getByText('日時').closest('dl')!.querySelectorAll(':scope > div')]
  .map((row) => [row.querySelector('dt')?.textContent ?? '', row.querySelector('dd')?.textContent ?? '']);

it('予約した担当を、予約内容と状態のあいだに出す', () => {
  render(<MemoryRouter><Done menuName="カット" staffName="佐々木" slot={slot} status="requested" /></MemoryRouter>);
  expect(rows().map(([label]) => label)).toEqual(['日時', '予約内容', '担当', '状態']);
  expect(Object.fromEntries(rows()).担当).toBe('佐々木');
  expect(screen.getByText('佐々木').getAttribute('title')).toBe('佐々木');
});

it('教室では担当を「講師」と呼ぶ', () => {
  render(<MemoryRouter><CustomerStyleContext.Provider value="lesson"><Done menuName="ヨガ" staffName="山田" slot={slot} status="confirmed" /></CustomerStyleContext.Provider></MemoryRouter>);
  expect(Object.fromEntries(rows()).講師).toBe('山田');
});

it('担当を1人に決められない予約では、空の担当の行を出さない', () => {
  render(<MemoryRouter><Done menuName="カット" slot={slot} status="confirmed" /></MemoryRouter>);
  expect(rows().map(([label]) => label)).toEqual(['日時', '予約内容', '状態']);
});
