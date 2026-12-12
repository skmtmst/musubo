import { ApiError } from '@/lib/api'
import { describeRateLimited, retryAfterSecondsOf } from '@/components/shared/api-error-message'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'

export type MusuboBillingScreenKey =
  | 'line-addition'
  | 'onboarding-pricing'
  | 'last-line-end'
  | 'resume'
  | 'resume-card'
  | 'resume-complete'

export type MusuboBillingLoadFailureKind =
  | 'unauthenticated'
  | 'forbidden'
  | 'not-found'
  | 'precondition'
  | 'temporary'
  | 'client-error'
  | 'rate-limited'
  | 'network'

export interface MusuboBillingLoadFailure {
  kind: MusuboBillingLoadFailureKind
  code?: string
  retryAfterSeconds?: number
}

export interface MusuboBillingLoadView {
  kind: MusuboBillingLoadFailureKind
  title: string
  description: string
  retryable: boolean
  lockedAction?: { label: string; reason: string }
  backHref: string
  backLabel: string
}

interface ScreenCopy {
  forbiddenTitle: string
  forbiddenDescription: string
  lockedAction?: { label: string; reason: string }
  notFoundTitle: string
  notFoundDescription: string
  preconditionTitle: string
  preconditionDescription: string
  preconditionByCode?: Record<string, { title: string; description: string }>
  networkTitle: string
  backHref: string
  backLabel: string
}

const PRECONDITION_409_CODES = new Set([
  'MUSUBO_ADDITION_PRECONDITION_UNMET',
  'MUSUBO_RESUMPTION_PRECONDITION_UNMET',
  'MUSUBO_FINAL_LINE_END_PRECONDITION_UNMET',
  'MUSUBO_PRICING_PRECONDITION_UNMET',
])

const SCREEN_COPY: Record<MusuboBillingScreenKey, ScreenCopy> = {
  'line-addition': {
    forbiddenTitle: 'LINEの追加料金は、オーナーか管理者だけが見られます',
    forbiddenDescription: '閲覧や手続きが必要な場合は、オーナーか管理者に頼んでください。',
    lockedAction: { label: '確認してLINE接続へ', reason: PERMISSION_LOCK_REASON.manager },
    notFoundTitle: 'LINEの追加料金の条件がまだ登録されていません',
    notFoundDescription: '利用条件が登録されていないため、追加料金を表示できません。請求画面で確認してください。',
    preconditionTitle: 'LINEの追加料金を表示できません',
    preconditionDescription: '必要な契約や決済の情報がそろっていないため、LINEの追加料金を表示できません。請求画面で契約とLINEの状態を確認してください。',
    networkTitle: 'LINE追加料金を読み込めませんでした',
    backHref: '/hq/billing',
    backLabel: '請求を見る',
  },
  'onboarding-pricing': {
    forbiddenTitle: '使い始めの料金は、オーナーか管理者だけが見られます',
    forbiddenDescription: '料金の確認や利用開始の手続きは、オーナーか管理者に頼んでください。',
    lockedAction: { label: '同意してクレジットカード登録へ', reason: PERMISSION_LOCK_REASON.manager },
    notFoundTitle: '使い始めの料金がまだ登録されていません',
    notFoundDescription: 'この統括には使い始めの利用条件がまだ設定されていないため、料金を表示できません。請求画面またはお問い合わせで確認してください。',
    preconditionTitle: '使い始めの料金を表示できません',
    preconditionDescription: '必要な契約や決済の情報がそろっていないため、料金を表示できません。請求画面で現在の状態を確認してください。',
    networkTitle: '使い始めの料金を読み込めませんでした',
    backHref: '/hq/billing',
    backLabel: '請求を見る',
  },
  'last-line-end': {
    forbiddenTitle: '利用終了の状態は、オーナーだけが見られます',
    forbiddenDescription: '最後のLINEの利用終了の確認や手続きは、オーナーに頼んでください。',
    lockedAction: { label: 'この内容で終了を予約する', reason: PERMISSION_LOCK_REASON.owner },
    notFoundTitle: '利用終了の対象がまだ登録されていません',
    notFoundDescription: '対象となる契約や利用条件が見つからないため、利用終了の状態を表示できません。請求画面で確認してください。',
    preconditionTitle: '利用終了の状態を表示できません',
    preconditionDescription: '必要な契約や決済の情報がそろっていないため、利用終了の状態を表示できません。請求画面で現在の契約とLINEの数を確認してください。',
    networkTitle: '利用終了の状態を読み込めませんでした',
    backHref: '/hq/billing',
    backLabel: '請求を見る',
  },
  resume: {
    forbiddenTitle: '利用再開の料金は、オーナーだけが見られます',
    forbiddenDescription: '利用再開の確認や手続きは、オーナーに頼んでください。',
    lockedAction: { label: '確認して次へ進む', reason: PERMISSION_LOCK_REASON.owner },
    notFoundTitle: '利用再開の対象がまだ登録されていません',
    notFoundDescription: '対象となる契約や利用条件が見つからないため、再開時の料金を表示できません。請求画面で確認してください。',
    preconditionTitle: '利用再開の料金を表示できません',
    preconditionDescription: '必要な契約や決済の情報がそろっていないため、再開時の料金を表示できません。請求画面で現在の契約と未払いの状況を確認してください。',
    networkTitle: '再開時の料金を読み込めませんでした',
    backHref: '/hq/billing',
    backLabel: '請求を見る',
  },
  'resume-card': {
    forbiddenTitle: '利用再開の手続きは、オーナーだけが見られます',
    forbiddenDescription: 'カードの確認や利用再開の手続きは、オーナーに頼んでください。',
    lockedAction: { label: '前回のLINEを確認して再開', reason: PERMISSION_LOCK_REASON.owner },
    notFoundTitle: '利用再開の対象がまだ登録されていません',
    notFoundDescription: '対象となる契約やカード情報が見つからないため、再開の状態を表示できません。請求画面で確認してください。',
    preconditionTitle: '利用再開の手続きを表示できません',
    preconditionDescription: '必要な契約や決済の情報がそろっていないため、再開の手続きを表示できません。請求画面で契約の状態を確認してください。',
    networkTitle: '再開の状態を読み込めませんでした',
    backHref: '/hq/billing',
    backLabel: '請求を見る',
  },
  'resume-complete': {
    forbiddenTitle: '利用再開の決済結果は、オーナーだけが見られます',
    forbiddenDescription: '決済結果の確認や利用再開の手続きは、オーナーに頼んでください。',
    notFoundTitle: '利用再開の決済結果が見つかりません',
    notFoundDescription: '再開手続きの記録が見つからないため、決済結果を表示できません。請求画面で確認してください。',
    preconditionTitle: '利用再開の決済結果を表示できません',
    preconditionDescription: '必要な契約や決済の情報がそろっていないため、決済結果を表示できません。請求画面で現在の契約状態を確認してください。',
    networkTitle: '利用再開の決済結果を読み込めませんでした',
    backHref: '/hq/billing',
    backLabel: '請求を見る',
  },
}

