import type { AccountStyle } from '@line-crm/shared'

export type StyleOrUnknown = AccountStyle | null | undefined

function resolveStyle(style: StyleOrUnknown): AccountStyle {
  return style ?? 'standard'
}

/** リマインダ「予約の前日案内」のひな形本文。面談だけ Google Meet を使う。 */
export function reminderDayBeforeMessage(style: StyleOrUnknown): string {
  switch (resolveStyle(style)) {
    case 'consult':
      return '明日のGoogle Meet相談のご案内です。'
    case 'restaurant':
    case 'salon':
      return '明日のご予約の確認です。ご来店をお待ちしております。'
    case 'lesson':
      return '明日のレッスンのご案内です。お気をつけてお越しください。'
    case 'hotel':
      return '明日のご予約の確認です。お気をつけてお越しください。'
    case 'ec':
    case 'standard':
      return '明日のご予約のご案内です。'
  }
}

/** リマインダ基準日「予約日時」の補足文。面談だけ Google Meet を併記する。 */
export function reminderBookingTriggerNote(style: StyleOrUnknown): string {
  switch (resolveStyle(style)) {
    case 'consult':
      return '予約・Google Meet の日時'
    case 'restaurant':
    case 'salon':
    case 'lesson':
    case 'hotel':
      return 'ご予約の日時'
    case 'ec':
    case 'standard':
      return '予約の日時'
  }
}

export interface EventStyleExamples {
  namePlaceholder: string
  editNamePlaceholder: string
  questionEmpty: string
  questionPlaceholder: string
  confirmExtraDescription: string
  confirmExtraPlaceholder: string
  reminderExtraPlaceholder: string
}

/** イベント作成・編集の例文（業種に合わないペット・Zoom 例文を出さない）。 */
export function eventExamplesForStyle(style: StyleOrUnknown): EventStyleExamples {
  switch (resolveStyle(style)) {
    case 'restaurant':
      return {
        namePlaceholder: '例：秋のワイン試飲会（第1回）',
        editNamePlaceholder: '例：秋のワイン試飲会（第1回）',
        questionEmpty: 'まだ聞くことはありません。アレルギーやご要望など、申し込みのたびに聞きたいことを足せます。',
        questionPlaceholder: '例：アレルギーや苦手な食材',
        confirmExtraDescription: '予約者だけに届く LINE 通知の末尾に追加されます（持ち物や案内など）。空欄ならデフォルト文言のみ。',
        confirmExtraPlaceholder: '例：当日は開始10分前までにお越しください',
        reminderExtraPlaceholder: '例：アレルギーなど変更があればトークでお知らせください',
      }
    case 'salon':
      return {
        namePlaceholder: '例：夏のセルフケア講座（第1回）',
        editNamePlaceholder: '例：夏のセルフケア講座（第1回）',
        questionEmpty: 'まだ聞くことはありません。お悩みやご希望など、申し込みのたびに聞きたいことを足せます。',
        questionPlaceholder: '例：気になるお悩みやご希望',
        confirmExtraDescription: '予約者だけに届く LINE 通知の末尾に追加されます（持ち物や案内など）。空欄ならデフォルト文言のみ。',
        confirmExtraPlaceholder: '例：当日は動きやすい服装でお越しください',
        reminderExtraPlaceholder: '例：ご不明な点があればトークでお知らせください',
      }
    case 'consult':
      return {
        namePlaceholder: '例：無料オンライン相談会（第1回）',
        editNamePlaceholder: '例：無料オンライン相談会（第1回）',
        questionEmpty: 'まだ聞くことはありません。ご相談内容など、申し込みのたびに聞きたいことを足せます。',
        questionPlaceholder: '例：事前に相談したい内容',
        confirmExtraDescription: '予約者だけに届く LINE 通知の末尾に追加されます（当日の案内 URL など）。空欄ならデフォルト文言のみ。',
        confirmExtraPlaceholder: '例：開始10分前になりましたら案内のURLからご入室ください',
        reminderExtraPlaceholder: '例：開始10分前に同じURLからご入室ください',
      }
    case 'lesson':
      return {
        namePlaceholder: '例：体験レッスン（第1回）',
        editNamePlaceholder: '例：体験レッスン（第1回）',
        questionEmpty: 'まだ聞くことはありません。経験の有無やご希望など、申し込みのたびに聞きたいことを足せます。',
        questionPlaceholder: '例：経験の有無や持ち物の確認',
        confirmExtraDescription: '予約者だけに届く LINE 通知の末尾に追加されます（持ち物や集合場所など）。空欄ならデフォルト文言のみ。',
        confirmExtraPlaceholder: '例：動きやすい服装と飲み物をお持ちください',
        reminderExtraPlaceholder: '例：当日は開始10分前までにお越しください',
      }
    case 'hotel':
      return {
        namePlaceholder: '例：季節の館内見学会（第1回）',
        editNamePlaceholder: '例：季節の館内見学会（第1回）',
        questionEmpty: 'まだ聞くことはありません。ご到着の目安やご要望など、申し込みのたびに聞きたいことを足せます。',
        questionPlaceholder: '例：ご到着の目安やご要望',
        confirmExtraDescription: '予約者だけに届く LINE 通知の末尾に追加されます（受付場所や案内など）。空欄ならデフォルト文言のみ。',
        confirmExtraPlaceholder: '例：当日はフロントまでお声がけください',
        reminderExtraPlaceholder: '例：ご不明な点があればトークでお知らせください',
      }
    case 'ec':
      return {
        namePlaceholder: '例：新商品のお試し会（第1回）',
        editNamePlaceholder: '例：新商品のお試し会（第1回）',
        questionEmpty: 'まだ聞くことはありません。興味のある商品など、申し込みのたびに聞きたいことを足せます。',
        questionPlaceholder: '例：気になっている商品名',
        confirmExtraDescription: '予約者だけに届く LINE 通知の末尾に追加されます（当日の案内など）。空欄ならデフォルト文言のみ。',
        confirmExtraPlaceholder: '例：当日は受付でお名前をお伝えください',
        reminderExtraPlaceholder: '例：ご不明な点があればトークでお知らせください',
      }
    case 'standard':
      return {
        namePlaceholder: '例：秋の特別イベント（第1回）',
        editNamePlaceholder: '例：秋の特別イベント（第1回）',
        questionEmpty: 'まだ聞くことはありません。参加のきっかけやご要望など、申し込みのたびに聞きたいことを足せます。',
        questionPlaceholder: '例：参加のきっかけやご要望',
        confirmExtraDescription: '予約者だけに届く LINE 通知の末尾に追加されます（持ち物や案内など）。空欄ならデフォルト文言のみ。',
        confirmExtraPlaceholder: '例：当日は開始10分前までにお越しください',
        reminderExtraPlaceholder: '例：ご不明な点があればトークでお知らせください',
      }
  }
}

