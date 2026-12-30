export const salonChartPhotoPaths = {
  '/api/friends/{friendId}/salon-chart-photos': {
    post: {
      tags: ['Friends'],
      summary: 'サロンカルテ用の非公開施術写真をアップロードする',
      description: 'ブラウザで直接表示できる JPEG・PNG・WebP（最大10MB）を安全検査したうえで非公開領域へ保存する。お客さま向け画面や公開画像経路からは参照できない。',
      parameters: [
        { name: 'friendId', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'filename', in: 'query', schema: { type: 'string' } },
      ],
      requestBody: {
        required: true,
        content: {
          'image/jpeg': { schema: { type: 'string', format: 'binary' } },
          'image/png': { schema: { type: 'string', format: 'binary' } },
          'image/webp': { schema: { type: 'string', format: 'binary' } },
        },
      },
      responses: {
        '201': { description: '予約・保存された写真のメタデータと検査状態' },
        '400': { description: '空ファイルまたは非対応の画像形式' },
        '401': { description: '未認証' },
        '403': { description: '閲覧のみまたは編集権限なし' },
        '404': { description: '友だちが存在しないか担当店舗の範囲外' },
        '409': { description: '削除処理中・引き継ぎ前の店舗・期限切れ競合' },
        '413': { description: '1ファイル10MBの上限を超過' },
        '422': { description: '署名不一致や危険な構造を検出し拒否' },
        '503': { description: 'ストレージの一時障害により保存未完了' },
      },
    },
  },
  '/api/salon-chart-photos/{photoId}/content': {
    get: {
      tags: ['Friends'],
      summary: '検査済みのサロンカルテ写真を認証・認可付きで取得する',
      description: '友だちの現在の所属店舗スコープ、友だち閲覧権限、カルテの公開範囲（または未添付下書きのアップロード本人）を検査し、private/no-store で画像バイナリを返す。',
      parameters: [
        { name: 'photoId', in: 'path', required: true, schema: { type: 'string' } },
      ],
      responses: {
        '200': { description: '画像バイナリ' },
        '401': { description: '未認証' },
        '403': { description: '限定カルテの閲覧権限なし、または他担当者の未添付下書き' },
        '404': { description: '写真が存在しないか現在の所属店舗の範囲外' },
        '409': { description: 'アップロード中・安全検査中・削除処理中・引き継ぎ前の店舗指定' },
        '410': { description: 'カルテ保管済みまたは写真取り外し済み' },
        '422': { description: '店舗指定の重複または形式不備' },
      },
    },
  },
};