export function classifyMusuboBillingLoadFailure(caught: unknown): MusuboBillingLoadFailure {
  if (caught instanceof ApiError) {
    if (caught.status === 401) return { kind: 'unauthenticated', code: caught.code }
    if (caught.status === 403) return { kind: 'forbidden', code: caught.code }
    if (caught.status === 404) return { kind: 'not-found', code: caught.code }
    if (caught.status === 409) {
      if (caught.code && PRECONDITION_409_CODES.has(caught.code)) {
        return { kind: 'precondition', code: caught.code }
      }
      return { kind: 'temporary', code: caught.code }
    }
    if (caught.status === 429) {
      return { kind: 'rate-limited', code: caught.code, retryAfterSeconds: retryAfterSecondsOf(caught) }
    }
    if (caught.status >= 400 && caught.status < 500) {
      return { kind: 'client-error', code: caught.code }
    }
  }
  return { kind: 'network' }
}

export function resolveMusuboBillingLoadView(
  screen: MusuboBillingScreenKey,
  caught: unknown,
): MusuboBillingLoadView {
  const copy = SCREEN_COPY[screen]
  const failure = classifyMusuboBillingLoadFailure(caught)

  if (failure.kind === 'unauthenticated') {
    return {
      kind: 'unauthenticated',
      title: 'ログインが切れました',
      description: 'もう一度ログインしてください。',
      retryable: false,
      backHref: '/login',
      backLabel: 'ログインへ進む',
    }
  }

  if (failure.kind === 'forbidden') {
    return {
      kind: 'forbidden',
      title: copy.forbiddenTitle,
      description: copy.forbiddenDescription,
      retryable: false,
      lockedAction: copy.lockedAction,
      backHref: copy.backHref,
      backLabel: copy.backLabel,
    }
  }

  if (failure.kind === 'not-found') {
    return {
      kind: 'not-found',
      title: copy.notFoundTitle,
      description: copy.notFoundDescription,
      retryable: false,
      backHref: copy.backHref,
      backLabel: copy.backLabel,
    }
  }

  if (failure.kind === 'precondition') {
    const specific = failure.code ? copy.preconditionByCode?.[failure.code] : undefined
    return {
      kind: 'precondition',
      title: specific?.title ?? copy.preconditionTitle,
      description: specific?.description ?? copy.preconditionDescription,
      retryable: false,
      backHref: copy.backHref,
      backLabel: copy.backLabel,
    }
  }

  if (failure.kind === 'temporary') {
    return {
      kind: 'temporary',
      title: '今は確かめられませんでした',
      description: '少し時間をおいて、もう一度読み込んでください。',
      retryable: true,
      backHref: copy.backHref,
      backLabel: copy.backLabel,
    }
  }

  if (failure.kind === 'client-error') {
    return {
      kind: 'client-error',
      title: '表示できませんでした',
      description: '画面を開き直すか、請求画面から状態を確認してください。',
      retryable: false,
      backHref: copy.backHref,
      backLabel: copy.backLabel,
    }
  }

  if (failure.kind === 'rate-limited') {
    return {
      kind: 'rate-limited',
      title: '混み合っています',
      description: describeRateLimited(failure.retryAfterSeconds),
      retryable: true,
      backHref: copy.backHref,
      backLabel: copy.backLabel,
    }
  }

  return {
    kind: 'network',
    title: copy.networkTitle,
    description: '通信の状態を確認して、もう一度読み込んでください。',
    retryable: true,
    backHref: copy.backHref,
    backLabel: copy.backLabel,
  }
}