/** タグ作成・編集のタグ名プレースホルダー。 */
export function tagNamePlaceholderForStyle(style: StyleOrUnknown): string {
  switch (resolveStyle(style)) {
    case 'restaurant':
      return '例：ランチ常連'
    case 'salon':
      return '例：リピーター'
    case 'consult':
      return '例：初回相談済み'
    case 'lesson':
      return '例：体験レッスン参加'
    case 'hotel':
      return '例：初めてのご利用'
    case 'ec':
      return '例：定期購入者'
    case 'standard':
      return '例：常連のお客さま'
  }
}

/** 友だち情報欄エディタの項目名プレースホルダー。 */
export function friendFieldNamePlaceholderForStyle(style: StyleOrUnknown): string {
  switch (resolveStyle(style)) {
    case 'restaurant':
      return '例：アレルギー'
    case 'salon':
      return '例：好みのスタイル'
    case 'consult':
      return '例：ご相談内容'
    case 'lesson':
      return '例：受講コース'
    case 'hotel':
      return '例：ご利用プラン'
    case 'ec':
      return '例：お届け先の目安'
    case 'standard':
      return '例：ご希望・メモ'
  }
}

/** 友だち情報欄エディタの選択肢プレースホルダー例。 */
export function friendFieldOptionExamplesForStyle(style: StyleOrUnknown): [string, string, string] {
  switch (resolveStyle(style)) {
    case 'restaurant':
      return ['カウンター', 'テーブル', '個室']
    case 'salon':
      return ['カット', 'カラー', 'トリートメント']
    case 'consult':
      return ['オンライン', '対面', '電話']
    case 'lesson':
      return ['初級', '中級', '上級']
    case 'hotel':
      return ['日帰りプラン', 'ラウンジ利用', '見学・相談']
    case 'ec':
      return ['毎月', '2か月に1回', '必要なときだけ']
    case 'standard':
      return ['選択肢1', '選択肢2', '選択肢3']
  }
}

/** テンプレートのフォルダ作成・変更プレースホルダー。 */
export function templateFolderPlaceholderForStyle(style: StyleOrUnknown): string {
  switch (resolveStyle(style)) {
    case 'ec':
      return '例：01_定期便'
    case 'restaurant':
      return '例：01_予約案内'
    case 'salon':
      return '例：01_来店案内'
    case 'consult':
      return '例：01_相談案内'
    case 'lesson':
      return '例：01_レッスン案内'
    case 'hotel':
      return '例：01_ご予約案内'
    case 'standard':
      return '例：01_ご案内'
  }
}

/** 質問テンプレート作成の名前・質問文プレースホルダー。 */
export function questionTemplateExamplesForStyle(style: StyleOrUnknown): { namePlaceholder: string; textPlaceholder: string } {
  switch (resolveStyle(style)) {
    case 'ec':
      return { namePlaceholder: '例：継続の意思をうかがう', textPlaceholder: '例：来月も定期便を続けますか？' }
    case 'restaurant':
      return { namePlaceholder: '例：ご来店後のアンケート', textPlaceholder: '例：本日のお料理はいかがでしたか？' }
    case 'salon':
      return { namePlaceholder: '例：施術後のアンケート', textPlaceholder: '例：本日の仕上がりはいかがでしたか？' }
    case 'consult':
      return { namePlaceholder: '例：面談後のアンケート', textPlaceholder: '例：本日のご相談はいかがでしたか？' }
    case 'lesson':
      return { namePlaceholder: '例：レッスン後のアンケート', textPlaceholder: '例：本日のレッスンはいかがでしたか？' }
    case 'hotel':
      return { namePlaceholder: '例：ご利用後のアンケート', textPlaceholder: '例：本日のご利用はいかがでしたか？' }
    case 'standard':
      return { namePlaceholder: '例：ご利用後のアンケート', textPlaceholder: '例：本日のご利用はいかがでしたか？' }
  }
}
