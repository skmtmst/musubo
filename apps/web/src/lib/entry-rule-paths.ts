/** 友だち追加URLの中の「共通」と、届けるものの決まりの置き場。 */
export const ENTRY_COMMON_PATH = '/inflow-links/common'
export const ENTRY_RULES_PATH = `${ENTRY_COMMON_PATH}/rules`
export const ENTRY_PUBLISH_PATH = `${ENTRY_COMMON_PATH}/publish`
export const ENTRY_RUNS_PATH = `${ENTRY_COMMON_PATH}/runs`

/** 決まりを見る・変える権限と機能の目印。保存ずみの権限がこの文字で入っているので、URLとは別に持つ。 */
export const ENTRY_RULES_PERMISSION_KEY = '/friend-add-settings'

/** 決まりの画面の名前。左メニューは「友だち追加URL」1つで、その中の画面として呼ぶ。 */
export const ENTRY_RULES_NAME = '友だち追加URLの決まり'
export const ENTRY_COMMON_NAME = '共通（どこから追加しても）'
/** 決まりの一覧から先の画面のパンくず。 */
export const ENTRY_COMMON_CRUMBS = [{ label: '友だち追加URL', href: '/inflow-links' }]
export const ENTRY_RULES_LIST_CRUMBS = [...ENTRY_COMMON_CRUMBS, { label: ENTRY_COMMON_NAME, href: ENTRY_COMMON_PATH }]
export const ENTRY_RULE_CRUMBS = [...ENTRY_RULES_LIST_CRUMBS, { label: ENTRY_RULES_NAME, href: ENTRY_RULES_PATH }]

const LEGACY_ROOT = '/friend-add-settings'

/**
 * 前のURL（/friend-add-settings とその下）から、同じ中身の今のURLを返す。
 * 条件の付かない入口だけは共通の詳細へ、条件・作る・直すは決まりの一覧へ、条件をそのまま付けて渡す。
 */
export function entryRulePathFor(pathname: string, search: string): string | null {
  const path = pathname.replace(/\/+$/, '')
  if (path !== LEGACY_ROOT && !path.startsWith(`${LEGACY_ROOT}/`)) return null
  const query = search.replace(/^\?/, '')
  const suffix = query ? `?${query}` : ''
  const rest = path.slice(LEGACY_ROOT.length)
  if (rest === '') return query ? `${ENTRY_RULES_PATH}${suffix}` : ENTRY_COMMON_PATH
  if (rest === '/publish') return `${ENTRY_PUBLISH_PATH}${suffix}`
  if (rest === '/runs' || rest === '/runs/detail') return `${ENTRY_COMMON_PATH}${rest}${suffix}`
  return ENTRY_COMMON_PATH
}
