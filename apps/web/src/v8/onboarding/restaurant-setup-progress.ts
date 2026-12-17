import { api } from '@/lib/api'
import { restaurantTestApi } from '@/lib/restaurant-test-api'
import type { StyleSetupProgress } from '@/v8/settings/public/getting-started-steps/index'
import { isFailedResponse, isRetryableReadError } from './setup-read-failure'
import { moreGuideSteps } from './more-guide'

const keys = ['attributes', 'friendAdd', 'scenario', 'hours', 'followup', 'richMenu', 'precheck', 'bookingSites'] as const
export function unknownRestaurantSetup(reason: string): StyleSetupProgress {
  return { style: 'restaurant', steps: Object.fromEntries(keys.map(key => [key, { complete: null, reason }])) }
}

/**
 * ③リッチメニューを選ぶ。アカウント単位で決まるので、店舗の集計とは別に読む。
 * 公開しているメニューが1つでもあれば済み。下書きだけの間は、公開の確認へ進める。
 */
export async function loadRichMenuEvidence(accountId: string): Promise<{ complete: boolean | null; reason: string; published?: boolean; draft?: boolean; readFailed?: boolean }> {
  try {
    const response = await api.richMenuGroups.listPage(accountId, { page: 1, limit: 1 })
    if (!response.success || !Array.isArray(response.data?.items)) return { complete: null, reason: 'リッチメニューの状態を確認できませんでした', ...(isFailedResponse(response) ? { readFailed: true } : {}) }
    const published = (response.data.facets?.published ?? 0) > 0 || response.data.items.some(item => item.status === 'published')
    const draft = !published && response.data.items.length > 0
    return { complete: published, reason: draft ? 'リッチメニューを公開してください' : '最初のリッチメニューを選び、公開してください', published, draft }
  } catch (error) { return { complete: null, reason: 'リッチメニューの状態を確認できませんでした', ...(isRetryableReadError(error) ? { readFailed: true } : {}) } }
}

/** ②事前確認。4つの答えが保存されていれば済み。アカウント単位なので、店舗の集計とは別に読む。 */
export async function loadPrecheckEvidence(accountId: string): Promise<{ complete: boolean | null; reason: string; readFailed?: boolean; googleBusiness?: boolean; coupons?: boolean; visitStamps?: boolean; bookingSites?: boolean }> {
  try {
    const response = await api.accountSettings.getSetupPrecheck(accountId)
    if (!response.success || !response.data) return { complete: null, reason: '事前確認の答えを確認できませんでした', ...(isFailedResponse(response) ? { readFailed: true } : {}) }
    return { complete: response.data.answers !== null, reason: '使うものを4つ答えてください', ...(response.data.answers ? { googleBusiness: response.data.answers.googleBusiness, coupons: response.data.answers.coupons, visitStamps: response.data.answers.visitStamps, bookingSites: response.data.answers.bookingSites } : {}) }
  } catch (error) { return { complete: null, reason: '事前確認の答えを確認できませんでした', ...(isRetryableReadError(error) ? { readFailed: true } : {}) } }
}

/**
 * 店舗の集計とリッチメニューを別に読み、片方が未取得でももう片方の判定を保つ。
 * 両方の結果を見てから、どちらかが読めなかったら読めなかった印を付ける（片方の失敗でもう片方の失敗を隠さない）。
 */
export async function loadRestaurantSetupProgress(accountId: string, selectedStoreId?: string | null): Promise<StyleSetupProgress> {
  const [store, rich, pre] = await Promise.allSettled([loadRestaurantStoreProgress(accountId, selectedStoreId), loadRichMenuEvidence(accountId), loadPrecheckEvidence(accountId)])
  const base = store.status === 'fulfilled' ? store.value
    : { ...unknownRestaurantSetup('店舗の設定を読み込めませんでした。もう一度読み直してください'), ...(isRetryableReadError(store.reason) ? { readFailed: true } : {}) }
  const { published, draft, readFailed, ...richMenu } = rich.status === 'fulfilled' ? rich.value
    : { complete: null, reason: 'リッチメニューの状態を確認できませんでした', published: undefined, draft: undefined, readFailed: isRetryableReadError(rich.reason) }
  const { readFailed: precheckReadFailed, googleBusiness, coupons, visitStamps, bookingSites: bookingSitesAnswer, ...precheck } = pre.status === 'fulfilled' ? pre.value
    : { complete: null, reason: '事前確認の答えを確認できませんでした', readFailed: isRetryableReadError(pre.reason), googleBusiness: undefined, coupons: undefined, visitStamps: undefined, bookingSites: undefined }
  /* Google とつないでおらず、事前確認で「つながない」と答えた店は、営業時間を手で入れる画面へ案内する（A04）。 */
  const { hoursManual: storeHoursManual, moreGuideEvidence, ...store0 } = base as typeof base & { moreGuideEvidence?: Parameters<typeof moreGuideSteps>[0] }
  const moreGuide = moreGuideSteps(moreGuideEvidence, { coupons, visitStamps })
  const hoursManual = storeHoursManual === true && googleBusiness === false
  /* 「グルメサイト・予約サイトとつなぐ」と答えた店だけ、連携の手順を出す（A06）。答えが読めない間は出さない。 */
  const bookingSitesWanted = bookingSitesAnswer === true
  const { bookingSites: bookingSitesStep, ...storeSteps } = base.steps
  return { ...store0, ...(moreGuide ? { moreGuide } : {}), ...(hoursManual ? { hoursManual } : {}), ...(bookingSitesWanted ? { bookingSitesWanted } : {}), ...(base.readFailed || readFailed || precheckReadFailed ? { readFailed: true } : {}), richMenuPublished: published, richMenuDraft: draft, steps: { ...storeSteps, ...(bookingSitesWanted && bookingSitesStep ? { bookingSites: bookingSitesStep } : {}), richMenu, precheck } }
}

