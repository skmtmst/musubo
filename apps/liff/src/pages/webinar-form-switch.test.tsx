// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { WebinarApp } from '../../../worker/src/client/webinar/main.js';

vi.mock('@line/liff', () => ({ default: { isInClient: () => false, closeWindow: vi.fn() } }));
const ctx = { liffId: 'fixture', lineUserId: 'fixture', idToken: 'fixture', apiBase: 'https://example.invalid' };
const card = (id: string, formId: string, atSeconds: number) => ({ id, formId, atSeconds, kind: 'form', title: id, body: null, buttonLabel: '開く', autoOpen: true, url: null });
const definition = (id: string) => ({ id, name: id === 'first' ? '最初のアンケート' : '次のアンケート', description: null, isActive: true, fields: [{ name: 'answer', label: '回答', type: 'text', required: true }] });
const ok = () => new Response(JSON.stringify({ success: true }), { status: 200 });
const submissions: Array<{ form: string; key: string | null; data: Record<string, string> }> = [];
let delayFirst = false;
let releaseFirst: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  submissions.length = 0;
  delayFirst = false;
  releaseFirst = undefined;
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input), ctx.apiBase).pathname;
    if (path === '/api/liff/webinars/fixture') return new Response(JSON.stringify({
      live: true, title: '見本配信', durationSeconds: 3600, sessionStartAt: 1800000000, offsetSeconds: 0,
      playlistUrl: 'https://example.invalid/video.m3u8', cta: null, comments: [], registeredForThisSession: true,
      ctas: [card('card-first', 'first', 1), card('card-second', 'second', 5)],
    }));
    if (path === '/api/liff/config') return new Response(JSON.stringify({ success: true, data: { accountName: '見本店' } }));
    const form = /^\/api\/forms\/(first|second)$/.exec(path);
    if (form) return new Response(JSON.stringify({ success: true, data: definition(form[1]) }));
    const submit = /^\/api\/forms\/(first|second)\/submit$/.exec(path);
    if (submit) {
      submissions.push({ form: submit[1], key: new Headers(init?.headers).get('Idempotency-Key'), data: JSON.parse(String(init?.body)).data });
      if (delayFirst && submit[1] === 'first') return new Promise<Response>(resolve => { releaseFirst = () => { releaseFirst = undefined; resolve(ok()); }; });
      return ok();
    }
    return ok();
  }));
});
afterEach(async () => {
  if (releaseFirst) await act(async () => { releaseFirst?.(); });
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function advance(ms: number) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
async function openFirst() {
  await act(async () => { render(<MemoryRouter><WebinarApp ctx={ctx} slug="fixture" /></MemoryRouter>); });
  await advance(1000);
  expect(screen.getByRole('heading', { name: '最初のアンケート' })).toBeTruthy();
}
function answer(value: string) { fireEvent.change(screen.getByRole('textbox', { name: /回答/ }), { target: { value } }); }
async function send() { await act(async () => { fireEvent.click(screen.getByRole('button', { name: '回答を送信する' })); }); }

it('完了を閉じずに次のフォームが自動表示されても入力と送信状態を持ち越さない', async () => {
  await openFirst(); answer('一つ目'); await send();
  expect(screen.getByText('回答を送信しました')).toBeTruthy();
  await advance(4000);
  expect(screen.getByRole('heading', { name: '次のアンケート' })).toBeTruthy();
  expect((screen.getByRole('textbox', { name: /回答/ }) as HTMLInputElement).value).toBe('');
  answer('二つ目'); await send();
  expect(submissions.map(item => [item.form, item.data])).toEqual([['first', { answer: '一つ目' }], ['second', { answer: '二つ目' }]]);
  expect(submissions[0].key).toBeTruthy();
  expect(submissions[1].key).toBeTruthy();
  expect(submissions[1].key).not.toBe(submissions[0].key);
});

it('前のフォームの送信が遅れて完了しても、自動表示済みの次のフォームを上書きしない', async () => {
  delayFirst = true;
  await openFirst(); answer('送信待ち'); await send();
  expect(submissions).toHaveLength(1);
  await advance(4000);
  expect(screen.getByRole('heading', { name: '次のアンケート' })).toBeTruthy();
  await act(async () => { releaseFirst?.(); });
  expect(screen.queryByRole('heading', { name: '次のアンケート' })).not.toBeNull();
  expect(screen.queryByText('回答を送信しました')).toBeNull();
  answer('二つ目'); await send();
  expect(submissions.map(item => item.form)).toEqual(['first', 'second']);
});

it('送信中に閉じて同じフォームを開き直しても、古い完了で新しい入力を消さない', async () => {
  delayFirst = true;
  await openFirst(); answer('送信待ち'); await send();
  fireEvent.click(screen.getAllByRole('button', { name: '閉じる' }).at(-1)!);
  expect(screen.queryByRole('heading', { name: '最初のアンケート' })).toBeNull();
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: '開く' })[0]); });
  expect(screen.getByRole('heading', { name: '最初のアンケート' })).toBeTruthy();
  answer('開き直した回答');
  await act(async () => { releaseFirst?.(); });
  expect(screen.queryByText('回答を送信しました')).toBeNull();
  expect((screen.getByRole('textbox', { name: /回答/ }) as HTMLInputElement).value).toBe('開き直した回答');
});
