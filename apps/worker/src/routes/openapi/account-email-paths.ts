const account = { name: 'accountId', in: 'path', required: true, schema: { type: 'string' } };
const id = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
function operation(summary: string, hasId = false) {
  return {
    tags: ['Chats'],
    summary,
    parameters: hasId ? [account, id] : [account],
    responses: {
      200: { description: '指定した店舗の処理結果' },
      403: { description: '権限がありません' },
      404: { description: '対象が見つかりません' },
    },
  };
}
export const accountEmailPaths = {
  '/api/account-email/{accountId}/connection': {
    get: operation('メールの接続状態を取得。転送先などの設定値は管理者のみ'),
    post: {
      ...operation('店舗の専用アドレスを発行'),
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['mailbox'],
              properties: { mailbox: { type: 'string', format: 'email' } },
            },
          },
        },
      },
    },
    delete: {
      ...operation('転送先を失効し、接続を解除'),
      parameters: [
        account,
        {
          name: 'If-Match',
          in: 'header',
          required: true,
          schema: { type: 'string' },
          description: '確認画面で取得した connectionId',
        },
      ],
    },
  },
  '/api/account-email/{accountId}/connection/login': {
    post: {
      ...operation('店のメールにログインでつなぐ。受信と送信の両方を確かめてから保存する'),
      requestBody: { required: true, content: { 'application/json': { schema: {
        type: 'object',
        required: ['provider', 'address', 'password'],
        properties: {
          provider: { type: 'string', enum: ['gmail', 'domain', 'yahoo'] },
          address: { type: 'string', format: 'email' },
          password: { type: 'string', format: 'password', writeOnly: true },
          imapHost: { type: 'string', description: 'サーバーが見つからない時だけ、smtpHost と一緒に渡す' },
          smtpHost: { type: 'string' },
        },
      } } } },
      responses: {
        200: { description: 'つながった接続の状態。パスワードは返さない' },
        409: { description: 'つないでいるメールが変わりました' },
        422: { description: 'つなげない理由（code）' },
        429: { description: '何度も試したため、しばらくつなげません' },
      },
    },
  },
  '/api/account-email/{accountId}/connection/verify': {
    post: operation('元の店舗窓口に転送確認メールを送信・再送'),
  },
  '/api/account-email/{accountId}/inbox': { get: {
    ...operation('接続中の店舗メールの一覧・検索・件数'),
    parameters: [account, ...['afterAt','afterId'].map(name=>({name,in:'query',schema:{type:'string'},description:'oldestの続き。両方を指定する。'})), { name: 'sort', in: 'query', schema: { type: 'string', enum: ['latest', 'oldest'] }, description: 'latestは未読に関わらず最新順。省略時は未読優先。oldestは未返信を古い順に返す。nextCursorのafterAt・afterIdをそのまま次回へ渡す。' }],
  } },
  '/api/account-email/{accountId}/threads/{id}': { get: operation('店舗メール会話の履歴と添付情報', true) },
  '/api/account-email/{accountId}/threads/{id}/replies': {
    post: {
      ...operation('店のメールから返信を1通送る。同じ requestId は何度送っても1通', true),
      requestBody: { required: true, content: { 'application/json': { schema: {
        type: 'object',
        required: ['text', 'requestId'],
        properties: { text: { type: 'string', maxLength: 10_000 }, requestId: { type: 'string', format: 'uuid' } },
      } } } },
    },
  },
  '/api/account-email/{accountId}/threads/{id}/status': {
    patch: operation('会話の対応状況を版番号つきで更新', true),
  },
  '/api/account-email/{accountId}/threads/{id}/read': {
    post: operation('担当者ごとに店舗メールを既読にする', true),
  },
  '/api/account-email/{accountId}/read-all': { post: operation('担当者ごとに店舗メールをすべて既読にする') },
  '/api/account-email/{accountId}/attachments/{id}': {
    get: {
      ...operation('店舗内の添付をダウンロード', true),
      responses: {
        200: {
          description: '添付ファイル',
          content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
        },
        404: { description: '添付が見つかりません' },
      },
    },
  },
  '/api/account-email/{accountId}/attachments/{id}/view': {
    get: {
      ...operation('写真とPDFの添付を、その場で見る', true),
      responses: {
        200: { description: '写真かPDF', content: { 'image/*': { schema: { type: 'string', format: 'binary' } }, 'application/pdf': { schema: { type: 'string', format: 'binary' } } } },
        404: { description: '添付が見つからない（FILE_NOT_FOUND）か、お店のメールに無い（FILE_GONE）' },
        409: { description: 'お店のメールに入れない（LOGIN_FAILED）' },
        422: { description: '安全を確かめられない（FILE_UNSAFE）' },
        429: { description: '1分に30回まで' },
        503: { description: '取り寄せられない（NOT_FETCHED）' },
      },
    },
  },
};
