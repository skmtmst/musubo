// 実行時の副作用を混ぜず定義だけを置き、ハンドラは各機能の経路に保つ。
export const broadcastsPaths = {
  // ── Broadcasts ───────────────────────────────────────────────────────────
  '/api/broadcast-message-assets/counts': {
    get: {
      tags: ['Broadcasts'],
      summary: '配信素材の種類別件数を取得（タブ件数用・PERF-04）',
      parameters: [
        { name: 'lineAccountId', in: 'query', schema: { type: 'string' } },
      ],
      responses: {
        '200': { description: 'Counts keyed by asset kind' },
        '403': { description: 'LINEアカウントの表示権限なし' },
      },
    },
  },
  '/api/broadcasts': {
    get: { tags: ['Broadcasts'], summary: '配信一覧取得', responses: { '200': { description: 'All broadcasts' } } },
    post: {
      tags: ['Broadcasts'],
      summary: '配信作成',
      requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { title: { type: 'string' }, messageType: { type: 'string' }, messageContent: { type: 'string' }, targetType: { type: 'string' }, targetTagId: { type: 'string' }, accountIds: { type: 'array', items: { type: 'string' } }, dedupPriority: { type: 'array', items: { type: 'string' } }, scheduledAt: { type: 'string' } }, required: ['title', 'messageType', 'messageContent', 'targetType'] } } } },
      responses: { '201': { description: 'Broadcast created' } },
    },
  },
  '/api/broadcasts/{id}': {
    get: {
      tags: ['Broadcasts'],
      summary: '配信詳細取得',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      responses: { '200': { description: 'Broadcast' } },
    },
    put: { tags: ['Broadcasts'], summary: '配信更新', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Updated' } } },
    delete: { tags: ['Broadcasts'], summary: '配信削除', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Deleted' }, '409': { description: '送信中・送信済みは削除不可' } } },
  },
  '/api/broadcasts/{id}/correction': {
    post: {
      tags: ['Broadcasts'],
      summary: '送信済みの配信から訂正用の下書きを作る',
      description: '元の配信は変更せず、宛先を固定した新しい下書きを作ります。この操作では送信しません。同じ元配信と要求キーでの再試行は同じ下書きを返します。',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[-A-Za-z0-9_:]+$' } },
      ],
      responses: {
        '200': { description: '同じ要求キーで作成済みの下書きのbroadcastIdをdataに返す' },
        '201': { description: '訂正用の下書きを作成し、broadcastIdをdataに返す' },
        '400': { description: '要求キーが未指定または形式が不正' },
        '403': { description: '編集権限がない、閲覧のみ、または代理操作中' },
        '404': { description: '対象の配信を確認できない' },
        '409': { description: '訂正対象外の配信、メッセージ数の上限、または別の元配信で同じ要求キーを使用した' },
        '503': { description: '下書きを作成できないため、同じ要求キーで再試行する' },
      },
    },
  },
  '/api/broadcasts/{id}/send': {
    post: {
      tags: ['Broadcasts'],
      summary: '即時配信',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      responses: { '200': { description: 'Sent' } },
    },
  },
  /*
   * 送り始めた配信を止める・続きを送る・失敗した相手だけ送り直す。
   * どれも `expectedVersion`（画面が読み込んだ版）が要る。版が食い違えば
   * 409 で断り、二重の適用を止める。
   */
  '/api/broadcasts/{id}/cancel': {
    post: {
      tags: ['Broadcasts'], summary: '予約した配信を下書きへ戻す',
      description: '予約の読み込み時に取得した expectedVersion の指定を推奨します。版が変わっていれば取消を断り現在の予約を返します。省略時は従来どおり取り消します。',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: { expectedVersion: { type: 'integer', minimum: 1 } } } }, 'application/x-www-form-urlencoded': { schema: { type: 'object', properties: { expectedVersion: { type: 'integer', minimum: 1 } } } } } },
      responses: { '200': { description: '取消して下書きへ戻した' }, '400': { description: '版の形式が不正' }, '404': { description: '対象を確認できない' }, '409': { description: '予約状態または版が変わった。版指定時は現在の配信をdataに返す' } },
    },
  },
  '/api/broadcasts/{id}/stop': {
    post: {
      tags: ['Broadcasts'],
      summary: '送信中の配信を停止',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', properties: { expectedVersion: { type: 'integer' } }, required: ['expectedVersion'] } } },
      },
      responses: {
        '200': { description: '停止した（すでに停止済みの再要求も 200）' },
        '400': { description: 'expectedVersion が無い' },
        '409': { description: '送信中でない／全員配信で止められない／版が食い違う' },
      },
    },
  },
  '/api/broadcasts/{id}/resume': {
    post: {
      tags: ['Broadcasts'],
      summary: '停止した配信の続きを送る',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', properties: { expectedVersion: { type: 'integer' } }, required: ['expectedVersion'] } } },
      },
      responses: {
        '200': { description: '再開した' },
        '400': { description: 'expectedVersion が無い' },
        '409': { description: '停止中でない／版が食い違う' },
      },
    },
  },
  '/api/broadcasts/{id}/retry-scope': {
    get: {
      tags: ['Broadcasts'],
      summary: '失敗分再送の対象範囲・内訳・停止中店舗除外数を取得',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      responses: {
        '200': { description: '再送範囲のスナップショット' },
        '403': { description: '再送権限がない／閲覧のみ／統括配信' },
        '404': { description: '配信が存在しない／担当外' },
        '409': { description: '全員配信または送信前・送信中で再送対象外' },
      },
    },
  },
  '/api/broadcasts/{id}/retry-failed': {
    post: {
      tags: ['Broadcasts'],
      summary: '失敗した相手だけ再送（送達不明は含まない）',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', properties: { expectedVersion: { type: 'integer' } }, required: ['expectedVersion'] } } },
      },
      responses: {
        '202': { description: '再送を受け付けた' },
        '400': { description: 'expectedVersion が無い' },
        '409': { description: '再送できる相手がいない／送信済みでも停止中でもない／版が食い違う' },
        '428': { description: '取り消せない操作の確認を経ていない' },
      },
    },
  },
  '/api/broadcasts/dedup-preview': {
    post: {
      tags: ['Broadcasts'],
      summary: '複数アカ重複除外の事前プレビュー',
      requestBody: {
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                accountIds: { type: 'array', items: { type: 'string' } },
                dedupPriority: { type: 'array', items: { type: 'string' } },
              },
              required: ['accountIds', 'dedupPriority'],
            },
          },
        },
      },
      responses: { '200': { description: 'Preview computed (totalSelected, uniqueRecipients, reduction, perAccount)' } },
    },
  },
  /*
   * 二者承認（m12a / -06 §6）。1,000通以上（機能設定で変更可）の送信は、
   * 送る人とは別の人の承認が要る。自分の依頼は承認できない。
   */
  '/api/broadcasts/approval-config': {
    get: {
      tags: ['Broadcasts'],
      summary: '二者承認の境目と運用者数',
      parameters: [{ name: 'lineAccountId', in: 'query', required: true, schema: { type: 'string' } }],
      responses: { '200': { description: 'threshold, operatorCount, singleOperator' } },
    },
  },
  '/api/broadcasts/approval-threshold': {
    get: {
      tags: ['Broadcasts'],
      summary: '承認が要る通数の境目の取得',
      parameters: [{ name: 'lineAccountId', in: 'query', required: true, schema: { type: 'string' } }],
      responses: { '200': { description: 'threshold' } },
    },
    put: {
      tags: ['Broadcasts'],
      summary: '承認が要る通数の境目の変更（機能設定）',
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', properties: { lineAccountId: { type: 'string' }, threshold: { type: 'integer', minimum: 1, maximum: 1000000 } }, required: ['lineAccountId', 'threshold'] } } },
      },
      responses: { '200': { description: 'threshold を保存した' }, '400': { description: '範囲外の値' } },
    },
  },
  '/api/broadcasts/approvals/candidates': {
    get: {
      tags: ['Broadcasts'],
      summary: '承認を頼める相手の一覧（自分は除く）',
      parameters: [{ name: 'lineAccountId', in: 'query', schema: { type: 'string' } }],
      responses: { '200': { description: '承認できる人の一覧' } },
    },
  },
  '/api/broadcasts/{id}/approval': {
    get: {
      tags: ['Broadcasts'],
      summary: '承認の今の状態と判定',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      responses: { '200': { description: 'approval, gate, viewer' } },
    },
  },
  '/api/broadcasts/{id}/approval-request': {
    post: {
      tags: ['Broadcasts'],
      summary: '承認の依頼（送る人が押す）',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', properties: { approverStaffId: { type: 'string' }, note: { type: 'string' } }, required: ['approverStaffId'] } } },
      },
      responses: { '201': { description: '依頼した' }, '409': { description: '承認が要らない人数／1人運用／依頼中' } },
    },
  },
  '/api/broadcasts/{id}/approval-approve': {
    post: {
      tags: ['Broadcasts'],
      summary: '承認（承認する人が押す）',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: {
          type: 'object',
          properties: { expectedVersion: { type: 'integer', minimum: 1, description: '承認者が内容を確認した配信の版' } },
          required: ['expectedVersion'],
        } } },
      },
      responses: { '200': { description: '承認した（needsSend のときは送信へ進める）' }, '400': { description: '確認した版が未指定、または正の安全な整数でない' }, '403': { description: '権限なし／自分の依頼' }, '409': { description: '確認後に本文・宛先・承認依頼が変わった、または依頼中でない' } },
    },
  },
  '/api/broadcasts/{id}/approval-reject': {
    post: {
      tags: ['Broadcasts'],
      summary: '差し戻し（理由必須）',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'] } } },
      },
      responses: { '200': { description: '差し戻した' }, '400': { description: '理由が無い' } },
    },
  },
  '/api/broadcasts/{id}/approval-cancel': {
    post: {
      tags: ['Broadcasts'],
      summary: '依頼の取り消し（頼んだ人・owner/admin）',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      responses: { '200': { description: '取り消した' }, '409': { description: '依頼中でない' } },
    },
  },
  '/api/broadcasts/{id}/approval-remind': {
    post: {
      tags: ['Broadcasts'],
      summary: 'もう一度知らせる',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      responses: { '200': { description: '知らせ直した' }, '409': { description: '依頼中でない' } },
    },
  },
  '/api/broadcasts/{id}/recipients': {
    get: {
      tags: ['Broadcasts'],
      summary: '宛先ごとの結果の台帳',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'result', in: 'query', schema: { type: 'string', enum: ['all', 'delivered', 'temporary', 'permanent', 'unknown', 'inflight'], default: 'all' } },
        { name: 'cursor', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
        { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
      ],
      responses: { '200': { description: 'rows, summary, pagination（全員配信・旧配信は集約だけ）' }, '400': { description: 'result が正しくない' }, '404': { description: 'Broadcast not found' } },
    },
  },
  '/api/broadcasts/{id}/activity': {
    get: {
      tags: ['Broadcasts'],
      summary: '配信への操作の記録（新しい順）',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'cursor', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
        { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
      ],
      responses: { '200': { description: 'entries, pagination（追記だけ。消せない）' }, '404': { description: 'Broadcast not found' } },
    },
  },
  // ── Coupons ───────────────────────────────────────────────
  '/api/coupons/stats': {
    get: {
      tags: ['Coupons'], summary: 'クーポンごとの配った数・使われた数・公開の停止を取得',
      parameters: [{ name: 'ids', in: 'query', required: true, schema: { type: 'string' }, description: 'クーポンのIDをカンマで区切る（100件まで）' }],
      responses: { '200': { description: 'IDごとの receivedCount（数えられない分は null）・usedCount・stoppedAt。見えないクーポンは含めない' } },
    },
  },
  '/api/coupons/{id}/redemptions': {
    get: {
      tags: ['Coupons'], summary: 'クーポンの使用の履歴を新しい順に取得（20件ずつ）',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } }],
      responses: { '200': { description: 'items と nextOffset' }, '404': { description: 'クーポンが無い、または表示権限なし' } },
    },
  },
  '/api/coupons/{id}/redemptions/{redemptionId}/revoke': {
    post: {
      tags: ['Coupons'], summary: '使用を取り消す（記録は残し、回数を数えるときだけ除く）',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'redemptionId', in: 'path', required: true, schema: { type: 'string' } }],
      responses: { '200': { description: '取り消した使用のIDと、期限が過ぎているか' }, '403': { description: 'オーナー・管理者以外' }, '404': { description: '使用の記録が無い' } },
    },
  },
  '/api/coupons/{id}/stop': {
    post: {
      tags: ['Coupons'], summary: 'クーポンの公開を止める（受け取り済みの人は期限まで使える）',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      responses: { '200': { description: '止めた日時' }, '403': { description: 'オーナー・管理者以外' }, '404': { description: 'クーポンが無い' }, '409': { description: '公開していないクーポン' } },
    },
  },
  '/api/coupons/{id}/resume': {
    post: {
      tags: ['Coupons'], summary: '止めたクーポンの公開を再開する',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      responses: { '200': { description: '再開した' }, '403': { description: 'オーナー・管理者以外' }, '404': { description: 'クーポンが無い' } },
    },
  },
  '/api/liff/coupons': {
    get: {
      tags: ['LIFF'], summary: '本人が受け取ったクーポンの一覧（使える／使用済み・期限切れ）',
      security: [],
      description: '管理APIキーは使わず、店舗のLINE Login IDトークンで個別に本人確認する。',
      parameters: [{ name: 'Authorization', in: 'header', required: true, schema: { type: 'string' }, description: 'Bearer <LINE Login IDトークン>' }],
      responses: { '200': { description: 'usable と past' }, '401': { description: 'LINEの本人確認に失敗' }, '404': { description: '友だちでない、またはブロック中' } },
    },
  },
  '/api/liff/coupons/count': {
    get: {
      tags: ['LIFF'], summary: '本人が今使えるクーポンの枚数',
      security: [],
      description: '管理APIキーは使わず、店舗のLINE Login IDトークンで個別に本人確認する。',
      parameters: [{ name: 'Authorization', in: 'header', required: true, schema: { type: 'string' }, description: 'Bearer <LINE Login IDトークン>' }],
      responses: { '200': { description: 'usable' }, '401': { description: 'LINEの本人確認に失敗' }, '404': { description: '友だちでない、またはブロック中' } },
    },
  },
  '/api/liff/coupons/{id}': {
    get: {
      tags: ['LIFF'], summary: '本人のクーポン1枚の詳細（受け取った時点の内容）',
      security: [],
      description: '管理APIキーは使わず、店舗のLINE Login IDトークンで個別に本人確認する。受け取りの記録が無いときは、公開中・期限内のクーポンに限りカードから開いた人として1行作る。',
      parameters: [{ name: 'Authorization', in: 'header', required: true, schema: { type: 'string' }, description: 'Bearer <LINE Login IDトークン>' }, { name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      responses: { '200': { description: 'クーポンの表示内容と状態' }, '401': { description: 'LINEの本人確認に失敗' }, '404': { description: '受け取れないクーポン' } },
    },
  },
  '/api/liff/coupons/{id}/use': {
    post: {
      tags: ['LIFF'], summary: '本人のクーポンを使用済みにする（再試行は同じ結果）',
      security: [],
      description: '管理APIキーは使わず、店舗のLINE Login IDトークンで個別に本人確認する。',
      parameters: [{ name: 'Authorization', in: 'header', required: true, schema: { type: 'string' }, description: 'Bearer <LINE Login IDトークン>' }, { name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['requestId'], properties: { requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' } } } } } },
      responses: { '200': { description: '使用を記録した結果（同じrequestIdは重複記録しない）' }, '400': { description: '操作の番号が正しくない' }, '401': { description: 'LINEの本人確認に失敗' }, '404': { description: '受け取っていないクーポン' }, '409': { description: '期限・回数などで使えない' } },
    },
  },
};
