// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import DeferredSheet from './deferred-sheet.js';
import { preloadView } from '../lib/deferred-load.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const Body = ({ name }: { name: string }) => <p>{name}</p>;

it('読めない時も閉じられ、その場で読み直すと中身が出る', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const load = vi.fn<() => Promise<{ default: typeof Body }>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ default: Body });
  const close = vi.fn();
  render(<DeferredSheet label="案内" load={load} onClose={close}>{(View) => <View name="窓の中身" />}</DeferredSheet>);
  expect(screen.getByRole('status').textContent).toContain('読み込み中');
  await screen.findByRole('alert');
  fireEvent.click(screen.getAllByRole('button', { name: '閉じる' }).at(-1)!);
  expect(close).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }));
  await screen.findByText('窓の中身');
  expect(load).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('先に読んでおいた窓は「読み込み中」を挟まずにすぐ出し、読み直さない', async () => {
  const load = vi.fn<() => Promise<{ default: typeof Body }>>().mockResolvedValue({ default: Body });
  await preloadView(load);
  render(<DeferredSheet label="案内" load={load} onClose={() => {}}>{(View) => <View name="窓の中身" />}</DeferredSheet>);
  expect(screen.getByText('窓の中身')).toBeTruthy();
  expect(screen.queryByRole('status')).toBeNull();
  expect(load).toHaveBeenCalledTimes(1);
});
