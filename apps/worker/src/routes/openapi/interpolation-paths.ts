import { INTERPOLATION_SURFACES } from '@line-crm/shared';

export const interpolationPaths = {
  '/api/interpolation/candidates': {
    get: {
      tags: ['Common Vars'],
      summary: '入力欄・媒体・店舗で使える差し込み候補を取得する',
      description: '入力欄の閲覧権限と対象店舗の所属を確認する。統括の入力欄は組織全体の閲覧権限が必要。候補には定義・見本・使用できない理由を返し、顧客の回答・予約・非公開添付の値は含めない。',
      parameters: [
        { name: 'accountId', in: 'query', required: true, schema: { type: 'string' } },
        { name: 'surface', in: 'query', required: true, schema: { type: 'string', enum: INTERPOLATION_SURFACES } },
        { name: 'media', in: 'query', required: true, schema: { type: 'string', enum: ['line', 'email', 'instagram'] } },
        { name: 'targetAccountIds', in: 'query', style: 'form', explode: true, description: '繰り返して指定する配布先。省略時はaccountId。重複を除き最大100店舗。', schema: { type: 'array', maxItems: 100, items: { type: 'string' } } },
        { name: 'interpolationMappings', in: 'query', description: '統括の差し込み項目と各店の定義・版の対応をJSON配列で指定する。', schema: { type: 'string', maxLength: 64000 } },
      ],
      responses: {
        '200': { description: 'successとdata（accountId・surface・media・targetAccountIds・candidates・capabilities）。候補ごとにtoken・label・category・type・source・example・disabledReason、統括の定義参照ではtargetSupportを返す。' },
        '400': { description: '必須条件・入力欄・媒体・対応表の形式が不正' },
        '401': { description: '認証が必要' },
        '403': { description: '入力欄または統括全体の閲覧権限がない、所属を確認できない' },
        '404': { description: '指定した店舗が存在しない、担当範囲外、または配布先が100店舗を超える' },
        '409': { description: '統括以外の入力欄に別店舗の配布先が指定された（INTERPOLATION_MAPPING_REQUIRED）' },
        '422': { description: '対応する差し込み項目の所属・状態・種類・版が不正' },
      },
    },
  },
};
