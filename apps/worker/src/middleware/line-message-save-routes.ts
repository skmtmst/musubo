/** 原則 /api/* 全体を検査する。除外は LINE 配信定義を保存しない入口だけ。 */
export const LINE_MESSAGE_BOUNDARY_EXCLUSIONS = [
  { route: '/api/integrations/slack/events', reason: 'Slackの署名付きイベント通知をそのまま受けるため' },
  { route: '/api/integrations/codex-slack/events', reason: 'Codexの署名付き作業報告をそのまま受けるため' },
  { route: '/api/integrations/ai-loop/reports', reason: 'AIループの署名付き報告をそのまま受けるため' },
  { route: '/api/integrations/stripe/webhook', reason: 'Stripeの署名付き通知を専用上限で受けるため' },
  { route: '/api/integrations/eccube/events', reason: 'ECの署名付きイベント通知を受けるため' },
  { route: '/api/integrations/eccube/columns', reason: 'ECの記事連携通知を独自上限で受けるため' },
  { route: '/api/integrations/eccube/coupon-usages', reason: 'ECのクーポン利用通知を独自上限で受けるため' },
  { route: '/api/*/webhook*', reason: '外部サービスの通知は専用の署名検証と容量制限を使うため' },
  { route: '/api/internal/*', reason: '配備などシステム間の通知を受けるため' },
  { route: '/api/meet-callback', reason: 'Meetからの外部コールバックを受けるため' },
  { route: '/api/conversions/ingest/*', reason: '外部のコンバージョン通知を取りこぼさないため' },
  { route: '/api/instagram/webhook', reason: 'Instagramの署名付き通知をそのまま受けるため' },
  { route: '/api/client-errors', reason: '不具合報告には問題のURLを引用するため' },
  { route: '/api/chats/*', reason: '文章内のリンク・相談の引用を扱い、画像は添付キーで送るため' },
  { route: '/api/support/*', reason: '問い合わせの本文と担当者の返信を扱うため' },
  { route: '/api/hq/support/*', reason: '統括への相談本文と添付を扱うため' },
  { route: '/api/ops/support/*', reason: '運営の相談返信・返信ひな形を扱うため' },
  { route: '/api/images', reason: '画像アップロードは独自の10MB上限で読むため' },
  { route: '/api/hq/media', methods: ['POST'], reason: '統括原本のbase64アップロードは独自の10MB上限で読むため' },
  { route: '/api/hq/banners/projects/:id/uploads', methods: ['POST'], reason: 'バナー素材アップロードは独自の10MB上限で読むため' },
  { route: '/api/liff/nen/pets', methods: ['POST'], reason: 'ペット登録に含む写真は独自の1.5MB上限で読むため' },
  { route: '/api/liff/nen/pets/:id/photo', methods: ['POST'], reason: 'ペット写真は独自の1.5MB上限で読むため' },
  { route: '/api/liff/nen/photos', methods: ['POST'], reason: '投稿写真は独自の8MB上限で読むため' },
] as const;

function routeMatches(route: string, path: string): boolean {
  const pattern = route.split('/').map(part => part === '*' ? '.*'
    : part.startsWith(':') ? '[^/]+'
    : part.split('*').map(literal => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')).join('/');
  return new RegExp('^' + pattern + '$').test(path);
}

export function lineMessageBoundaryExclusion(method: string, path: string): string | undefined {
  return LINE_MESSAGE_BOUNDARY_EXCLUSIONS.find(item =>
    (!('methods' in item) || (item.methods as readonly string[]).includes(method))
    && routeMatches(item.route, path))?.reason;
}

/** 将来のAPIも登録なしで保護する。本文の有無・形式はミドルウェアで判断する。 */
export function matchesLineMessageSaveRoute(method: string, path: string): boolean {
  return path.startsWith('/api/') && !lineMessageBoundaryExclusion(method, path);
}
