import type { EntryRoute, Scenario, Tag, TrafficPool } from '@line-crm/shared'

/** 友だち追加URLの設定の持ち方。詳細の入力カードと、未登録の流入を登録する窓が同じ物を使う。 */

export interface MessageTemplate {
  id: string
  name: string
  messageType: string
  messageContent: string
  /** 公開版の番号。0 はまだ公開していない。 */
  publishedVersion?: number
  question?: unknown
}

/** 「最初のメッセージ」に選べる物だけ。未公開と質問は保存先も断る。 */
export const firstMessageTemplates = <T extends Pick<MessageTemplate, 'publishedVersion' | 'question'>>(rows: T[]): T[] =>
  rows.filter((row) => (row.publishedVersion ?? 1) > 0 && !row.question)

export interface RouteCandidates {
  tags: Tag[]
  pools: TrafficPool[]
  scenarios: Scenario[]
  templates: MessageTemplate[]
}

/** URLの末尾に使える文字（保存先と同じ決まり）。 */
export const ROUTE_SLUG_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
export const ROUTE_SLUG_FORMAT_MESSAGE = '半角英数字・_・ハイフンで1〜64文字にしてください'
export const ROUTE_SLUG_TAKEN_MESSAGE = 'この末尾はほかで使われています'

/** いま配るURLの末尾。集計には元の refCode を使う。 */
export const routeSlug = (route: Pick<EntryRoute, 'refCode' | 'urlSlug'>): string => route.urlSlug ?? route.refCode

/** 詳細で変えられる項目だけ。受付の状態と転送先は「…」が別に保存するので入れない。 */
export interface RouteSettings {
  name: string
  genre: string | null
  urlSlug: string
  tagId: string | null
  poolId: string | null
  scenarioId: string | null
  introTemplateId: string | null
  runAccountFriendAddScenarios: boolean
  couponEnabled: boolean
  couponAssetId: string | null
  couponAudience: 'new_friends' | 'all_friends'
}

export function routeSettings(route: EntryRoute): RouteSettings {
  return {
    name: route.name,
    genre: route.genre || null,
    urlSlug: routeSlug(route),
    tagId: route.tagId ?? null,
    poolId: route.poolId ?? null,
    scenarioId: route.scenarioId ?? null,
    introTemplateId: route.introTemplateId ?? null,
    runAccountFriendAddScenarios: route.runAccountFriendAddScenarios ?? true,
    couponEnabled: route.couponEnabled ?? false,
    couponAssetId: route.couponAssetId ?? null,
    couponAudience: route.couponAudience ?? 'new_friends',
  }
}

export const sameRouteSettings = (left: RouteSettings, right: RouteSettings): boolean =>
  (Object.keys(left) as Array<keyof RouteSettings>).every((key) => left[key] === right[key])

/** 友だちになっても何も届かない設定か。クーポンを渡す経路は届くので除く。 */
export const deliversNothing = (value: { runAccountFriendAddScenarios?: boolean; scenarioId?: string | null; introTemplateId?: string | null; couponEnabled?: boolean }): boolean =>
  !value.runAccountFriendAddScenarios && !value.scenarioId && !value.introTemplateId && !value.couponEnabled
export const NOTHING_DELIVERED_MESSAGE = '共通のあいさつ・シナリオを届けず、最初のメッセージと始めるシナリオも選んでいません。このURLから友だち追加した人には何も届きません。このまま保存しますか？'

/** 詳細・作る画面・登録する窓で同じ言葉を使う。 */
export const ENTRY_DELIVERY_TITLE = 'この入口から来た人に届くもの'
export const RUN_COMMON_LABEL = '共通のあいさつ・シナリオも届ける'
export const RUN_COMMON_NOTE = '外すと、ここで決めた物だけが届きます。'

const FIELD_LABELS: Record<keyof RouteSettings, string> = {
  name: '名前', genre: 'フォルダ', urlSlug: 'URLの末尾', tagId: '付けるタグ', poolId: '追加先のアカウントグループ',
  scenarioId: '始めるシナリオ', introTemplateId: '最初のメッセージ', runAccountFriendAddScenarios: '共通のあいさつ・シナリオも届ける',
  couponEnabled: 'クーポンの配布', couponAssetId: '配布クーポン', couponAudience: 'クーポンの対象',
}

function settingText(key: keyof RouteSettings, value: unknown, candidates: RouteCandidates): string {
  if (value === null || value === undefined || value === '') return '未設定'
  if (typeof value === 'boolean') return value ? 'する' : 'しない'
  if (key === 'couponAudience') return value === 'new_friends' ? '新しく友だちになった人' : 'すべての人'
  if (key === 'couponAssetId') return '選択済みのクーポン'
  const list = key === 'tagId' ? candidates.tags : key === 'poolId' ? candidates.pools
    : key === 'scenarioId' ? candidates.scenarios : key === 'introTemplateId' ? candidates.templates : null
  if (list) return list.find((item) => item.id === value)?.name ?? '選択済み（名前を読み込めませんでした）'
  return String(value)
}

/** 「違いを比べる」の行。自分の下書きと、保存ずみの最新で違う項目だけ。 */
export function routeSettingDifferences(draft: RouteSettings, latest: RouteSettings, candidates: RouteCandidates): Array<{ text: string }> {
  return (Object.keys(draft) as Array<keyof RouteSettings>)
    .filter((key) => draft[key] !== latest[key])
    .map((key) => ({ text: `${FIELD_LABELS[key]}：下書き ${settingText(key, draft[key], candidates)} ／ 最新 ${settingText(key, latest[key], candidates)}` }))
}
