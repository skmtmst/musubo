/** 代理店：運営コンソールの管理と、代理店の画面。 */
const id = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
const json = (schema: Record<string, unknown>) => ({ required: true, content: { 'application/json': { schema: { type: 'object', ...schema } } } });
const text = (maxLength: number) => ({ type: 'string', maxLength });
const pattern = {
  name: { ...text(40), description: '運営だけに見える。同じ名前は作れない' },
  percent: { type: 'number', minimum: 0, maximum: 100, description: '小数は1けたまで' },
  base: { type: 'string', enum: ['basic', 'all'] },
  months: { type: 'integer', minimum: 1, maximum: 60, nullable: true, description: 'null は契約が続く間ずっと' },
  tiers: { type: 'array', maxItems: 4, description: '紹介の数で上げる段。社数も割合も、上の段より大きい順', items: { type: 'object', required: ['from', 'percent'], properties: { from: { type: 'integer', minimum: 2, maximum: 9999 }, percent: { type: 'number', maximum: 100 } } } },
};
const patternFields = ['name', 'percent', 'base', 'months', 'tiers'];
const errors = (...codes: number[]) => Object.fromEntries(codes.map((code) => [String(code), { description: {
  400: 'Validation error', 403: 'Permission required', 404: 'Not found', 409: 'State conflict', 410: 'Expired or used', 429: 'Too many requests', 502: 'Mail delivery failed',
}[code]! }]));
const contact = { name: text(80), contactName: text(60), email: { type: 'string', format: 'email' } };
const info = json({ required: ['name', 'contactName', 'email'], properties: contact });
const patternId = { type: 'string', description: '代理店報酬の id' };
const ops = ['Ops Console'];
const portal = ['Agency'];

