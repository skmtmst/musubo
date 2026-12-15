/*
 * 友だち情報欄の作る・編集で使う、画面の外の決まり（src/v8 は古い画面ファイルを import できないため同等の判定を持つ。元を変えるときは両方を揃える）。
 * - storedDefaultLabels / sameLabels：app/tags/fields/default-labels.ts と揃える
 * - isSameFieldContent：app/tags/fields/edit/field-edit-conflict.ts と揃える
 */
import type { FriendField } from '@line-crm/shared'

/*
 * 保存済みの既定値はID（複数選択はIDの配列のJSON）で入っている。
 * 画面は選択肢名で持つため、読み込み時と同じ戻し方で「保存済みの
 * 選択肢名」を作り、未保存の判定に使う。IDのまま比べると、単一選択は
 * 開いた瞬間に未保存扱いになり、複数選択は変えても未保存にならない。
 */
export function storedDefaultLabels(field: FriendField): { single: string; multi: string[] } {
  const stored = field.defaultValue ?? ''
  const labels = field.options ?? []
  const definitions = field.optionDefinitions ?? null
  const toLabel = (entry: string): string | null =>
    definitions?.find((item) => item.id === entry)?.label
    ?? (labels.includes(entry) ? entry : null)
  if (field.type === 'multi_select') {
    let entries: string[] = []
    try {
      const parsed: unknown = JSON.parse(stored)
      if (Array.isArray(parsed)) entries = parsed.map(String)
    } catch { entries = [] }
    return { single: '', multi: entries.map(toLabel).filter((item): item is string => item !== null) }
  }
  if (field.type === 'select' && stored) return { single: toLabel(stored) ?? '', multi: [] }
  return { single: stored, multi: [] }
}

export function sameLabels(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const sortedA = [...a].sort()
  const sortedB = [...b].sort()
  return sortedA.every((item, index) => item === sortedB[index])
}

/** 保存のために送った内容（画面の入力を送信用に整えた形）。 */
export interface SentFieldContent {
  name: string
  folderId: string | null
  options: string[] | null
  defaultValue: string | string[] | null
  isPersonal: boolean
  isStarred: boolean
  ecIsMaster: boolean
  ecFieldPath: string | null
}

/**
 * 送った内容と最新の保存内容が同じか。
 *
 * 同じなら、応答を失った1回目の保存が成功している（再試行の409は
 * 自分の保存との衝突）。違うなら、ほかの担当者が変えている。
 * 選択式の既定値は送るときは選択肢名、保存されるときは選択肢IDなので、
 * 最新の対応表でIDへ戻してから比べる。比べられない形のときは
 * 「違う」に倒す（保存済みと言い切らない）。
 */
export function isSameFieldContent(sent: SentFieldContent, latest: FriendField): boolean {
  if ((latest.options !== null && (!Array.isArray(latest.options) || !latest.options.every((option) => typeof option === 'string')))
    || (latest.defaultValue !== null && typeof latest.defaultValue !== 'string')) {
    throw new Error('最新の情報欄を確認できませんでした。')
  }
  if (sent.name !== latest.name) return false
  if ((sent.folderId ?? null) !== (latest.folderId ?? null)) return false
  if (JSON.stringify(sent.options ?? null) !== JSON.stringify(latest.options ?? null)) return false
  if (sent.isPersonal !== latest.isPersonal) return false
  if (sent.isStarred !== latest.isStarred) return false
  if (sent.ecIsMaster !== latest.ecIsMaster) return false
  if ((sent.ecFieldPath ?? null) !== (latest.ecFieldPath ?? null)) return false
  return normalizeSentDefault(sent, latest) === (latest.defaultValue ?? null)
}

function normalizeSentDefault(sent: SentFieldContent, latest: FriendField): string | null {
  const raw = sent.defaultValue
  if (raw === null || raw === undefined) return null
  if (Array.isArray(raw)) {
    if (raw.length === 0) return null
    const definitions = latest.optionDefinitions ?? null
    const ids = raw.map((label) => definitions?.find((item) => item.label === label)?.id ?? label)
    return JSON.stringify(ids)
  }
  if (!raw) return null
  if (latest.type === 'select') {
    return latest.optionDefinitions?.find((item) => item.label === raw)?.id ?? raw
  }
  return raw
}

const RESERVED_FIELD_KEYS = new Set(['name', 'id', 'tag', 'tags', 'url', 'account', 'today'])

