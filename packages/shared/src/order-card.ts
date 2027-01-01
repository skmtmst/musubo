/**
 * ネットショップの注文のお知らせ（LINE のカード）。送る物と管理画面の見本が、どちらもこれを使う。
 * 色はお客さまの画面（apps/liff/src/tokens.css の --color-liff-*）と同じ値。
 */
const COLOR = { ink: '#1D1D1F', sub: '#5F6670', line: '#E6E9ED', main: '#03873A' } as const;
const BADGE = {
  done: { color: '#0A7A3E', backgroundColor: '#E8F8EE' },
  wait: { color: '#B26B00', backgroundColor: '#FFF6E5' },
  neutral: { color: COLOR.sub, backgroundColor: '#F1F3F5' },
} as const;

export interface OrderCardInput {
  shopName?: string | null;
  badge?: { text: string; tone: keyof typeof BADGE } | null;
  title: string;
  introText?: string | null;
  rows: ReadonlyArray<readonly [label: string, value: string]>;
  /** 行のすぐ下に置く案内。 */
  note?: string | null;
  outroText?: string | null;
  button?: { label: string; url: string } | null;
  imageUrl?: string | null;
  test?: boolean;
}

/** 出来事ごとの状態の札。 */
export function orderCardBadge(eventType: string, awaitingPayment = false): OrderCardInput['badge'] {
  if (awaitingPayment) return { text: 'お支払い待ち', tone: 'wait' };
  const badges: Record<string, OrderCardInput['badge']> = {
    'ec.order.confirmed': { text: 'ご注文', tone: 'done' },
    'ec.order.bank_transfer_reminder': { text: 'お支払い待ち', tone: 'wait' },
    'ec.order.payment_received': { text: 'お支払い済み', tone: 'done' },
    'ec.order.shipped': { text: '発送済み', tone: 'done' },
    'ec.order.cancelled': { text: 'キャンセル', tone: 'neutral' },
    'ec.order.refunded': { text: '返金済み', tone: 'neutral' },
    'ec.subscription.payment_failed': { text: '確認が必要', tone: 'wait' },
  };
  return badges[eventType] ?? null;
}

const text = (value: string, extra: Record<string, unknown> = {}) => ({ type: 'text', text: value, wrap: true, color: COLOR.ink, ...extra });
const note = (value?: string | null) => value?.trim() ? [text(value.trim(), { size: 'sm', color: COLOR.sub })] : [];

function row([label, value]: readonly [string, string]) {
  const total = label === '合計';
  return {
    type: 'box', layout: 'horizontal', spacing: 'md',
    contents: [
      text(label, { size: 'sm', color: COLOR.sub, flex: 3 }),
      text(value, { size: total ? 'md' : 'sm', flex: 7, ...(total ? { weight: 'bold' } : {}) }),
    ],
  };
}

export function orderCardBubble(input: OrderCardInput): Record<string, unknown> {
  const badges = [input.badge, input.test ? { text: 'TEST', tone: 'neutral' as const } : null].filter((item) => item != null);
  return {
    type: 'bubble',
    ...(input.imageUrl ? { hero: { type: 'image', url: input.imageUrl, size: 'full', aspectRatio: '20:9', aspectMode: 'cover' } } : {}),
    body: {
      type: 'box', layout: 'vertical', spacing: 'md',
      contents: [
        ...(input.shopName?.trim() ? [text(input.shopName.trim(), { size: 'xs', color: COLOR.sub })] : []),
        ...(badges.length ? [{
          type: 'box', layout: 'horizontal', spacing: 'sm',
          contents: badges.map((item) => ({
            type: 'box', layout: 'vertical', flex: 0, cornerRadius: '4px', paddingStart: '8px', paddingEnd: '8px', paddingTop: '3px', paddingBottom: '3px',
            backgroundColor: BADGE[item.tone].backgroundColor,
            contents: [text(item.text, { size: 'xs', weight: 'bold', color: BADGE[item.tone].color, wrap: false })],
          })),
        }] : []),
        text(input.title, { size: 'lg', weight: 'bold' }),
        ...note(input.introText),
        ...(input.rows.length ? [{ type: 'separator', color: COLOR.line }, { type: 'box', layout: 'vertical', spacing: 'sm', contents: input.rows.map(row) }] : []),
        ...note(input.note),
        ...note(input.outroText),
      ],
    },
    ...(input.button ? {
      footer: {
        type: 'box', layout: 'vertical',
        contents: [{ type: 'button', style: 'primary', color: COLOR.main, action: { type: 'uri', label: input.button.label.slice(0, 20), uri: input.button.url } }],
      },
    } : {}),
  };
}
