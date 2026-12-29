import type { AiScreen, AiValues } from '../types.js'

export const WEEKDAYS = ['月曜日', '火曜日', '水曜日', '木曜日', '金曜日', '土曜日', '日曜日'] as const

const after = (start: unknown, end: unknown): boolean => typeof start === 'string' && typeof end === 'string' && end > start

function shiftProblem(values: AiValues): string | null {
  const rows = values.days as readonly AiValues[]
  const bad = rows.find((row) => !after(row.start, row.end))
  if (bad) return `${String(bad.weekday)}の終わりの時刻は、始まりより後にしてください`
  const crowded = WEEKDAYS.find((day) => rows.filter((row) => row.weekday === day).length > 3)
  return crowded ? `${crowded}の時間帯は3つまでです` : null
}

/** お店の土台（席・休み・在庫・メニュー・スタッフ）。 */
export const STORE_SCREENS: readonly AiScreen[] = [
  {
    key: 'tables', title: '席・卓を作る', purpose: '飲食店の席や卓を足す。同じ形の卓はまとめて作れる。形や人数が違う卓は items を分ける',
    path: '/restaurant-test/tables', featureId: 'restaurant_test', permissionKey: '/restaurant-test/tables', store: 'restaurant',
    fields: [
      { key: 'code', label: '卓番', kind: 'text', max: 20, required: true, note: '使っていない番号。まとめて作る時は数字だけにすると 11→12→13 と続く' },
      { key: 'name', label: '表示名', kind: 'text', max: 40, required: true, note: '例：2名席1' },
      { key: 'min', label: '最小人数', kind: 'number', min: 1, max: 100, required: true },
      { key: 'max', label: '最大人数', kind: 'number', min: 1, max: 100, required: true },
      { key: 'floor', label: '階・エリア', kind: 'source', source: 'restaurantFloors' },
      { key: 'seat', label: '席タイプ', kind: 'choice', options: ['テーブル', 'カウンター', '掘りごたつ', '座敷'] },
      { key: 'shape', label: '卓の形', kind: 'choice', options: ['四角', '丸', '長方形'], note: 'カウンターの時は渡さない' },
      { key: 'count', label: '作成する数', kind: 'number', min: 1, max: 100 },
    ],
    check: (values) => Number(values.max) < Number(values.min) ? '最大人数は、最小人数以上にしてください' : null,
  },
  {
    key: 'hours', title: '臨時の休み・営業時間', purpose: 'いつもと違う日の休みや営業時間を決める。毎週の営業時間は変えられない',
    path: '/settings/google-hours', featureId: 'restaurant_test', permissionKey: '/restaurant-test/inventory', store: 'restaurant',
    fields: [
      { key: 'dates', label: '日付', kind: 'dates', max: 31, future: true, required: true },
      { key: 'mode', label: 'その日の扱い', kind: 'choice', options: ['休業する', '営業時間を変える'], required: true },
      { key: 'open', label: '開店', kind: 'time' },
      { key: 'close', label: '閉店', kind: 'time' },
    ],
    check: (values) => values.mode === '営業時間を変える' && !(values.open && values.close) ? '営業時間を変える時は、開店と閉店の時刻が要ります' : null,
  },
  {
    key: 'inventory', title: '予約枠・休業日（1日の席の配分）', purpose: 'ある1日について、LINE・予約サイト・当日のお客さまに回す席数を変える',
    path: '/restaurant-test/inventory', featureId: 'restaurant_test', permissionKey: '/restaurant-test/inventory', store: 'restaurant',
    fields: [
      { key: 'date', label: '在庫の日付', kind: 'date', future: true, required: true },
      { key: 'line', label: 'LINEで受ける席数', kind: 'number', min: 0, max: 1000 },
      { key: 'sites', label: '予約サイトの席数', kind: 'number', min: 0, max: 1000 },
      { key: 'walkin', label: '当日（予約なし）の席数', kind: 'number', min: 0, max: 1000 },
    ],
    check: (values) => values.line === undefined && values.sites === undefined && values.walkin === undefined ? '変える席数を1つ以上渡してください' : null,
  },
  {
    key: 'restaurant_menu', title: '料理・コースのメニュー', purpose: '飲食店のコースや料理を1つ作る。写真はお店の人が選ぶ',
    path: '/restaurant-test/menu/edit', featureId: 'restaurant_test', permissionKey: '/restaurant-test/menu', store: 'restaurant',
    fields: [
      { key: 'name', label: 'メニューの名前', kind: 'text', max: 100, required: true },
      { key: 'price', label: '1名の値段（税込）', kind: 'number', min: 0, max: 9_999_999, required: true },
      { key: 'description', label: 'メニューの説明', kind: 'text', max: 2000, multiline: true },
    ],
  },
  {
    key: 'booking_menu', title: '予約メニュー', purpose: 'サロン・教室などで、お客さまが予約する時に選ぶメニューを1つ作る',
    path: '/booking/menus/new', featureId: 'booking', permissionKey: '/booking/menus', store: 'booking',
    fields: [
      { key: 'name', label: 'メニュー名', kind: 'text', max: 100, required: true },
      { key: 'description', label: '説明（お客さまに見える）', kind: 'text', max: 1000 },
      { key: 'minutes', label: 'かかる時間（分）', kind: 'number', min: 1, max: 1440, required: true },
      { key: 'price', label: '金額', kind: 'number', min: 0, max: 9_999_999 },
    ],
  },
  {
    key: 'booking_staff', title: '予約スタッフ', purpose: '予約を受けるスタッフを1人登録する。顔写真と受けるメニューはお店の人が選ぶ',
    path: '/booking/staff/new', featureId: 'booking', permissionKey: 'booking.settings', store: 'booking',
    fields: [
      { key: 'name', label: 'スタッフ名（管理画面での呼び名）', kind: 'text', max: 200, required: true },
      { key: 'display', label: 'お客さま向けの表示名', kind: 'text', max: 200 },
      { key: 'role', label: '肩書き', kind: 'text', max: 200 },
      { key: 'bio', label: '紹介文', kind: 'text', max: 2000, multiline: true },
      { key: 'fee', label: '指名料', kind: 'number', min: 0, max: 9_999_999 },
    ],
  },
  {
    key: 'booking_hours', title: '予約を受ける時間（曜日ごと）', purpose: '予約を受ける曜日と時間帯を変える。渡した曜日だけが変わり、ほかの曜日は今のまま',
    path: '/booking/staff/shifts', featureId: 'booking', permissionKey: 'booking.settings', store: 'booking',
    fields: [
      { key: 'days', label: '時間帯', kind: 'list', max: 21, required: true, note: '昼休みなどで分ける日は、同じ曜日を2つ渡す', fields: [
        { key: 'weekday', label: '曜日', kind: 'choice', options: WEEKDAYS, required: true },
        { key: 'start', label: '始まり', kind: 'time', required: true },
        { key: 'end', label: '終わり', kind: 'time', required: true },
        { key: 'capacity', label: '同時に受ける数', kind: 'number', min: 1, max: 1000 },
      ] },
    ],
    check: shiftProblem,
  },
]
