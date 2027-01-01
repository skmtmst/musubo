/*
 * ★V8 友だち追加URLの一覧の行づくり（データの形と並べ方だけ。見た目は持たない）。
 * 今の一覧（app/inflow-links/page.tsx の InflowLinksPageInner）と同じ判断を写した。
 * src/v8 からは @/app を import できないため、元を変えるときはここも揃える。
 */
import type { EntryRoute } from '@line-crm/shared'
import { formatDate as polishFormatDate } from '@/lib/format'
import { routeSlug } from './route-form'


export interface RefRouteStats {
  refCode: string
  /** entry_routes に登録された name。未登録なら null。 */
  name: string | null
  friendCount: number
  clickCount: number
  latestAt: string | null
  orderCount?: number
  refundedOrderCount?: number
  cancelledOrderCount?: number
}

export interface RefSummaryData {
  routes: RefRouteStats[]
  totalFriends: number
  friendsWithRef: number
  friendsWithoutRef: number
  routeTotal?: number
  totalClicks?: number
  averageAddRate?: number
  orders?: {
    total: number
    linked: number
    attributed: number
    refunded: number
    cancelled: number
  }
}

export function isRefSummaryData(value: unknown): value is RefSummaryData {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<RefSummaryData>
  const isCount = (count: unknown): count is number => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
  return Array.isArray(candidate.routes)
    && candidate.routes.every((row) => row != null && typeof row === 'object'
      && typeof row.refCode === 'string'
      && (row.name == null || typeof row.name === 'string')
      && isCount(row.friendCount) && isCount(row.clickCount)
      && (row.latestAt == null || typeof row.latestAt === 'string'))
    && isCount(candidate.totalFriends)
    && isCount(candidate.friendsWithRef)
    && isCount(candidate.friendsWithoutRef)
}

export interface TrackedLinkRow {
  id: string
  name: string
  scenarioId: string | null
  isActive: boolean
}

export type RouteRow = {
  source: 'entry_route' | 'tracked_link' | 'orphan'
  /** entry_routes に登録があれば id。tracked_link / orphan は null。 */
  entryRouteId: string | null
  refCode: string
  /** いま配るURLの末尾。集計と結び付けは refCode のまま。 */
  urlSlug: string
  genre: string | null
  name: string
  poolId: string | null
  tagId: string | null
  scenarioId: string | null
  /** 友だちになった直後に送るテンプレート（entry_route のみ）。WEB033。 */
  introTemplateId: string | null
  /** 保存先が返す名前。読めない時は null。 */
  introTemplateName?: string | null
  /** 読み取った人にクーポンを渡すか（entry_route のみ）。 */
  couponEnabled: boolean
  /** entry_route のみ意味を持つ（並走／上書き）。他は null。 */
  runAccountFriendAddScenarios: boolean | null
  /** 登録の有効・無効。tracked_link は true、未登録 ref は null。 */
  isActive: boolean | null
  stats: RefRouteStats | undefined
}

/**
 * entry_routes → tracked_links → 実流入だけの ref（orphan）の順に1つの行へまとめる。
 * Worker の applyRefAttribution と同じ優先順位。
 */
export function buildRows(
  routes: EntryRoute[],
  trackedLinks: TrackedLinkRow[],
  summary: RefSummaryData | null,
): RouteRow[] {
  const statsByRef = new Map<string, RefRouteStats>()
  summary?.routes?.forEach((r) => statsByRef.set(r.refCode, r))
  const built = new Map<string, RouteRow>()
  // 停止中の entry_route と有効な tracked_link が同じ ref にあると、実際に動くのは tracked_link。
  const activeTrackedLinkRefCodes = new Set(trackedLinks.filter((tl) => tl.isActive).map((tl) => tl.id))
  for (const r of routes) {
    if (!r.isActive && activeTrackedLinkRefCodes.has(r.refCode)) continue
    built.set(r.refCode, {
      source: 'entry_route',
      entryRouteId: r.id,
      refCode: r.refCode,
      urlSlug: routeSlug(r),
      genre: r.genre,
      name: r.name,
      poolId: r.poolId,
      tagId: r.tagId,
      scenarioId: r.scenarioId,
      introTemplateId: r.introTemplateId ?? null,
      introTemplateName: r.introTemplateName ?? null,
      couponEnabled: r.couponEnabled ?? false,
      runAccountFriendAddScenarios: r.runAccountFriendAddScenarios,
      isActive: r.isActive,
      stats: statsByRef.get(r.refCode),
    })
  }
  for (const tl of trackedLinks) {
    if (built.has(tl.id)) continue
    // 友だちの ref に焼かれた（集計に出る）有効なものだけ。クリック計測だけのものは出さない。
    if (!statsByRef.has(tl.id)) continue
    if (!tl.isActive) continue
    built.set(tl.id, {
      source: 'tracked_link',
      entryRouteId: null,
      refCode: tl.id,
      urlSlug: tl.id,
      genre: null,
      name: tl.name,
      poolId: null,
      tagId: null,
      scenarioId: tl.scenarioId,
      introTemplateId: null,
      couponEnabled: false,
      runAccountFriendAddScenarios: null,
      isActive: true,
      stats: statsByRef.get(tl.id),
    })
  }
  for (const s of summary?.routes ?? []) {
    if (built.has(s.refCode)) continue
    built.set(s.refCode, {
      source: 'orphan',
      entryRouteId: null,
      refCode: s.refCode,
      urlSlug: s.refCode,
      genre: null,
      name: s.name ?? '（未登録）',
      poolId: null,
      tagId: null,
      scenarioId: null,
      introTemplateId: null,
      couponEnabled: false,
      runAccountFriendAddScenarios: null,
      isActive: null,
      stats: s,
    })
  }
  return Array.from(built.values())
}

