/*
 * フォルダの保存・消すが失敗したときの言葉（2026-10-09 オーナー：統括のタグのひな形で「フォルダを保存できませんでした」
 * としか出ず、理由が分からなかった）。理由ごとに言い分け、読めない理由のときも状態番号と理由の符号を小さく添える
 * （司令塔が原因を追えるように）。どの一覧のフォルダの窓も、この1か所で言葉を決める。
 */

import { NETWORK_FAILURE_MESSAGE } from '@/lib/api/transport/errors'
import { japaneseDetailOf } from './api-error-message'

export type FolderFailureKind = 'conflict' | 'name' | 'missing' | 'color' | 'forbidden' | 'auth' | 'invalid' | 'network' | 'unknown'

export interface FolderFailure {
  kind: FolderFailureKind
  message: string
  /** 名前の欄を赤くするとき（同じ名前がある）。 */
  nameError?: string
}

/** Worker が「同じ名前のフォルダがある」ときに返す符号。口ごとに名前が違うので全部ここに集める。 */
const NAME_CONFLICT_CODES = new Set(['FOLDER_NAME_CONFLICT', 'DUPLICATE_FOLDER_NAME', 'FOLDER_NAME_TAKEN', 'DUPLICATE_NAME', 'NAME_CONFLICT'])

/** 409 で名前の欄に理由が付いていれば、符号が新しくても同じ名前の失敗として扱う。 */
function hasNameFieldError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const fields = (err as { fields?: unknown }).fields
  return Boolean(fields && typeof fields === 'object' && typeof (fields as Record<string, unknown>).name === 'string')
}

function statusAndCode(err: unknown): { status?: number; code?: string } {
  if (!err || typeof err !== 'object') return {}
  const value = err as { status?: unknown; code?: unknown; cause?: unknown }
  const status = typeof value.status === 'number' ? value.status : undefined
  const code = typeof value.code === 'string' && value.code ? value.code : undefined
  if ((status === undefined || code === undefined) && value.cause && value.cause !== err) {
    const inner = statusAndCode(value.cause)
    return { status: status ?? inner.status, code: code ?? inner.code }
  }
  return { status, code }
}

/** 通信そのものが届かなかった（fetch の TypeError・通信の口が包んだ失敗・状態番号 0）。 */
function isNetworkFailure(err: unknown, status: number | undefined) {
  if (status !== undefined && status > 0) return false
  if (err instanceof TypeError) return true
  if (err instanceof Error && err.message === NETWORK_FAILURE_MESSAGE) return true
  return status === 0
}

function trackingIdOf(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined
  const value = err as { trackingId?: unknown; cause?: unknown }
  if (typeof value.trackingId === 'string' && value.trackingId) return value.trackingId
  return value.cause && value.cause !== err ? trackingIdOf(value.cause) : undefined
}

const ACTION_WORDS = {
  save: { retry: 'もう一度保存してください', failed: 'フォルダを保存できませんでした' },
  delete: { retry: 'もう一度削除してください', failed: 'フォルダを削除できませんでした' },
  reorder: { retry: 'もう一度並べ替えてください', failed: 'フォルダの並び順を保存できませんでした' },
} as const

export interface FolderFailureOptions {
  /** 権限が無いときの言葉を、画面が本人の役割から選んだ文に差し替える。 */
  forbiddenMessage?: string
}

/**
 * 失敗の理由と、運用者が次にすることを1つの文にする。保存の失敗では入力を消さないので、
 * 「入力はそのまま」と添える。読めない理由のときは状態番号と追跡番号を添え、管理者へ伝えられるようにする。
 * @param action 「保存」「削除」「並べ替え」。次にすることの言葉に使う。
 */
export function describeFolderFailure(err: unknown, action: 'save' | 'delete' | 'reorder' = 'save', options: FolderFailureOptions = {}): FolderFailure {
  const { status, code } = statusAndCode(err)
  const words = ACTION_WORDS[action]
  const kept = action === 'save' ? '入力した内容はそのまま残っています。' : ''
  if (action === 'reorder' && (status === 409 || code === 'VERSION_CONFLICT')) return {kind:'conflict',message:'ほかの人が先にフォルダを変更しました。読み直してから並べ替えてください。'}
  if (action === 'reorder' && status === 400) return {kind:'missing',message:'同じ場所のフォルダを選び直し、読み直してから並べ替えてください。'}
  if (code === 'VERSION_CONFLICT' || (status === 409 && code === undefined && action === 'delete')) {
    return { kind: 'conflict', message: `ほかの人が先にこのフォルダを変更しました。最新の内容を確かめてから、${words.retry}。${kept}` }
  }
  if ((code !== undefined && NAME_CONFLICT_CODES.has(code.toUpperCase())) || (status === 409 && action === 'save' && (code === undefined || hasNameFieldError(err)))) {
    const message = '同じ名前のフォルダがあります。別の名前にしてください。'
    return { kind: 'name', message, nameError: message }
  }
  if (status === 404 || code === 'NOT_FOUND') {
    return { kind: 'missing', message: 'このフォルダはすでに削除されています。一覧で最新の状態を確かめてください。' }
  }
  if (code === 'INVALID_FOLDER_COLOR') {
    return { kind: 'color', message: 'この色は選べません。ほかの色を選んでください。' }
  }
  if (status === 400 || status === 422) {
    const detail = japaneseDetailOf(err).replace(/[。.]\s*$/u, '')
    if (action === 'save') return { kind: 'invalid', message: `${detail || '入力を受け付けられませんでした'}。フォルダ名と色を確かめて、${words.retry}。${kept}` }
    return { kind: 'invalid', message: `${detail || 'フォルダの状態が変わっています'}。一覧で最新の状態を確かめてから、${words.retry}。` }
  }
  if (code === 'STEP_UP_REQUIRED') {
    return { kind: 'auth', message: `この操作には本人確認が必要です。本人確認を済ませてから、${words.retry}。${kept}` }
  }
  if (status === 403 || code === 'FORBIDDEN') {
    return { kind: 'forbidden', message: options.forbiddenMessage || 'フォルダを変える権限がありません。オーナーか管理者に頼んでください。' }
  }
  if (status === 401) {
    return { kind: 'auth', message: `ログインの状態が切れています。ログインし直してから、${words.retry}。${kept}` }
  }
  if (status === 429) {
    return { kind: 'network', message: `短い時間に操作が集中しました。少し待ってから、${words.retry}。${kept}` }
  }
  if (isNetworkFailure(err, status)) {
    return { kind: 'network', message: `通信がつながりませんでした。接続を確かめて、${words.retry}。${kept}` }
  }
  const parts = [status !== undefined ? `状態 ${status}` : null, code ?? null].filter(Boolean)
  const tracking = trackingIdOf(err)
  const report = tracking ? `続くときは、追跡番号 ${tracking} を管理者に伝えてください。` : '続くときは管理者に知らせてください。'
  return { kind: 'unknown', message: `${words.failed}${parts.length ? `（${parts.join('・')}）` : ''}。時間をおいて、${words.retry}。${kept}${report}` }
}
