// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { DEFAULT_CUSTOMER_LOOK } from '@line-crm/shared';
import { applyCustomerLook } from './customer-look.js';

afterEach(() => {
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-customer-look');
  document.documentElement.removeAttribute('data-customer-design');
  document.documentElement.removeAttribute('data-liff-theme');
  document.querySelectorAll('#customer-look-style, [data-look-fixture]').forEach(node => node.remove());
});

function renderLegacyBooking() {
  const style = document.createElement('style');
  style.dataset.lookFixture = '';
  const html = readFileSync(join(import.meta.dirname, '../../index.html'), 'utf8');
  style.textContent = readFileSync(join(import.meta.dirname, 'event-booking/styles.css'), 'utf8')
    + (html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '');
  document.head.append(style);
  document.body.innerHTML = '<div class="eb-card"><button class="eb-slot-btn">開催回</button><button class="eb-primary-btn">確認</button></div><div class="booking-header"><h1>予約</h1></div><div class="booking-calendar"><span class="cal-title">日付</span><span class="cal-day selected">9</span><button class="slot-btn available">時刻</button><button class="book-btn">予約</button></div>';
  const css = (selector: string) => getComputedStyle(document.querySelector(selector)!);
  return css;
}

test('イベントと面談もナチュラルの白い面・落ち着いた地・23pxの角丸を使う', () => {
  const css = renderLegacyBooking();
  applyCustomerLook({ ...DEFAULT_CUSTOMER_LOOK, preset: 'natural' });
  expect(css('.eb-card').backgroundColor).toBe('#ffffff');
  for (const selector of ['.eb-card', '.booking-calendar', '.eb-slot-btn', '.slot-btn', '.book-btn']) {
    expect(css(selector).borderRadius).toBe('23px');
  }
  for (const selector of ['.eb-slot-btn', '.slot-btn']) {
    expect(css(selector).backgroundColor).toBe('#e7ecea');
    expect(css(selector).color).toBe('#123d2f');
  }
});

test('夜の型ではイベントと面談の主ボタンの金色の上を濃い文字にする', () => {
  const css = renderLegacyBooking();
  applyCustomerLook({ ...DEFAULT_CUSTOMER_LOOK, preset: 'night' });
  for (const selector of ['.eb-primary-btn', '.book-btn']) {
    expect(css(selector).backgroundColor).toBe('#c9a96a');
    expect(css(selector).color).toBe(document.documentElement.style.getPropertyValue('--customer-on-primary'));
    expect(css(selector).color).not.toBe('#ffffff');
  }
  expect(css('.booking-header h1').color).toBe('#f2f5fa');
  expect(css('.cal-title').color).toBe('#f2f5fa');
  expect(css('.cal-day.selected').backgroundColor).toBe('#c9a96a');
});