const JAPANESE_KEY_TERMS: ReadonlyArray<readonly [string, string]> = [
  ['愛犬のお名前', 'pet_name'],
  ['愛犬の名前', 'pet_name'],
  ['ペットのお名前', 'pet_name'],
  ['ペットの名前', 'pet_name'],
  ['わんちゃんの名前', 'pet_name'],
  ['ねこちゃんの名前', 'pet_name'],
  ['ご来店の目的', 'visit_purpose'],
  ['来店の目的', 'visit_purpose'],
  ['来店目的', 'visit_purpose'],
  ['ご契約プラン', 'plan'],
  ['契約プラン', 'plan'],
  ['メールアドレス', 'email'],
  ['ニックネーム', 'nickname'],
  ['アレルギー', 'allergy'],
  ['アンケート', 'survey'],
  ['キャンペーン', 'campaign'],
  ['トリミング', 'trimming'],
  ['シャンプー', 'shampoo'],
  ['生年月日', 'birthday'],
  ['お誕生日', 'birthday'],
  ['誕生日', 'birthday'],
  ['記念日', 'anniversary'],
  ['電話番号', 'phone_number'],
  ['携帯番号', 'phone_number'],
  ['郵便番号', 'postal_code'],
  ['都道府県', 'prefecture'],
  ['市区町村', 'city'],
  ['建物名', 'building'],
  ['ご住所', 'address'],
  ['住所', 'address'],
  ['お名前', 'full_name'],
  ['ふりがな', 'furigana'],
  ['よみがな', 'furigana'],
  ['会員番号', 'member_number'],
  ['顧客番号', 'member_number'],
  ['会員ランク', 'member_rank'],
  ['初回来店日', 'first_visit_date'],
  ['来店回数', 'visit_count'],
  ['来店時刻', 'visit_time'],
  ['来店日', 'visit_date'],
  ['予約日時', 'booking_datetime'],
  ['予約日', 'booking_date'],
  ['希望日時', 'preferred_datetime'],
  ['希望時刻', 'preferred_time'],
  ['希望日', 'preferred_date'],
  ['購入回数', 'purchase_count'],
  ['購入金額', 'purchase_amount'],
  ['購入日', 'purchase_date'],
  ['担当スタッフ', 'staff'],
  ['担当者', 'staff'],
  ['利用店舗', 'store'],
  ['流入経路', 'source'],
  ['満足度', 'satisfaction'],
  ['ご要望', 'request'],
  ['ご感想', 'feedback'],
  ['お悩み', 'concern'],
  ['会社名', 'company'],
  ['勤務先', 'company'],
  ['普段', 'usual'],
  ['ごはん', 'food'],
  ['フード', 'food'],
  ['ペット', 'pet'],
  ['愛犬', 'pet'],
  ['犬種', 'dog_breed'],
  ['猫種', 'cat_breed'],
  ['品種', 'breed'],
  ['性別', 'gender'],
  ['年齢', 'age'],
  ['体重', 'weight'],
  ['氏名', 'full_name'],
  ['本名', 'full_name'],
  ['名前', 'full_name'],
  ['電話', 'phone'],
  ['メール', 'email'],
  ['番地', 'street'],
  ['職業', 'occupation'],
  ['プラン', 'plan'],
  ['コース', 'course'],
  ['ランク', 'rank'],
  ['クーポン', 'coupon'],
  ['ポイント', 'point'],
  ['タグ', 'field_tag'],
  ['リンク', 'link_url'],
  ['担当', 'staff'],
  ['店舗', 'store'],
  ['きっかけ', 'source'],
  ['興味', 'interest'],
  ['関心', 'interest'],
  ['悩み', 'concern'],
  ['要望', 'request'],
  ['感想', 'feedback'],
  ['同意', 'consent'],
  ['備考', 'note'],
  ['メモ', 'memo'],
  ['回数', 'count'],
  ['金額', 'amount'],
  ['日時', 'datetime'],
  ['時刻', 'time'],
  ['日付', 'date'],
]

