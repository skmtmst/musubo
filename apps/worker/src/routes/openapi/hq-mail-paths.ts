const ok = (description: string) => ({
  '200': { description },
  '403': { description: '統括の共有メール権限がない、または閲覧のみで変更不可' },
});

const idParam = [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }];

export const hqMailPaths: Record<string, unknown> = {
  '/api/hq/mail': {
    get: {
      tags: ['HQ Mail'],
      summary: '統括専用の共有メール一覧を取得する',
      responses: ok('共有メール一覧と集計'),
    },
  },
  '/api/hq/mail/counts': {
    get: {
      tags: ['HQ Mail'],
      summary: '統括専用の共有メール件数を取得する',
      responses: ok('状態別および絞り込み件数'),
    },
  },
  '/api/hq/mail/operators': {
    get: {
      tags: ['HQ Mail'],
      summary: '共有メールに割り当て可能な担当者一覧を取得する',
      responses: ok('担当者一覧'),
    },
  },
  '/api/hq/mail/read-all': {
    post: {
      tags: ['HQ Mail'],
      summary: '共有メールをすべて既読にする',
      responses: ok('既読反映結果'),
    },
  },
  '/api/hq/mail/threads/{id}': {
    get: {
      tags: ['HQ Mail'],
      summary: '共有メールのスレッド詳細と本文を取得する',
      parameters: idParam,
      responses: ok('スレッド詳細とメッセージ一覧'),
    },
  },
  '/api/hq/mail/threads/{id}/events': {
    get: {
      tags: ['HQ Mail'],
      summary: '共有メールスレッドの操作履歴を取得する',
      parameters: idParam,
      responses: ok('操作履歴一覧'),
    },
  },
  '/api/hq/mail/threads/{id}/read': {
    post: {
      tags: ['HQ Mail'],
      summary: '共有メールスレッドを既読にする',
      parameters: idParam,
      responses: ok('既読反映結果'),
    },
  },
  '/api/hq/mail/threads/{id}/status': {
    patch: {
      tags: ['HQ Mail'],
      summary: '共有メールスレッドの対応状況を更新する',
      parameters: idParam,
      responses: ok('更新後の対応状況と版'),
    },
  },
  '/api/hq/mail/threads/{id}/assignee': {
    patch: {
      tags: ['HQ Mail'],
      summary: '共有メールスレッドの担当者を更新する',
      parameters: idParam,
      responses: ok('更新後の担当者と版'),
    },
  },
  '/api/hq/mail/threads/{id}/notes': {
    patch: {
      tags: ['HQ Mail'],
      summary: '共有メールスレッドの内部メモを更新する',
      parameters: idParam,
      responses: ok('更新後のメモと版'),
    },
  },
  '/api/hq/mail/threads/{id}/reply': {
    post: {
      tags: ['HQ Mail'],
      summary: '共有メールスレッドへ返信を送信する',
      parameters: idParam,
      responses: ok('送信結果'),
    },
  },
};
