// 実行時の副作用を混ぜず定義だけを置き、ハンドラは各機能の経路に保つ。
export const hqBillingPaths = {
  // ── HQ Billing ─────────────────────────────────────────────────────────
  '/api/hq/billing/summary': {
    get: {
      tags: ['HQ Billing'], summary: '統括の契約状態と選択可能なプランを取得',
      responses: { '200': { description: 'Tenant billing summary and plan entitlements' }, '404': { description: 'Tenant not found' } },
    },
  },
  '/api/hq/billing/payment-failure': {
    get: {
      tags: ['HQ Billing'], summary: '未払い請求の猶予・支払い先、または直近の支払い復旧を取得',
      responses: {
        '200': { description: '未払い請求、直近7日以内の復旧、またはnull。請求先URLはStripeの請求書ドメインに限定する' },
        '403': { description: 'Owner or admin role required' },
        '404': { description: 'Tenant not found' },
      },
    },
  },
  '/api/hq/billing/preview': {
    get: {
      tags: ['HQ Billing'], summary: 'プラン変更の参考額を取得（契約・DBは変更しない）',
      parameters: [
        { name: 'planKey', in: 'query', required: true, schema: { type: 'string', enum: ['light', 'standard', 'pro'] } },
        { name: 'interval', in: 'query', required: true, schema: { type: 'string', enum: ['month', 'year'] } },
      ],
      responses: {
        '200': {
          description: '即時変更を仮定した参考額（Cache-Control: no-store）',
          content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean', const: true }, data: {
            type: 'object',
            required: ['planKey', 'interval', 'afterAmountYen', 'amountDueYen', 'prorationDifferenceYen', 'nextBillingAt', 'estimatedAt', 'isEstimate', 'notice'],
            properties: {
              planKey: { type: 'string', enum: ['light', 'standard', 'pro'] },
              interval: { type: 'string', enum: ['month', 'year'] },
              afterAmountYen: { type: 'integer', description: '変更後の1回あたりの金額（単価×数量）' },
              amountDueYen: { type: 'integer', description: '見積り請求書の請求予定額' },
              prorationDifferenceYen: { type: 'integer', description: '日割りの差額' },
              nextBillingAt: { type: ['string', 'null'], format: 'date-time' },
              estimatedAt: { type: 'string', format: 'date-time' },
              isEstimate: { type: 'boolean', const: true },
              notice: { type: 'string' },
            },
          } } } } },
        },
        '400': { description: 'Invalid plan or interval' },
        '403': { description: 'Owner role required' },
        '404': { description: 'Tenant not found' },
        '409': { description: 'No changeable subscription' },
        '502': { description: 'Stripe price or preview unavailable' },
        '503': { description: 'Stripe or price configuration unavailable' },
      },
    },
  },
  '/api/hq/billing/checkout': {
    post: {
      tags: ['HQ Billing'], summary: 'Stripe Checkoutの申込URLを作成',
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['planKey'], properties: { planKey: { type: 'string', enum: ['light', 'standard', 'pro'] } } } } } },
      responses: { '200': { description: 'Checkout URL' }, '400': { description: 'Invalid plan' }, '403': { description: 'Owner role required' }, '409': { description: 'Already subscribed or billing exempt' }, '503': { description: 'Stripe or price configuration unavailable' } },
    },
  },
  '/api/hq/billing/card-setup': {
    post: {
      tags: ['HQ Billing'], summary: '請求を始めずにStripeのカード登録画面を開く',
      responses: { '200': { description: 'Setup-mode Checkout URL' }, '403': { description: 'Owner or admin role required' }, '404': { description: 'Tenant not found' }, '409': { description: 'Billing exempt' }, '502': { description: 'Stripe API unavailable' }, '503': { description: 'Stripe configuration unavailable' } },
    },
  },
  '/api/hq/billing/card-status': {
    get: {
      tags: ['HQ Billing'], summary: 'カード登録済みかを決済サービスから確認する（カード情報は返さない）',
      responses: { '200': { description: 'Card registration boolean' }, '403': { description: 'Owner or admin role required' }, '404': { description: 'Tenant not found' }, '502': { description: 'Stripe API unavailable' } },
    },
  },
  '/api/hq/billing/card-confirm': {
    post: {
      tags: ['HQ Billing'], summary: '戻り先の登録セッションと決済サービス上の登録完了を照合する',
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['sessionId'], properties: { sessionId: { type: 'string' } } } } } },
      responses: {
        '200': { description: 'Card registration confirmed without returning card details' },
        '400': { description: 'Invalid session ID' },
        '403': { description: 'Owner or admin role required' },
        '409': { description: 'Session does not belong to this tenant or setup is incomplete' },
        '502': { description: 'Payment provider unavailable' },
        '503': { description: 'Payment provider is not configured' },
      },
    },
  },
  '/api/hq/billing/portal': {
    post: {
      tags: ['HQ Billing'], summary: 'StripeカスタマーポータルURLを作成',
      responses: { '200': { description: 'Customer portal URL' }, '403': { description: 'Owner or admin role required' }, '409': { description: 'No active customer' }, '503': { description: 'Admin origin unavailable' } },
    },
  },
  '/api/hq/billing/pay-now': {
    post: {
      tags: ['HQ Billing'], summary: '未払いを登録中のカードで支払う（画面の合計と違えば支払わない）',
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['totalYen'],
        properties: { totalYen: { type: 'integer', minimum: 1, description: '画面に出している今日のお支払いの合計（税込）' } } } } } },
      responses: { '200': { description: 'state: paid, declined, action, checking or changed' }, '400': { description: 'Total is missing or invalid' },
        '403': { description: 'Owner or admin role required' }, '409': { description: 'No unpaid invoice' },
        '502': { description: 'Payment provider unavailable' }, '503': { description: 'Payment provider is not configured' } },
    },
  },
  '/api/hq/billing/invoices': {
    get: {
      tags: ['HQ Billing'], summary: '統括の支払い履歴を取得',
      responses: { '200': { description: 'Up to 12 tenant-scoped invoices' }, '403': { description: 'Owner or admin role required' }, '502': { description: 'Stripe API unavailable' } },
    },
  },
  '/api/hq/billing/webhook': {
    post: {
      tags: ['HQ Billing'], summary: 'Stripe課金イベントを受信', security: [],
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
      responses: { '200': { description: 'Event accepted idempotently' }, '400': { description: 'Invalid signature or payload' }, '413': { description: 'Payload too large' }, '503': { description: 'Webhook secret is not configured' } },
    },
  },
};