/**
 * 選んでいるアカウントで行を出すか（app/inflow-links/visibility.ts と同じ）。
 * Pool未設定の entry_route は作りたてで消えないように出す。
 */
export function shouldShowRow(
  row: Pick<RouteRow, 'source' | 'poolId'> & { friendCount: number },
  selectedAccountId: string | null,
  poolRoutesToAccount: (poolId: string | null, accountId: string) => boolean,
): boolean {
  if (!selectedAccountId) return true
  if (row.friendCount > 0) return true
  if (row.source === 'orphan') return false
  if (row.source === 'entry_route' && row.poolId === null) return true
  return poolRoutesToAccount(row.poolId, selectedAccountId)
}

/**
 * この入口だけの動き（タグ・シナリオ・すぐ送るテンプレート）を決めていない登録済みの経路か。共通のあいさつは、これとは別に届く。
 * WEB033：すぐ送るテンプレートだけを設定した経路を「未設定」と数えない。
 */
export function isUnconfigured(row: RouteRow): boolean {
  return !row.scenarioId && !row.tagId && !row.introTemplateId && row.source === 'entry_route'
}

export type RouteFilter = 'all' | 'has-friends' | 'no-friends' | 'unconfigured'
export type RouteSort = 'friends-desc' | 'clicks-desc' | 'latest-desc' | 'name'

export function matchesFilter(row: RouteRow, filter: RouteFilter, summaryAvailable: boolean): boolean {
  if (filter === 'has-friends') return summaryAvailable && (row.stats?.friendCount ?? 0) > 0
  if (filter === 'no-friends') return summaryAvailable && (row.stats?.friendCount ?? 0) === 0
  if (filter === 'unconfigured') return isUnconfigured(row)
  return true
}

export function sortRows(rows: RouteRow[], sort: RouteSort): RouteRow[] {
  return [...rows].sort((a, b) => {
    if (sort === 'name') return a.name.localeCompare(b.name, 'ja')
    if (sort === 'clicks-desc') return (b.stats?.clickCount ?? 0) - (a.stats?.clickCount ?? 0)
    if (sort === 'friends-desc') return (b.stats?.friendCount ?? 0) - (a.stats?.friendCount ?? 0)
    const sa = a.stats?.latestAt ?? ''
    const sb = b.stats?.latestAt ?? ''
    if (!sa && !sb) return 0
    if (!sa) return 1
    if (!sb) return -1
    return sb.localeCompare(sa)
  })
}

export type DeliveryNames = { scenario?: string; template?: string; tag?: string }
/** 入口の行に足す、決まりの側の中身。読めない時は null（「共通と同じ」だけを言い、中身は断定しない）。 */
export type DeliveryRules = { ownRuleNames: string[]; actions: string[]; reaches: Array<'first_time' | 'returning'> } | null

/** この入口だけで送る物があるか。 */
const sendsOwn = (row: RouteRow): boolean => Boolean(row.introTemplateId || row.scenarioId || row.couponEnabled)

/** 「届くもの」の2行。1行目は届く物、2行目は付けるタグとあわせて行うこと。 */
export function deliveredLines(row: RouteRow, names: DeliveryNames, rules: DeliveryRules): [string, string] {
  const own = [
    row.introTemplateId ? `最初のメッセージ：${names.template ?? '名前を確認できません'}` : null,
    row.scenarioId ? `シナリオ「${names.scenario ?? '名前を確認できません'}」` : null,
    row.couponEnabled ? 'クーポン' : null,
  ].filter((part): part is string => part !== null)
  // 停止中は、共通もこの入口の物も送られない（webhook・LIFF・OAuth とも）。
  if (row.isActive === false) return ['停止中（何も届きません）', `付けるタグ：${row.tagId ? names.tag ?? '名前を確認できません' : '未設定'}`]
  // クリック計測だけの行・未登録の行は、共通を止める設定を持たない。
  const runsCommon = row.runAccountFriendAddScenarios !== false
  const common = !runsCommon ? null : rules && rules.ownRuleNames.length > 0 ? `決まり${rules.ownRuleNames.map((name) => `「${name}」`).join('')}` : own.length > 0 ? '共通' : '共通と同じ'
  const parts = common ? [...own, common] : own
  const main = parts.length > 0 ? parts.join('・') : '何も届きません'
  const tag = `付けるタグ：${row.tagId ? names.tag ?? '名前を確認できません' : '未設定'}`
  return [main, runsCommon && rules && rules.actions.length > 0 ? `${tag}・あわせて：${rules.actions.join('・')}` : tag]
}

/** 「だれに」。届く物がある相手だけを言う。決まりを読めず分からない時は null。 */
export function deliveredTo(row: RouteRow, rules: DeliveryRules): string | null {
  if (row.isActive === false || row.source === 'orphan') return null
  if (sendsOwn(row)) return '全員'
  if (row.runAccountFriendAddScenarios === false || !rules) return null
  if (rules.reaches.length === 2) return '全員'
  return rules.reaches.length === 0 ? null : rules.reaches[0] === 'first_time' ? 'はじめての人' : '戻ってきた人'
}

/** 流入元の状態札。受付中と計測済みは区別する。 */
export function routeStatus(row: RouteRow): 'measured' | 'unregistered' | 'stopped' | 'active' | null {
  if (row.isActive === false) return 'stopped'
  if (row.source === 'orphan') return 'unregistered'
  if (row.source === 'tracked_link') return 'measured'
  return row.stats ? 'measured' : row.isActive === true ? 'active' : null
}

/** 最新追加の日時（絵の「9/30 14:12」の形）。読めなければ「—」。 */
export function formatLatest(iso: string | null | undefined): string {
  return polishFormatDate(iso, { style: 'list', fallback: '—' })
}
