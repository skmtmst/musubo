// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import DeferredView from './deferred-view.js';
import { preloadView, usePreloadWhenIdle, viewReady } from '../lib/deferred-load.js';

vi.mock('../lib/user-message.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/user-message.js')>();
  return { ...actual, logFailure: vi.fn() };
});
const { logFailure } = await import('../lib/user-message.js');

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });
const Body = ({ name }: { name: string }) => <p>{name}</p>;
type Load = () => Promise<{ default: typeof Body }>;

it('読んでいる間と読めない間は fallback を出し、読み直すと中身に替わって onReady を呼ぶ', async () => {
  const load = vi.fn<Load>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ default: Body });
  const ready = vi.fn();
  render(<DeferredView name="段" load={load} onReady={ready} fallback={<button type="button">戻る</button>}>{(View) => <View name="段の中身" />}</DeferredView>);
  expect(screen.getByRole('status').textContent).toContain('読み込み中');
  expect(screen.getByRole('button', { name: '戻る' })).toBeTruthy();
  await screen.findByRole('alert');
  expect(logFailure).toHaveBeenCalledWith('段', expect.any(Error));
  expect(screen.getByRole('button', { name: '戻る' })).toBeTruthy();
  expect(viewReady(load)).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }));
  await screen.findByText('段の中身');
  expect(screen.queryByRole('button', { name: '戻る' })).toBeNull();
  expect(ready).toHaveBeenCalledTimes(1);
  expect(viewReady(load)).toBe(true);
});

it('先に読んでおいた段は「読み込み中」を挟まずにすぐ出す', async () => {
  const load = vi.fn<Load>().mockResolvedValue({ default: Body });
  await preloadView(load);
  render(<DeferredView name="段" load={load} fallback={<p>読めていない</p>}>{(View) => <View name="段の中身" />}</DeferredView>);
  expect(screen.getByText('段の中身')).toBeTruthy();
  expect(screen.queryByText('読めていない')).toBeNull();
  expect(load).toHaveBeenCalledTimes(1);
});

it('手が空いた時に読んでおき、読めなくても画面は止まらない', async () => {
  vi.useFakeTimers();
  const idle = window.requestIdleCallback;
  // requestIdleCallback の無い端末は少し待ってから読む。
  Object.defineProperty(window, 'requestIdleCallback', { configurable: true, value: undefined });
  const load = vi.fn<Load>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ default: Body });
  function Probe() { usePreloadWhenIdle(load); return <p>画面</p>; }
  try {
    render(<Probe />);
    expect(load).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(load).toHaveBeenCalledTimes(1);
    expect(viewReady(load)).toBe(false);
    expect(screen.getByText('画面')).toBeTruthy();
  } finally {
    Object.defineProperty(window, 'requestIdleCallback', { configurable: true, value: idle });
  }
});
