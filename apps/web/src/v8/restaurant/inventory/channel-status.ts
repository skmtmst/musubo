import { verificationState, type MediaVerification } from './media-verification-card'

/* 予約経路（媒体）の状態の言葉と並び。予約経路の連携と、設定の予約サイト・グルメ媒体で同じ物を使う。 */

export type RestaurantChannel = {
  id: string
  code: string
  name: string
  todayCount: number | null
  lastReceivedAt: string | null
  unreadableCount: number | null
  receiveMethod: 'email_forward' | 'direct' | 'manual'
  status: 'receiving' | 'not_receiving' | 'preparing'
  daysWithoutReceipt: number | null
  /** 予約サイトの確認（暗証番号・確認リンク）。番号とリンクは管理者・オーナーだけに入る。 */
  verification?: MediaVerification | null
  /** 取り込む店舗番号（一休だけ）。まだ分からない間は null。 */
  storeCode?: string | null
  /** 予約メールの取り込みを店舗×媒体ごとに止められるか・いま取り込んでいるか（設定の［止める］と同じ値）。 */
  emailImportSupported?: boolean
  emailImportEnabled?: boolean
  emailImportVersion?: number
}

/** 表と確認の欄に出す予約サイト（並び順もこのとおり）。 */
export const MEDIA_ORDER = ['gurunavi', 'hotpepper', 'retty', 'tabelog', 'ikyu'] as const

export function channelStatus(channel: Pick<RestaurantChannel, 'verification' | 'status' | 'daysWithoutReceipt' | 'receiveMethod'>): { value: string; label: string; tone?: ReturnType<typeof verificationState>['tone'] } {
  const verification = channel.verification
  if (verification && verification.status !== 'connected') {
    const state = verificationState(verification)
    return { value: state.tone, label: state.label, tone: state.tone }
  }
  if (verification?.status === 'connected' && channel.status !== 'not_receiving') return { value: 'active', label: '接続済み' }
  if (channel.status === 'preparing') return { value: 'draft-neutral', label: '未設定' }
  if (channel.status === 'not_receiving') return { value: 'warning', label: channel.daysWithoutReceipt === null ? '届いていない' : `${channel.daysWithoutReceipt}日届いていない` }
  if (channel.receiveMethod === 'direct') return { value: 'active', label: 'つながっている' }
  if (channel.receiveMethod === 'manual') return { value: 'active', label: '使っている' }
  return { value: 'active', label: '接続済み' }
}