export const agencyPaths = {
  '/api/ops/agency-reward-patterns': {
    get: { tags: ops, summary: '代理店報酬の一覧', responses: { '200': { description: 'Reward patterns' }, ...errors(403) } },
    post: { tags: ops, summary: '代理店報酬を作る（最初の1つは標準になる）', requestBody: json({ required: patternFields, properties: { ...pattern, standard: { type: 'boolean' } } }), responses: { '201': { description: 'Created' }, ...errors(400, 403, 409) } },
  },
  '/api/ops/agency-reward-patterns/{id}': { put: { tags: ops, summary: '代理店報酬を変える（使っている代理店がある時は、次の月の入金から）', parameters: [id], requestBody: json({ required: [...patternFields, 'reason'], properties: { ...pattern, reason: text(200) } }), responses: { '200': { description: 'Effective month' }, ...errors(400, 403, 404, 409) } } },
  '/api/ops/agency-reward-patterns/{id}/standard': { put: { tags: ops, summary: '標準の代理店報酬にする', parameters: [id], responses: { '200': { description: 'Updated' }, ...errors(403, 404) } } },
  '/api/ops/agency-reward-patterns/{id}/delete': { post: { tags: ops, summary: '使っていない代理店報酬を削除する', parameters: [id], responses: { '200': { description: 'Deleted' }, ...errors(403, 404, 409) } } },
  '/api/ops/agencies': {
    get: { tags: ops, summary: '代理店の一覧と合計', responses: { '200': { description: 'Agencies' }, ...errors(403) } },
    post: { tags: ops, summary: '代理店を追加し、登録リンクを作って招待する', requestBody: json({ required: ['name', 'contactName', 'email'], properties: { ...contact, patternId } }), responses: { '201': { description: 'Created. mailSent=false は招待メールだけ未送信' }, ...errors(400, 403, 409) } },
  },
  '/api/ops/agencies/{id}': {
    get: { tags: ops, summary: '代理店の詳細・月ごとの報酬・紹介した契約先', parameters: [id], responses: { '200': { description: 'Agency detail' }, ...errors(403, 404) } },
    patch: { tags: ops, summary: '代理店の情報を変える（メールを変えると招待し直す）', parameters: [id], requestBody: info, responses: { '200': { description: 'Updated' }, ...errors(400, 403, 404, 409) } },
  },
  '/api/ops/agencies/{id}/resend-invite': { post: { tags: ops, summary: '招待メールを送り直す', parameters: [id], responses: { '200': { description: 'Sent' }, ...errors(403, 404, 409, 502) } } },
  '/api/ops/agencies/{id}/status': { put: { tags: ops, summary: '代理店を停止・再開する', parameters: [id], requestBody: json({ required: ['status'], properties: { status: { type: 'string', enum: ['active', 'stopped'] } } }), responses: { '200': { description: 'Updated' }, ...errors(400, 403, 404) } } },
  '/api/ops/agencies/{id}/link': { post: { tags: ops, summary: '登録リンクを作り直す', parameters: [id], responses: { '200': { description: 'New link' }, ...errors(403, 404, 409) } } },
  '/api/ops/agencies/{id}/reward': { put: { tags: ops, summary: 'この代理店の代理店報酬を替える（次の月の入金から）', parameters: [id], requestBody: json({ required: ['patternId', 'reason'], properties: { patternId, reason: text(200) } }), responses: { '200': { description: 'Effective month' }, ...errors(400, 403, 404, 409) } } },
  '/api/ops/agencies/{id}/payouts': { post: { tags: ops, summary: '確定した月を支払い済みにする', parameters: [id], requestBody: json({ required: ['month', 'paidOn', 'amount'], properties: { month: { type: 'string', example: '2026-10' }, paidOn: { type: 'string', format: 'date' }, amount: { type: 'integer', description: '画面で見た額。いまの額と違う時は409' } } }), responses: { '201': { description: 'Recorded' }, ...errors(400, 403, 404, 409) } } },
  '/api/ops/agencies/{id}/payouts/{month}/cancel': { post: { tags: ops, summary: '支払い済みを取り消す', parameters: [id, { ...id, name: 'month' }], requestBody: json({ required: ['reason'], properties: { reason: text(200) } }), responses: { '200': { description: 'Cancelled' }, ...errors(400, 403, 404, 409) } } },
  '/api/ops/tenants/{id}/agency': { put: { tags: ops, summary: '契約先の代理店を変える（次の月の入金から）', parameters: [id], requestBody: json({ required: ['agencyId', 'reason'], properties: { agencyId: { type: 'string', nullable: true }, reason: text(200), told: { type: 'boolean', description: '代理店に伝わる内容をお店に話したか。代理店を付ける時は必須' } } }), responses: { '200': { description: 'Effective month' }, ...errors(400, 403, 404, 409) } } },
  '/api/auth/register/agency': { get: { tags: portal, summary: '登録リンクの数字から代理店の名前を返す（公開・回数制限あり）', security: [], parameters: [{ name: 'code', in: 'query', required: true, schema: { type: 'string', pattern: '^\\d{10}$' } }], responses: { '200': { description: 'Agency name' }, ...errors(404, 429) } } },
  '/api/auth/agency-invite/check': { get: { tags: portal, summary: '代理店の招待の状態を確かめる', security: [], parameters: [{ name: 'token', in: 'query', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Invite is usable' }, ...errors(404, 410) } } },
  '/api/auth/agency-invite/accept': { post: { tags: portal, summary: '代理店の招待を受ける', security: [], requestBody: json({ required: ['token'], properties: { token: { type: 'string' }, name: text(60), password: { type: 'string', format: 'password' } } }), responses: { '200': { description: 'Two-factor challenge' }, ...errors(400, 404, 410) } } },
  '/api/agency/me': { get: { tags: portal, summary: 'ログイン中の代理店の担当者', responses: { '200': { description: 'Current user' }, ...errors(403) } } },
  '/api/agency/home': { get: { tags: portal, summary: '本人の代理店の登録リンク・月ごとの報酬・紹介した契約先', responses: { '200': { description: 'Rewards and referrals' }, ...errors(403) } } },
};
