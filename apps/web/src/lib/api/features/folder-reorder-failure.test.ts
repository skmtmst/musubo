import { expect, it } from 'vitest';
import { describeFolderFailure } from '../../../components/shared/folder-failure';

it.each([
  [{ status: 409, code: 'VERSION_CONFLICT' }, 'conflict', '読み直して'],
  [{ status: 403 }, 'forbidden', '権限がありません'],
  [{ status: 404 }, 'missing', 'すでに削除されています'],
  [{ status: 400 }, 'missing', '同じ場所'],
  [new TypeError('fetch failed'), 'network', 'つながりません'],
  [{ status: 500, code: 'INTERNAL_SERVER_ERROR' }, 'unknown', '状態 500'],
] as const)('並べ替えの理由を分ける: %j', (error, kind, message) => {
  expect(describeFolderFailure(error, 'reorder')).toMatchObject({ kind, message: expect.stringContaining(message) });
});
it('保存・削除の既存案内を保ち、500では未確認の原因を断定しない', () => {
  expect(describeFolderFailure({ status: 409 }, 'save').kind).toBe('name');
  expect(describeFolderFailure({ status: 409 }, 'delete').kind).toBe('conflict');
  expect(describeFolderFailure({ status: 500 }, 'reorder').message).toBe('フォルダの並び順を保存できませんでした（状態 500）。時間をおいて、もう一度並べ替えてください。続くときは管理者に知らせてください。');
});
