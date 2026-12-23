import type { ApiBroadcast } from '@/lib/api'

type DeleteCase = readonly [string, Partial<ApiBroadcast> & { fromHeadquarters?: boolean }, boolean]

/** 送信の段階と承認の状態は別々に返る。実際の応答と同じ組み合わせで確かめる。 */
export const broadcastDeleteCases: readonly DeleteCase[] = [
  ['下書き', { status: 'draft', displayStatus: 'draft' }, true],
  ['予約中', { status: 'scheduled', displayStatus: 'scheduled' }, true],
  ['承認済みの予約', { status: 'scheduled', approvalStatus: 'approved', displayStatus: 'scheduled' }, true],
  ['依頼を取り消した下書き', { status: 'draft', approvalStatus: 'cancelled', displayStatus: 'draft' }, true],
  ['送信済み', { status: 'sent', displayStatus: 'sent' }, false],
  ['送信中', { status: 'sending', displayStatus: 'sending' }, false],
  ['失敗', { status: 'sent', displayStatus: 'failed' }, false],
  ['一部失敗', { status: 'sent', displayStatus: 'partial_failed' }, false],
  ['結果の確認が必要', { status: 'sent', displayStatus: 'needs_confirmation' }, false],
  ['停止中', { status: 'sending', stopped: true, displayStatus: 'stopped' }, false],
  ['下書きの承認待ち', { status: 'draft', approvalStatus: 'pending', displayStatus: 'pending_approval' }, false],
  ['予約の承認待ち', { status: 'scheduled', approvalStatus: 'pending', displayStatus: 'pending_approval' }, false],
  ['表示状態が旧応答でも承認待ち', { status: 'scheduled', approvalStatus: 'pending', displayStatus: 'scheduled' }, false],
  ['承認状態が旧応答でも承認待ち', { status: 'draft', approvalStatus: undefined, displayStatus: 'pending_approval' }, false],
  ['承認期限切れ', { status: 'scheduled', approvalStatus: 'expired', displayStatus: 'expired' }, false],
  ['表示状態が旧応答でも承認期限切れ', { status: 'scheduled', approvalStatus: 'expired', displayStatus: 'scheduled' }, false],
  ['承認状態が旧応答でも期限切れ', { status: 'scheduled', approvalStatus: undefined, displayStatus: 'expired' }, false],
  ['統括からの下書き', { status: 'draft', displayStatus: 'draft', fromHeadquarters: true }, false],
  ['統括からの予約', { status: 'scheduled', displayStatus: 'scheduled', fromHeadquarters: true }, false],
  ['承認状態を持たない旧下書き', { status: 'draft', approvalStatus: undefined, displayStatus: undefined }, true],
]
