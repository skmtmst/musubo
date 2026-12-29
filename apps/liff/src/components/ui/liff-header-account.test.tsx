// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import LiffHeader from './liff-header.js';
import { api } from '../../lib/api.js';

const account = vi.hoisted(() => ({ id: 'header-a', inClient: false }));
vi.mock('../../lib/liff-runtime.js',()=>({default:{isInClient:()=>account.inClient,closeWindow:vi.fn()}}));
vi.mock('../../lib/liff-auth.js', () => ({ getLiffId: () => account.id }));
vi.mock('../../lib/api.js', () => ({ api: { liffConfig: vi.fn() } }));
afterEach(cleanup);

it('店の切替直後と遅い応答の後も、前の店名を出さない', async () => {
  let old!: (r: { success: boolean; data: { accountId: string; accountName: string; botBasicId: string } }) => void;
  vi.mocked(api.liffConfig).mockReturnValueOnce(new Promise((r) => { old = r; })).mockResolvedValueOnce({ success: true, data: { accountId: 'b', accountName: '新しい教室', botBasicId: '' } });
  const view = render(<LiffHeader title="ご案内" />);
  account.id = 'header-b';
  view.rerender(<LiffHeader title="ご案内" />);
  expect(await screen.findByText('新しい教室')).toBeTruthy();
  await act(async () => old({ success: true, data: { accountId: 'a', accountName: '前のサロン', botBasicId: '' } }));
  expect(screen.queryByText('前のサロン')).toBeNull();
  account.id = 'header-c';
  vi.mocked(api.liffConfig).mockResolvedValue({ success: true, data: { accountId: 'c', accountName: '次の面談', botBasicId: '' } });
  view.rerender(<LiffHeader title="ご案内" />);
  expect(screen.queryByText('新しい教室')).toBeNull();
  expect(await screen.findByText('次の面談')).toBeTruthy();
});

it('店名を渡した予約画面の題は店名を主とする', async () => {
 render(<LiffHeader storeFirst title="ご予約" storeName="見本食堂" />);
 expect(document.title).toBe('見本食堂 | ご予約');
 expect(screen.getByText('見本食堂')).toBeTruthy();
});

it('LINEの中では閉じる印を重ねず前の段へ戻る操作は残す',()=>{
 account.inClient=true;
 const view=render(<LiffHeader storeFirst title="ご予約" storeName="見本食堂" />);
 expect(screen.queryByRole('button',{name:'閉じる'})).toBeNull();
 view.rerender(<LiffHeader storeFirst title="ご予約" storeName="見本食堂" onBack={()=>{}} backLabel="予約に戻る" />);
 expect(screen.getByRole('button',{name:'予約に戻る'})).toBeTruthy();
 account.inClient=false;
});
