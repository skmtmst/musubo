import type { AiField, AiScreen, AiValues } from '../types.js'

const BODY_NOTE = 'お客さまに届く文。事実（値段・日時・特典）はお店の人に聞いた通りに書く'
const text = (key: string, label: string, required = true): AiField => ({ key, label, kind: 'text', max: 5000, multiline: true, required, note: BODY_NOTE })

const FOLLOWUPS = ['予約したとき', '前日の確認', '当日の来店前', '来店後のお礼', '口コミのお願い', 'キャンセル待ちの案内', '誕生日前のご案内'] as const

function broadcastProblem(values: AiValues): string | null {
  if (values.target === 'タグで絞り込む' && !values.tag) return 'タグで絞り込む時は、タグの名前が要ります'
  if (values.timing === '日時を指定して予約' && !values.at) return '日時を指定する時は、送る日時が要ります'
  return null
}

/** お客さまへ届ける物。送る・公開するのは、いつも画面で人が押す。 */
export const DELIVERY_SCREENS: readonly AiScreen[] = [
  {
    key: 'broadcast', title: '一斉配信', purpose: '友だちへ LINE を一度に送る準備をする。送るボタンはお店の人が押す',
    path: '/broadcasts/new', featureId: 'broadcasts', permissionKey: '/broadcasts',
    fields: [
      { key: 'title', label: '配信名（お客さまには見えない）', kind: 'text', max: 60, required: true },
      { key: 'memo', label: '社内メモ', kind: 'text', max: 500 },
      { key: 'target', label: 'だれに送るか', kind: 'choice', options: ['友だち全員', 'タグで絞り込む'], note: '聞いていなければ渡さない' },
      { key: 'tag', label: '送る相手のタグ', kind: 'source', source: 'tags' },
      text('body', '本文', false),
      { key: 'timing', label: 'いつ送るか', kind: 'choice', options: ['今すぐ配信', '日時を指定して予約'], note: '聞いていなければ渡さない' },
      { key: 'at', label: '送る日時', kind: 'datetime', future: true },
    ],
    check: broadcastProblem,
  },
  {
    key: 'scenario', title: 'シナリオ配信', purpose: '友だち追加や来店のあと、日を分けて順番に届く LINE を作る',
    path: '/scenarios/new', featureId: 'scenarios', permissionKey: '/scenarios',
    fields: [
      { key: 'name', label: 'シナリオ名', kind: 'text', max: 60, required: true },
      { key: 'mode', label: '配信方式', kind: 'choice', options: ['時刻で指定', '経過時間で指定'], note: '決まった時刻に送るなら「時刻で指定」' },
      { key: 'time', label: '1通目の時刻', kind: 'time', note: '時刻で指定の時だけ' },
      text('body', '1通目の本文', false),
    ],
  },
  {
    key: 'reminder', title: 'リマインダ', purpose: '予約の前日や当日などに、自動で届くお知らせを作る',
    path: '/reminders/new', featureId: 'reminders', permissionKey: '/reminders',
    fields: [
      { key: 'name', label: 'リマインダ名', kind: 'text', max: 60, required: true },
      { key: 'memo', label: '社内メモ', kind: 'text', max: 500 },
      { key: 'basis', label: '基準の日', kind: 'choice', options: ['予約日時', 'イベントの予約日時'], required: true },
      { key: 'days', label: '基準の日の何日前か', kind: 'number', min: 0, max: 365 },
      { key: 'time', label: '送る時刻', kind: 'time' },
      text('body', '1通目の本文', false),
    ],
  },
  {
    key: 'auto_reply', title: '自動応答', purpose: 'お客さまのメッセージに決めた言葉が入っていたら、自動で返事をする',
    path: '/auto-replies/edit', featureId: 'auto_replies', permissionKey: '/auto-replies',
    fields: [
      { key: 'name', label: 'ルール名（お客さまには見えない）', kind: 'text', max: 60, required: true },
      { key: 'memo', label: '社内メモ', kind: 'text', max: 500 },
      { key: 'keywords', label: '反応する言葉', kind: 'words', max: 20, maxLength: 200, required: true },
      { key: 'match', label: '言葉の合い方', kind: 'choice', options: ['部分一致（含む）', '完全一致'] },
      text('body', '返す文'),
    ],
  },
  {
    key: 'friend_add', title: '友だち追加の案内', purpose: '友だち追加した人へ、すぐ届く挨拶を作る',
    path: '/inflow-links/common/rules?view=new', featureId: 'friend_add_routing', permissionKey: '/friend-add-settings',
    fields: [
      { key: 'name', label: '設定名（お客さまには見えない）', kind: 'text', max: 60, required: true },
      { key: 'kind', label: 'だれへの案内か', kind: 'choice', options: ['はじめて友だち追加した人', '以前からの友だち・ブロック解除した人'], required: true },
      text('body', '最初に届く文'),
    ],
  },
  {
    key: 'visit_followup', title: '来店フォローの文', purpose: '飲食店の予約のあと自動で届く文（前日の確認・来店のお礼など）に書き足す、または書き直す。今の文は見えないので、足すだけなら「終わりに足す」にする',
    path: '/restaurant-test/line-followup', featureId: 'restaurant_test', permissionKey: '/restaurant-test/line-followup', store: 'restaurant',
    fields: [
      { key: 'which', label: 'どの案内か', kind: 'choice', options: FOLLOWUPS, required: true },
      { key: 'how', label: '入れ方', kind: 'choice', options: ['終わりに足す', '全部書き直す'], required: true },
      text('body', '文'),
    ],
  },
  {
    key: 'coupon', title: 'クーポン', purpose: '割引やサービスのクーポンを作る。画像はお店の人が選ぶ',
    path: '/coupons/edit', featureId: 'templates', permissionKey: '/templates',
    fields: [
      { key: 'name', label: 'クーポン名', kind: 'text', max: 60, required: true },
      { key: 'type', label: '割引の種類', kind: 'choice', options: ['円引き', '%引き', '設定なし'], required: true },
      { key: 'amount', label: 'いくら（何%）引くか', kind: 'number', min: 1, max: 9_999_999 },
      { key: 'conditions', label: '利用条件', kind: 'text', max: 60 },
      { key: 'description', label: '使うときの説明', kind: 'text', max: 500, multiline: true },
    ],
    check: (values) => {
      if (values.type !== '設定なし' && values.amount === undefined) return 'いくら（何%）引くかが足りません。お店の人に聞いてください'
      return values.type === '%引き' && Number(values.amount) > 100 ? '%引きは100までです' : null
    },
  },
]
