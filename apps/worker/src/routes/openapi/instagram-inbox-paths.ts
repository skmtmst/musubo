const account = { name: 'lineAccountId', in: 'query', required: true, schema: { type: 'string' } };
const sender = { name: 'senderId', in: 'path', required: true, schema: { type: 'string' } };
const business = { name: 'instagramId', in: 'query', required: true, schema: { type: 'string' } };
const responses = {
  '200': { description: '指定した店・受信したIGの情報。既読は呼出担当者だけを更新' },
  '400': { description: '入力・カーソル・送信キーが不正' },
  '401': { description: '認証が必要' },
  '403': { description: '受信箱の権限なし、閲覧のみの変更、代理ログインの送信・結果確定' },
  '404': { description: '担当範囲外、または対象が存在しない' },
  '409': { description: '送信結果不明、二重送信、接続・権限・返信期限・版の競合。本文とキーを保持する' },
  '422': { description: 'Metaが明示的に送信を拒否' },
  '502': { description: 'Metaの応答が不明。自動再送しない' },
};
function operation(summary: string, parameters: unknown[], properties?: Record<string, unknown>, required?: string[]) {
  return { tags: ['Instagram'], summary, parameters, responses,
    ...(properties ? { requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties, required } } } } } : {}) };
}
export const instagramInboxPaths = {
  '/api/instagram/inbox': { get: operation('店のInstagram会話を全接続から一覧取得する', [account,
    { name: 'cursor', in: 'query', schema: { type: 'string' } },
    { name: 'q', in: 'query', schema: { type: 'string' } },
    { name: 'unreadOnly', in: 'query', schema: { type: 'boolean' } }]) },
  '/api/instagram/inbox-status': { get: operation('店のInstagram返信権限・接続状態を取得する', [account]) },
  '/api/instagram/conversations/{senderId}': { get: operation('受信したIGと相手の会話・未確定送信を取得する', [account, sender, business]) },
  '/api/instagram/conversations/{senderId}/read': { post: operation('自分のInstagram会話を既読にする', [account, sender, business]) },
  '/api/instagram/conversations/{senderId}/resolve': { post: operation('オーナー・管理者が返信の結果を確認する。未送信の推測で再送を解放しない', [account, sender, business], {
    key: { type: 'string' }, outcome: { enum: ['sent', 'not_sent'] }, reason: { type: 'string', maxLength: 500 },
  }, ['key', 'outcome']) },
  '/api/instagram/messages/{id}/reply': { post: operation('受信したIGから24時間以内の返信を送る', [account,
    { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
    { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } }],
    { text: { type: 'string', minLength: 1, maxLength: 1000 } }, ['text']) },
};
