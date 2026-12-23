// 実行時の副作用を混ぜず定義だけを置き、ハンドラは各機能の経路に保つ。
const ok = (description: string) => ({ '200': { description }, '403': { description: 'Tenant HQ authority required' } });
const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };

export const hqMediaPaths = {
  // ── HQ Media ───────────────────────────────────────────────────────────
  '/api/hq/media': {
    get: {
      tags: ['HQ Media'], summary: '統括の登録メディア一覧を取得',
      parameters: [
        { name: 'folder', in: 'query', schema: { type: 'string' } },
        { name: 'kind', in: 'query', schema: { type: 'string', enum: ['image', 'video', 'audio', 'file'] } },
        { name: 'q', in: 'query', schema: { type: 'string' } },
        { name: 'archived', in: 'query', schema: { type: 'string', enum: ['0', '1'] } },
        { name: 'sort', in: 'query', schema: { type: 'string', enum: ['newest', 'oldest', 'name', 'usage'] } },
        { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
        { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } },
      ],
      responses: ok('Tenant-scoped HQ media'),
    },
    post: { tags: ['HQ Media'], summary: '統括の登録メディアに画像を登録', responses: { '201': { description: 'Registered HQ media' }, '400': { description: 'Invalid file' }, '403': { description: 'Tenant HQ authority required' } } },
  },
  '/api/hq/media/quota': {get:{tags:['HQ Media'],summary:'統括の原本・旧版・ゴミ箱・保存途中・公開画像の容量を取得（hq-templatesを除く）',responses:ok('HQ quota; scope=hq-media-library, excludedScopes=[hq-templates]')}},
  '/api/hq/media/trash': {get:{tags:['HQ Media'],summary:'統括のゴミ箱を取得（保管のみ・完全削除は別対応）',responses:ok('HQ media trash')}},
  '/api/hq/media/{id}/content': {get:{tags:['HQ Media'],summary:'統括の権限で原本の見本を読む（アーカイブ・ゴミ箱を含む）',parameters:[idParam],responses:{...ok('Private media bytes'), '404':{description:'Not in tenant'}, '409':{description:'Scan or deletion in progress'}}}},
  '/api/hq/media/{id}/publish': {
    post:{tags:['HQ Media'],summary:'LINE配信用の別画像を明示公開（同じ原本は冪等）',parameters:[idParam],responses:{...ok('Existing publication'), '201':{description:'Published immutable derivative'}, '409':{description:'Quota or reservation conflict'}}},
    delete:{tags:['HQ Media'],summary:'公開を取消済みにする（既発行URL・実体・容量は維持）',parameters:[idParam],responses:{...ok('Withdrawn; existingDeliveryUrlsRemainAvailable=true'), '404':{description:'Not in tenant'}}},
  },
  '/api/hq/media/summary': { get: { tags: ['HQ Media'], summary: '統括の登録メディアの数とフォルダごとの件数を取得', responses: ok('HQ media summary') } },
  '/api/hq/media/folders': {
    get: { tags: ['HQ Media'], summary: '統括の登録メディアのフォルダ一覧を取得', responses: ok('HQ media folders') },
    post: { tags: ['HQ Media'], summary: '統括の登録メディアのフォルダを作る', responses: { '201': { description: 'Created folder' }, '409': { description: 'Folder name taken' }, '403': { description: 'Tenant HQ authority required' } } },
  },
  '/api/hq/media/folders/{id}': {
    patch: { tags: ['HQ Media'], summary: '統括の登録メディアのフォルダ名・色を変える', parameters: [idParam], responses: ok('Updated folder') },
    delete: { tags: ['HQ Media'], summary: '統括の登録メディアのフォルダを削除する（中身は未分類へ）', parameters: [idParam], responses: ok('Deleted folder') },
  },
  '/api/hq/media/{id}': {
    get: { tags: ['HQ Media'], summary: '統括の登録メディアを1件取得', parameters: [idParam], responses: ok('HQ media item') },
    patch: { tags: ['HQ Media'], summary: '統括の登録メディアの名前・フォルダを変える', parameters: [idParam], responses: ok('Updated HQ media') },
    delete: { tags: ['HQ Media'], summary: '統括画像をゴミ箱へ移す（印だけ・実体と容量を維持）', parameters: [idParam], responses: { ...ok('Moved to trash; physical cleanup deferred'), '404': { description: 'Not in tenant' } } },
  },
  '/api/hq/media/{id}/archive': { post: { tags: ['HQ Media'], summary: '統括の登録メディアをアーカイブ', parameters: [idParam], responses: ok('Archived') } },
  '/api/hq/media/{id}/restore': { post: { tags: ['HQ Media'], summary: '統括の登録メディアを一覧へ戻す', parameters: [idParam], responses: ok('Restored') } },
  '/api/hq/media/{id}/deliver': { post: { tags: ['HQ Media'], summary: '統括の登録メディアを店（LINEアカウント）へ配る', parameters: [idParam], responses: { ...ok('Delivered to accounts'), '404': { description: 'Account outside tenant' } } } },
} as const;
