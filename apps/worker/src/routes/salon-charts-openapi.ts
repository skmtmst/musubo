export const salonChartPaths = {
  '/api/friends/{friendId}/salon-charts': {
    get: {
      tags: ['Friends'],
      summary: 'サロンカルテ一覧・毎回の注意・選択中カルテ・担当スタッフ選択肢を取得する',
      description: '友だちの現在の所属店舗を基準に、現在の店舗および引き継ぎ前の店舗の毎回の注意、現役カルテ履歴一覧（既定20件・最大50件、nextCursor によるページ送り、限定記録は権限に応じてマスク）、選択中1件の詳細、担当スタッフ一覧を返す。',
      parameters: [
        { name: 'friendId', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
        { name: 'cursor', in: 'query', schema: { type: 'string' } },
        { name: 'chartId', in: 'query', schema: { type: 'string' } },
        { name: 'bookingId', in: 'query', schema: { type: 'string' } },
      ],
      responses: {
        '200': { description: '毎回の注意、来店履歴ページ、選択中カルテ詳細、担当選択肢、操作権限' },
        '400': { description: 'ページ送り指定の形式不正' },
        '401': { description: '未認証' },
        '403': { description: '友だち閲覧権限なし' },
        '404': { description: '友だちが存在しないか現在の所属店舗の範囲外' },
        '409': { description: '友だちデータ削除処理中または引き継ぎ前の店舗指定' },
        '422': { description: '店舗指定の重複または形式不備' },
      },
    },
    post: {
      tags: ['Friends'],
      summary: '新規の来店カルテを作成する',
      description: 'Idempotency-Key を必須とし、受領台帳・カルテ本体・本人がアップロードした検査済み未添付写真（最大6枚）・単一監査を同一バッチで確定する。',
      parameters: [
        { name: 'friendId', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } },
      ],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['visitDate', 'treatmentSummary'],
              properties: {
                bookingId: { type: ['string', 'null'] },
                staffId: { type: ['string', 'null'] },
                visitDate: { type: 'string' },
                visitTimeLabel: { type: ['string', 'null'] },
                menuSummary: { type: 'string' },
                visibilityScope: { type: 'string', enum: ['all_staff', 'assigned_and_managers'] },
                treatmentSummary: { type: 'string' },
                formulaNote: { type: 'string' },
                nextProposal: { type: 'string' },
                cautionNote: { type: 'string' },
                photos: {
                  type: 'array',
                  maxItems: 6,
                  items: {
                    type: 'object',
                    required: ['id'],
                    properties: {
                      id: { type: 'string' },
                      caption: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      responses: {
        '200': { description: '同一 Idempotency-Key の再送に対する作成済みカルテ応答' },
        '201': { description: '新規作成されたカルテ詳細' },
        '400': { description: 'JSON形式不正または有効な Idempotency-Key の欠落' },
        '401': { description: '未認証' },
        '403': { description: '閲覧のみまたは編集権限なし' },
        '404': { description: '友だちが存在しないか現在の所属店舗の範囲外' },
        '409': { description: '操作キー競合・予約重複・写真添付競合・削除処理中・引き継ぎ前の店舗指定' },
        '422': { description: '入力不備・自己締め出し・未検査または危険な写真の指定' },
      },
    },
  },
  '/api/friends/{friendId}/salon-charts/{chartId}': {
    get: {
      tags: ['Friends'],
      summary: '指定した現役カルテ1件の詳細と添付写真一覧を取得する',
      description: '友だちの現在の所属店舗スコープ、友だち閲覧権限、記録単位の公開範囲を検査し、閲覧監査を1時間集約で記録する。',
      parameters: [
        { name: 'friendId', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'chartId', in: 'path', required: true, schema: { type: 'string' } },
      ],
      responses: {
        '200': { description: 'カルテ詳細と確定添付写真一覧' },
        '401': { description: '未認証' },
        '403': { description: '限定カルテの閲覧権限なし' },
        '404': { description: '友だちまたはカルテが存在しないか現在の所属店舗の範囲外' },
        '409': { description: '友だちデータ削除処理中または引き継ぎ前の店舗指定' },
        '410': { description: 'カルテ保管済み' },
        '422': { description: '店舗指定の重複または形式不備' },
      },
    },
    put: {
      tags: ['Friends'],
      summary: '既存の現役カルテを版付きで更新する',
      description: 'expectedVersion による楽観ロック、写真の維持・追加・切り離し、単一監査を同一バッチで実行する。引き継ぎ前の店舗のカルテ更新は409で拒否し、競合中に限定化された場合は最新本文を返さず403とする。',
      parameters: [
        { name: 'friendId', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'chartId', in: 'path', required: true, schema: { type: 'string' } },
      ],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['expectedVersion', 'visitDate', 'treatmentSummary'],
              properties: {
                expectedVersion: { type: 'integer', minimum: 1 },
                bookingId: { type: ['string', 'null'] },
                staffId: { type: ['string', 'null'] },
                visitDate: { type: 'string' },
                visitTimeLabel: { type: ['string', 'null'] },
                menuSummary: { type: 'string' },
                visibilityScope: { type: 'string', enum: ['all_staff', 'assigned_and_managers'] },
                treatmentSummary: { type: 'string' },
                formulaNote: { type: 'string' },
                nextProposal: { type: 'string' },
                cautionNote: { type: 'string' },
                photos: {
                  type: 'array',
                  maxItems: 6,
                  items: {
                    type: 'object',
                    required: ['id'],
                    properties: {
                      id: { type: 'string' },
                      caption: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      responses: {
        '200': { description: '更新後のカルテ詳細' },
        '400': { description: 'JSON形式不正' },
        '401': { description: '未認証' },
        '403': { description: '閲覧のみ・編集権限なし・または限定カルテの権限外' },
        '404': { description: '友だちまたはカルテが存在しないか現在の所属店舗の範囲外' },
        '409': { description: '版競合・引き継ぎ前の店舗のカルテ・写真添付競合・削除処理中' },
        '410': { description: 'カルテ保管済み' },
        '422': { description: '入力不備・自己締め出し・危険な写真の指定' },
      },
    },
    delete: {
      tags: ['Friends'],
      summary: '誤記カルテを版付きで論理保管し添付写真の実体を消去する',
      description: 'オーナー・管理者・統括運用担当のみ実行可能。R2 写真削除前に版付きで保管進行状態と操作主体を記録し、写真消去完了後に一度だけ保管確定と単一監査を行う。',
      parameters: [
        { name: 'friendId', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'chartId', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'expectedVersion', in: 'query', schema: { type: 'integer', minimum: 1 } },
      ],
      responses: {
        '200': { description: '論理保管の完了または完了済みの再送応答' },
        '400': { description: 'JSON形式不正' },
        '401': { description: '未認証' },
        '403': { description: '一般スタッフまたは閲覧のみによる実行拒否' },
        '404': { description: '友だちまたはカルテが存在しないか現在の所属店舗の範囲外' },
        '409': { description: '版競合・引き継ぎ前の店舗指定・友だちデータ削除処理中' },
        '422': { description: 'expectedVersion または店舗指定の不備' },
        '503': { description: 'ストレージの一時障害により写真消去が未完了（再試行または定期掃除で継続可能）' },
      },
    },
  },
  '/api/friends/{friendId}/salon-chart-note': {
    put: {
      tags: ['Friends'],
      summary: '友だちの現在の所属店舗に対する毎回の注意（固定）を保存する',
      description: '店舗ごとに1枚の固定注意を expectedVersion（初回作成時は0、更新時は現在の lockVersion）付きで保存し、単一監査を同一バッチで記録する。',
      parameters: [
        { name: 'friendId', in: 'path', required: true, schema: { type: 'string' } },
      ],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['cautionNote', 'isAttention', 'expectedVersion'],
              properties: {
                cautionNote: { type: 'string', maxLength: 2000 },
                isAttention: { type: 'boolean' },
                expectedVersion: { type: 'integer', minimum: 0 },
              },
            },
          },
        },
      },
      responses: {
        '200': { description: '保存後の毎回の注意' },
        '400': { description: 'JSON形式不正' },
        '401': { description: '未認証' },
        '403': { description: '閲覧のみまたは編集権限なし' },
        '404': { description: '友だちが存在しないか現在の所属店舗の範囲外' },
        '409': { description: '版競合・引き継ぎ前の店舗指定・削除処理中' },
        '422': { description: '文字数超過または入力形式の不備' },
      },
    },
  },
};
