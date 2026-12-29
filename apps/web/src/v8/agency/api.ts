import { fetchApi } from '@/lib/api/transport/request'

export type RewardBase = 'basic' | 'all'
/** 紹介の数がこの数になった月から、この割合にする。少ない順。 */
export type RewardTier = { from: number; percent: number }
export type RewardRate = { percent: number | null; base: RewardBase; months: number | null; tiers: RewardTier[] }
/** 名前の付いた報酬の条件。何個でも作れて、代理店ごとに1つ選ぶ。 */
export type RewardPattern = RewardRate & { id: string; name: string; standard: boolean; agencies: number; updatedAt: string; updatedBy: string }
/** 今月に使っている割合と、その元の数（今月1日に数えた、契約中の紹介先）。 */
export type RewardNow = { percent: number | null; active: number }
/** 次の月から変わる条件。変わらない時は null。name は運営にだけ返す。 */
export type RewardUpcoming = RewardRate & { month: string; name?: string; patternId?: string }
export type RewardLine = { companyName: string; paidAmount: number; reward: number; note?: string }
export type RewardMonth = {
  /** 2026-11 の形。 */
  month: string
  status: 'counting' | 'fixed' | 'paid'
  companies: number
  paidAmount: number
  reward: number
  /** 支払う予定の日、または支払った日。 */
  payOn: string
  lines: RewardLine[]
}
export type Referral = {
  id: string; companyName: string; appliedAt: string
  status: 'applied' | 'trial' | 'active' | 'past_due' | 'ended' | 'rejected'
  rewardUntil: string | null
}
export type AgencySummary = { counting: number; next: { amount: number; payOn: string } | null; paidTotal: number; referrals: number; active: number }
export type AgencyHome = { name: string; link: string; linkActive: boolean; rate: RewardRate; now: RewardNow; upcoming: RewardUpcoming | null; summary: AgencySummary; months: RewardMonth[]; referrals: Referral[] }
export type AgencyRow = { id: string; name: string; status: 'invited' | 'active' | 'stopped'; referrals: number; counting: number; nextAmount: number; createdAt: string; pattern: string | null; percent: number | null }
export type AgencyDetail = AgencyHome & { id: string; status: AgencyRow['status']; contactName: string; email: string; createdAt: string; pattern: { id: string; name: string } | null }
type Reply<T> = { success: true; data: T } | { success: false; error?: string }

async function read<T>(path: string): Promise<T> {
  const result = await fetchApi<Reply<T>>(path)
  if (!result.success) throw new Error(result.error || '読み込めませんでした')
  return result.data
}

async function send<T>(method: 'POST' | 'PUT' | 'PATCH', path: string, body: unknown = {}): Promise<T> {
  const result = await fetchApi<Reply<T>>(path, { method, body: JSON.stringify(body) })
  if (!result.success) throw new Error(result.error || '変更できませんでした')
  return result.data
}

export const loadAgencyHome = () => read<AgencyHome>('/api/agency/home')

// ここから下は、運営コンソールだけが使う。
const agencyPath = (id: string) => `/api/ops/agencies/${encodeURIComponent(id)}`
export type AgencyInfo = { name: string; contactName: string; email: string }
export type PatternInput = RewardRate & { name: string; standard: boolean }

export const loadAgencies = () => read<{ rows: AgencyRow[]; summary: { agencies: number; referrals: number; counting: number; nextAmount: number; nextPayOn: string | null } }>('/api/ops/agencies')
export const loadAgency = (id: string) => read<AgencyDetail>(agencyPath(id))
/** mailSent が false の時は、保存はできたが招待メールだけ送れていない。null はメールを送る必要が無かった時。 */
export const addAgency = (info: AgencyInfo & { patternId: string | null }) => send<{ id: string; mailSent: boolean }>('POST', '/api/ops/agencies', info)
export const saveAgencyInfo = (id: string, info: AgencyInfo) => send<{ mailSent: boolean | null }>('PATCH', agencyPath(id), info)
export const resendAgencyInvite = (id: string) => send('POST', `${agencyPath(id)}/resend-invite`)
export const setAgencyStatus = (id: string, status: 'active' | 'stopped') => send('PUT', `${agencyPath(id)}/status`, { status })
export const renewAgencyLink = (id: string) => send('POST', `${agencyPath(id)}/link`)
export const saveAgencyPattern = (id: string, input: { patternId: string; reason: string }) => send('PUT', `${agencyPath(id)}/reward`, input)
const PATTERNS = '/api/ops/agency-reward-patterns'
export const loadPatterns = () => read<RewardPattern[]>(PATTERNS)
export const addPattern = (input: PatternInput) => send('POST', PATTERNS, input)
export const savePattern = (id: string, input: PatternInput & { reason: string }) => send('PUT', `${PATTERNS}/${encodeURIComponent(id)}`, input)
export const setStandardPattern = (id: string) => send('PUT', `${PATTERNS}/${encodeURIComponent(id)}/standard`)
export const deletePattern = (id: string) => send('POST', `${PATTERNS}/${encodeURIComponent(id)}/delete`)
export const recordPayout = (id: string, input: { month: string; paidOn: string; amount: number }) => send('POST', `${agencyPath(id)}/payouts`, input)
export const cancelPayout = (id: string, month: string, reason: string) => send('POST', `${agencyPath(id)}/payouts/${month}/cancel`, { reason })
export const assignAgency = (tenantId: string, input: { agencyId: string | null; reason: string; told: boolean }) =>
  send('PUT', `/api/ops/tenants/${encodeURIComponent(tenantId)}/agency`, input)
