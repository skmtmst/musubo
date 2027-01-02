const integer = { type: 'integer', minimum: 0 };
const person = {
  type: 'object',
  required: ['key', 'visitCount', 'friend', 'reservations'],
  properties: {
    key: { type: 'string', description: '次の来店の予約ID。行の目印に使う' },
    visitCount: { type: 'integer', nullable: true, description: '次の来店を除く、これまでの来店の数。連絡先がなく確かめられない人は null' },
    friend: {
      type: 'object', nullable: true, description: 'LINEの友だち。友だちでない人・友だちを見る権限がない時は null',
      properties: { id: { type: 'string' }, pictureUrl: { type: 'string', nullable: true } },
    },
    reservations: { type: 'array', items: { type: 'object' }, description: 'これからの予約。近い順。形は予約台帳の予約と同じ' },
  },
};

export const restaurantUpcomingCustomersPaths = {
  '/api/restaurant-test/customers/upcoming': {
    get: {
      summary: 'これからの予約があるお客さま',
      description: '今日からの予約がある人を、次の来店が近い順に1人1行で返す。取り消し・来なかった予約・押さえ・退店済みは含めない。LINEの友だちでない人も含む。予約の閲覧権限が必要で、編集できない人には電話番号を伏せる。',
      parameters: [
        { name: 'account_id', in: 'query', required: true, schema: { type: 'string' } },
        { name: 'storeId', in: 'query', required: true, schema: { type: 'string' } },
        { name: 'period', in: 'query', schema: { type: 'string', enum: ['today', 'week', 'month', 'all'], default: 'all' }, description: '今日・7日・31日・1年先まで' },
        { name: 'q', in: 'query', schema: { type: 'string', maxLength: 100 }, description: '名前・電話番号の一部。電話番号は予約を編集できる人だけ' },
        { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
        { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, maximum: 5000, default: 0 } },
      ],
      responses: {
        '200': { description: '成功', content: { 'application/json': { schema: { type: 'object', properties: {
          success: { type: 'boolean' },
          data: { type: 'object', required: ['items', 'total', 'reservationTotal', 'truncated', 'limit', 'offset'], properties: {
            items: { type: 'array', items: person }, total: integer, reservationTotal: integer, limit: integer, offset: integer,
            truncated: { type: 'boolean', description: '予約が多く、近い順の5000件までで区切った時 true' },
          } },
        } } } } },
        '400': { description: '店舗・期間・検索文字・件数の指定が正しくない' },
        '403': { description: '予約を見る権限がない' },
        '404': { description: '組織または店舗がない' },
      },
    },
  },
};