/** 店舗を混ぜず、選ばれた1店舗だけを読む。前の店の値で未取得を補わない。 */
async function loadRestaurantStoreProgress(accountId: string, selectedStoreId?: string | null): Promise<StyleSetupProgress> {
  let storeId = selectedStoreId
  if (storeId === undefined) {
    /* 両方の結果を見てから判定する（片方の 403 で、もう片方の通信の失敗を隠さない）。 */
    const [storesResult, contextResult] = await Promise.allSettled([restaurantTestApi.listStores(accountId), restaurantTestApi.storeContext(accountId)])
    const failed = [storesResult, contextResult].some(result => result.status === 'rejected' ? isRetryableReadError(result.reason) : isFailedResponse(result.value))
    if (storesResult.status === 'rejected' || contextResult.status === 'rejected' || !storesResult.value.success || !contextResult.value.success)
      return { ...unknownRestaurantSetup('店舗の設定を読み込めませんでした'), ...(failed ? { readFailed: true } : {}) }
    const stores = storesResult.value
    const context = contextResult.value
    const selected = context.data.selectedStore?.id
    const owned = stores.data.stores.filter(store => store.status === 'active' && store.line_account_id === accountId)
    if (selected && !owned.some(store => store.id === selected))
      return unknownRestaurantSetup('このアカウントの店舗を選んで設定を確認してください')
    storeId = selected ?? (owned.length === 1 ? owned[0].id : null)
  }
  if (!storeId) return unknownRestaurantSetup('店舗を選んで設定を確認してください')
  const response = await restaurantTestApi.setupProgress(accountId, storeId)
  if (isFailedResponse(response)) return { ...unknownRestaurantSetup('店舗の設定を読み込めませんでした'), readFailed: true }
  if (!response.success || response.data.storeId !== storeId
    || (response.data.lineAccountId !== undefined && response.data.lineAccountId !== accountId)
    || !['tables', 'hours', 'menus', 'reception', 'followup'].every(key => typeof response.data[key as keyof typeof response.data] === 'boolean'))
    return unknownRestaurantSetup('店舗の設定を読み込めませんでした')
  const data = response.data
  const exposure = data.bookingExposure
  const bookingExposure = exposure && typeof exposure.reservationLink === 'boolean'
    && typeof exposure.publicReservationMenu === 'boolean' && typeof exposure.availableCapacity === 'boolean'
    ? exposure : undefined
  const sites = data.bookingSites
  const sitesValid = sites && typeof sites.address === 'boolean' && typeof sites.confirmed === 'boolean'
  return { style: 'restaurant', bookingExposure, ...(data.moreGuide ? { moreGuideEvidence: data.moreGuide } : {}), ...(data.hoursSource === 'manual' ? { hoursManual: true } : {}), ...(sitesValid && sites.address ? { bookingSitesAddress: true } : {}), ...(data.reservationForm?.available===false?{notices:[{message:data.reservationForm.message,href:data.reservationForm.repairPath}]}:{}), steps: {
    attributes: { complete: data.tables, reason: '卓を作るか、停止中の卓の受付を再開してください' },
    hours: { complete: data.hours, reason: '予約を受け付ける曜日と時間を設定してください' },
    friendAdd: { complete: data.menus || data.courseRegistered === true, reason: 'コースとメニューを登録してください' },
    scenario: { complete: data.reception, reason: 'LINEの予約ページと、これからの受付枠を用意してください' },
    followup: followupEvidence(data.followupSetup, data.followup),
    bookingSites: sitesValid
      ? { complete: sites.address && sites.confirmed, reason: sites.address ? '予約サイトの通知先に取り込みアドレスを足して、完了にしてください' : '取り込みアドレスを発行してください' }
      : { complete: null, reason: 'グルメサイト連携の状態を確認できませんでした' },
  } }
}

/** 新しい集計が来るまで現判定を保つ。表示のために保存や初期投入のGETを呼ばない。 */
export function followupEvidence(setup: unknown, fallback: boolean): {complete: boolean | null; reason: string} {
  if (setup === undefined) return {complete:fallback,reason:'来店フォローの内容と送信の設定を確認してください'}
  if (!setup || typeof setup !== 'object' || Array.isArray(setup))
    return {complete:null,reason:'来店フォローの状態を確認できませんでした'}
  const data = setup as Record<string,unknown>
  const valid = typeof data.notUsing === 'boolean' && typeof data.anyEnabled === 'boolean'
    && Number.isSafeInteger(data.version) && Number(data.version) >= 0
    && (data.decidedAt === null || typeof data.decidedAt === 'string' && Number.isFinite(Date.parse(data.decidedAt)))
    && (!data.notUsing || data.decidedAt !== null && Number(data.version) > 0)
  return valid ? {complete:data.notUsing === true || data.anyEnabled === true,reason:'来店フォローの送り方を1つ以上オンにするか、今は使わないことを保存してください'}
    : {complete:null,reason:'来店フォローの状態を確認できませんでした'}
}
