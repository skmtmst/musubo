import type { AiScreen } from '../types.js'

const TRIGGERS = ['メッセージを受け取った', 'リンクがクリックされた', 'フォームが送信された', '予約が入った', '友だちが増えた', '購入した', 'タグが付いた', '紹介の成果が承認された'] as const

/** 答えを集める・また来てもらう物。 */
export const COLLECT_SCREENS: readonly AiScreen[] = [
  {
    key: 'form', title: '回答フォーム', purpose: 'アンケートや申し込みのフォームを作る',
    path: '/form-submissions/edit', featureId: 'forms', permissionKey: '/form-submissions',
    fields: [
      { key: 'name', label: 'フォーム名', kind: 'text', max: 100, required: true },
      { key: 'questions', label: '質問', kind: 'list', max: 20, required: true, fields: [
        { key: 'question', label: '質問の文', kind: 'text', max: 200, required: true },
        { key: 'kind', label: '答え方', kind: 'choice', options: ['1行の文字', '長い文字', '1つ選ぶ', 'いくつでも選ぶ'], required: true },
        { key: 'options', label: '選択肢', kind: 'words', max: 20, maxLength: 100 },
      ] },
    ],
    check: (values) => {
      const rows = values.questions as readonly { question: string; kind: string; options?: readonly string[] }[]
      const bad = rows.find((row) => row.kind.includes('選ぶ') && (row.options?.length ?? 0) < 2)
      return bad ? `「${bad.question}」の選択肢を2つ以上渡してください` : null
    },
  },
  {
    key: 'visit_stamp_reward', title: '来店スタンプの特典', purpose: '来店スタンプが何個たまったら、何がもらえるかを足す。特典が2つあれば items を分ける',
    path: '/visit-stamps', featureId: 'visit_stamps', permissionKey: '/visit-stamps',
    fields: [
      { key: 'name', label: '特典の名前', kind: 'text', max: 100, required: true },
      { key: 'stamps', label: '何個で使えるか', kind: 'number', min: 1, max: 1000, required: true },
    ],
  },
  {
    key: 'mileage', title: 'マイルの決めごと', purpose: 'お客さまが何をしたら、何マイルたまるかを決める。選べるきっかけに無い物は作れない',
    path: '/mileage/earning-rules/new', featureId: 'mileage', permissionKey: '/mileage',
    fields: [
      { key: 'name', label: '名前', kind: 'text', max: 100, required: true },
      { key: 'trigger', label: 'きっかけ', kind: 'choice', options: TRIGGERS, required: true },
      { key: 'amount', label: 'マイル', kind: 'number', min: 1, max: 1_000_000, required: true },
    ],
  },
  {
    key: 'event', title: 'イベント予約', purpose: '教室・試飲会・見学会など、日にちと定員のある催しの申し込みを作る',
    path: '/events/new', featureId: 'events', permissionKey: '/events',
    fields: [
      { key: 'name', label: 'イベント名', kind: 'text', max: 255, required: true },
      { key: 'description', label: '説明', kind: 'text', max: 2000 },
      { key: 'venue', label: '場所', kind: 'text', max: 200 },
      { key: 'date', label: '日付', kind: 'date', future: true, required: true },
      { key: 'start', label: '開始', kind: 'time', required: true },
      { key: 'end', label: '終わり', kind: 'time', required: true },
      { key: 'capacity', label: '定員', kind: 'number', min: 1, max: 100_000 },
    ],
    check: (values) => String(values.end) > String(values.start) ? null : '終わりの時刻は、開始より後にしてください',
  },
]