const HIRAGANA_DIGRAPHS: Record<string, string> = {
  きゃ: 'kya', きゅ: 'kyu', きょ: 'kyo',
  しゃ: 'sha', しゅ: 'shu', しょ: 'sho',
  ちゃ: 'cha', ちゅ: 'chu', ちょ: 'cho',
  にゃ: 'nya', にゅ: 'nyu', にょ: 'nyo',
  ひゃ: 'hya', ひゅ: 'hyu', ひょ: 'hyo',
  みゃ: 'mya', みゅ: 'myu', みょ: 'myo',
  りゃ: 'rya', りゅ: 'ryu', りょ: 'ryo',
  ぎゃ: 'gya', ぎゅ: 'gyu', ぎょ: 'gyo',
  じゃ: 'ja', じゅ: 'ju', じょ: 'jo',
  びゃ: 'bya', びゅ: 'byu', びょ: 'byo',
  ぴゃ: 'pya', ぴゅ: 'pyu', ぴょ: 'pyo',
  ふぁ: 'fa', ふぃ: 'fi', ふぇ: 'fe', ふぉ: 'fo',
  てぃ: 'ti', でぃ: 'di',
  うぃ: 'wi', うぇ: 'we', うぉ: 'wo',
  ゔぁ: 'va', ゔぃ: 'vi', ゔぇ: 've', ゔぉ: 'vo',
}

const HIRAGANA_MONOGRAPHS: Record<string, string> = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo',
  や: 'ya', ゆ: 'yu', よ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro',
  わ: 'wa', ゐ: 'wi', ゑ: 'we', を: 'o', ん: 'n',
  が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po',
  ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o',
  ゃ: 'ya', ゅ: 'yu', ょ: 'yo', ゎ: 'wa', ゔ: 'vu',
}

function katakanaToHiragana(input: string): string {
  return input.replace(/[\u30a1-\u30f6]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60))
}

function kanaToRomaji(input: string): string {
  const text = katakanaToHiragana(input)
  let out = ''
  let doubleNext = false
  for (let i = 0; i < text.length; i += 1) {
    const pair = text.slice(i, i + 2)
    if (HIRAGANA_DIGRAPHS[pair]) {
      const romaji = HIRAGANA_DIGRAPHS[pair]
      out += doubleNext ? `${romaji[0]}${romaji}` : romaji
      doubleNext = false
      i += 1
      continue
    }
    const ch = text[i]!
    if (ch === 'っ') {
      doubleNext = true
      continue
    }
    if (ch === 'ー') continue
    const romaji = HIRAGANA_MONOGRAPHS[ch]
    if (romaji) {
      out += doubleNext && /^[bcdfghjklmnpqrstvwxyz]/.test(romaji) ? `${romaji[0]}${romaji}` : romaji
      doubleNext = false
      continue
    }
    doubleNext = false
    out += ch
  }
  return out
}

function shortStableHash(value: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36).padStart(6, '0').slice(0, 6)
}

/** 項目名から差し込み名の候補を作る（英字で始まる小文字・数字・_、32字まで）。 */
export function suggestKey(name: string, usedKeys?: Iterable<string>): string {
  const normalized = name.normalize('NFKC').trim().toLowerCase()
  if (!normalized || !/[a-z0-9\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/u.test(normalized)) return ''

  let working = normalized
  for (const [term, token] of JAPANESE_KEY_TERMS) {
    if (working.includes(term)) working = working.split(term).join(`_${token}_`)
  }
  // 辞書語どうしをつなぐ助詞（例：愛犬_の_体重）は区切り線にまとめる。
  working = working.replace(/_[のをはがにへとで]_/g, '_')

  const hasUnmappedKanji = /[\u3400-\u9fff\uf900-\ufaff]/u.test(working)
  const romaji = kanaToRomaji(working)
  let base = romaji.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')

  if (hasUnmappedKanji) {
    const hash = shortStableHash(normalized)
    base = base ? `${base.slice(0, 27).replace(/_+$/, '')}_${hash.slice(0, 4)}` : `field_${hash}`
  }
  if (!base) return ''
  if (!/^[a-z]/.test(base)) base = `field_${base}`
  base = base.slice(0, 32).replace(/_+$/, '')
  if (RESERVED_FIELD_KEYS.has(base)) base = `field_${base}`.slice(0, 32).replace(/_+$/, '')

  if (!usedKeys) return base
  const taken = new Set(Array.from(usedKeys, (key) => key.trim()).filter(Boolean))
  if (!taken.has(base)) return base
  for (let n = 2; n < 10000; n += 1) {
    const suffix = `_${n}`
    const candidate = `${base.slice(0, 32 - suffix.length).replace(/_+$/, '')}${suffix}`
    if (!taken.has(candidate) && !RESERVED_FIELD_KEYS.has(candidate)) return candidate
  }
  return base
}
