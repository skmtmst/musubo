// @vitest-environment happy-dom
import { afterEach, expect, test } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useUrlStep } from './use-url-step.js';
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });
test('手順を進めても入口のqueryと履歴のstateを保つ', () => {
  window.history.replaceState({ key: 'entry' }, '', '/booking?liffId=app&menu_id=menu');
  const { result } = renderHook(() => useUrlStep<'menu' | 'staff'>('menu'));
  act(() => result.current[1]('staff'));
  expect(new URLSearchParams(window.location.search).get('step')).toBe('staff');
  expect(new URLSearchParams(window.location.search).get('liffId')).toBe('app');
  expect(window.history.state).toEqual({ key: 'entry' });
});
test('端末の戻るで前の手順へ戻る', () => {
  const { result } = renderHook(() => useUrlStep<'menu' | 'staff' | 'confirm'>('menu'));
  act(() => { result.current[1]('staff'); result.current[1]('confirm'); });
  act(() => { window.history.replaceState(null, '', '/booking?step=staff'); window.dispatchEvent(new PopStateEvent('popstate')); });
  expect(result.current[0]).toBe('staff');
});
test('再読込や不正なqueryでは入力を復元せず確定へ進ませない', () => {
  window.history.replaceState(null, '', '/booking?liffId=app&step=confirm');
  const { result } = renderHook(() => useUrlStep('menu'));
  expect(result.current[0]).toBe('menu');
  expect(new URLSearchParams(window.location.search).get('step')).toBe('menu');
  expect(new URLSearchParams(window.location.search).get('liffId')).toBe('app');
});
test('置き換えで移ると履歴を増やさず、戻るで手前の手順へ戻れる', () => {
  window.history.replaceState(null, '', '/restaurant/reserve/tok?liffId=app');
  const { result } = renderHook(() => useUrlStep<'pick' | 'course' | 'confirm'>('pick'));
  act(() => result.current[1]('course'));
  const before = window.history.length;
  act(() => result.current[1]('pick', { replace: true }));
  expect(window.history.length).toBe(before);
  expect(new URLSearchParams(window.location.search).get('step')).toBe('pick');
  expect(result.current[0]).toBe('pick');
});
test('ルーターの移動の種類を渡すと、自分で書いた URL が遅れて届いても今の手順を戻さず、端末の戻る・進む（POP）だけ写す', () => {
  const writes: string[] = [];
  const { result, rerender } = renderHook(({ search, navigationType }: { search: string; navigationType: string }) =>
    useUrlStep<'pick' | 'course' | 'confirm'>('pick', { search, navigationType, write: (query) => writes.push(query.toString()) }), { initialProps: { search: 'token=t', navigationType: 'POP' } });
  act(() => result.current[1]('course'));
  act(() => result.current[1]('confirm'));
  act(() => result.current[1]('course'));
  // 遅れて届いた一つ前の自分の書き込み（step=confirm）では戻さない。
  rerender({ search: 'token=t&step=confirm', navigationType: 'PUSH' });
  expect(result.current[0]).toBe('course');
  // 同じ URL の履歴へ端末の戻る・進む（POP）で移ったときは、移動の種類だけが変わっても写す。
  rerender({ search: 'token=t&step=confirm', navigationType: 'POP' });
  expect(result.current[0]).toBe('confirm');
  // 続く自分の書き込みは写さず、端末の戻る・進むで別の手順の URL へ移ったときは写す。
  rerender({ search: 'token=t&step=course', navigationType: 'PUSH' });
  expect(result.current[0]).toBe('confirm');
  rerender({ search: 'token=t&step=pick', navigationType: 'POP' });
  expect(result.current[0]).toBe('pick');
  expect(writes.at(-1)).toContain('step=course');
});
