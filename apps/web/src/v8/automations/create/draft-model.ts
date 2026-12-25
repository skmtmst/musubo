import { isoToJstDatetimeLocal } from '@/components/automations/automation-datetime'
import { isEmptyCondition, type SegmentCondition } from '@/components/shared/condition-builder'
import { type AutomationDraftAction, type AutomationDraftDetail } from '@/lib/api'
import { requiredText } from '@/lib/form-requirement'
import { formatTime } from '@/lib/format'
import { AUTOMATION_DRAFT_TRIGGER_OPTIONS } from '@line-crm/shared'
import type { ActionDraft } from './action-draft'
import { conditionPayload, storedConditionToForm } from './draft-conditions'
import { EVENTS } from './draft-options'
import { StoredDraft } from './draft-storage'
import { friendNamesOf, normalizeFriendIds, normalizeWeekdays } from './trigger-helpers'

export const b244Requirements = {
  name: requiredText("ルール名を入力してください"),
  row_message: requiredText("送る文面を入力してください"),
}

export let actionKeySeed = 0

export const newActionDraft = (): ActionDraft => ({
  key: ++actionKeySeed,
  type: 'add_tag',
  tagId: '',
  message: '',
  scenarioId: '',
  commonActionId: '',
})

/**
 * 「この新規作成の操作」を識別する鍵（DETAIL-13）。
 *
 * 1回の作成操作に1つだけ振り、同じ操作の再試行（ダブルクリック・保存の
 * やり直し・通信の再送）だけが同じ鍵を使う。Worker はこの鍵から下書きの
 * id を決めるので、別の新規作成は必ず別の鍵＝別の下書きになる。
 * 前の下書きへ勝手に戻る道を、画面とサーバーの両方で塞ぐ。
 */
export const newOperationKey = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 18)}`

/**
 * 中身をそのまま表す正規化 JSON 文字列。
 *
 * キーの並び順を固定するので、同じ中身なら必ず同じ文字列になる。
 */
export const canonicalJson = (value: unknown, seen = new WeakSet<object>()): string => {
  if (typeof value === 'bigint') return JSON.stringify(value.toString())
  if (Array.isArray(value)) {
    if (seen.has(value)) return '"[Circular]"'
    seen.add(value)
    const out = `[${value.map((item) => canonicalJson(item, seen)).join(',')}]`
    seen.delete(value)
    return out
  }
  if (value && typeof value === 'object') {
    if (seen.has(value)) return '"[Circular]"'
    seen.add(value)
    const out = `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item, seen)}`)
      .join(',')}}`
    seen.delete(value)
    return out
  }
  return JSON.stringify(value === undefined ? null : value)
}

/**
 * 1人テストで実際に実行される部分の指紋。
 *
 * `updateAutomationDraft` は同一の下書き行を更新するため `draftVersionId` だけでは
 * 確認後に別タブ等で書き換えられた差分を検知できない。実行対象の中身そのものを指紋として照合する。
 * 名前と説明は送信結果を変えないため含めない。
 */
export const draftFingerprint = (
  draft: Pick<AutomationDraftDetail, 'eventType' | 'triggerConfig' | 'conditions' | 'actions'>,
): string => canonicalJson({
  eventType: draft.eventType,
  triggerConfig: draft.triggerConfig,
  conditions: draft.conditions,
  actions: draft.actions,
})

/**
 * 画面に入力されている内容の一式（DETAIL-14）。
 *
 * **入力はアカウントに結び付ける。** 店を切り替えても前の店の文面が
 * 残ったままだと、切り替え先の店の下書きとしてA店の内容を保存できて
 * しまう。切り替え時に前のアカウント分を控え（`formStashRef`）へ退け、
 * 切り替え先の控え（なければ初期値）を読み直す。
 */
export interface FormSnapshot {
  name: string
  eventType: string
  keyword: string
  /**
   * 「だれに」の条件。保存・人数・要約の3か所が同じこれを見る
   * （AUTOMATION-02/04）。形は worker の SegmentCondition と同じ。
   */
  condition: SegmentCondition | null
  /** 読んだ下書きの条件が古い形で読めなかったとき true。付け直すまで保存しない。 */
  conditionUnreadable: boolean
  triggerConfig: Record<string, unknown>
  actions: ActionDraft[]
  testFriendId: string
  /** このアカウントに結び付いた下書き。無ければ次の保存は新規作成。 */
  savedDraft: StoredDraft | null
  /* DETAIL-15: 保存の状態は控えごと持ち、切り替えても正しく戻る。 */
  savedAt: number | null
  savedFingerprint: string | null
  /*
   * 公開完了時は 'published' として控えておき、戻った際に未公開下書き扱いにして
   * 稼働ルールを二重作成しないようにする。
   */
  saveOutcome: 'idle' | 'saved' | 'failed' | 'published'
  /** 公開済みのときだけ、元のルールの番号。 */
  publishedDefinitionId: string | null
  previewCount: number | null
  /* 人数の確認は保存とは別の成否。失敗したことだけ控える。 */
  previewFailed: boolean
  /** 受け付けた1人テストの実行。戻ったときは要求IDで状態を再取得する。 */
  testRun: TestRunRecord | null
}

export const blankFormSnapshot = (): FormSnapshot => ({
  name: '',
  eventType: EVENTS[0].value,
  keyword: '',
  condition: null,
  conditionUnreadable: false,
  triggerConfig: {},
  actions: [newActionDraft()],
  testFriendId: '',
  savedDraft: null,
  savedAt: null,
  savedFingerprint: null,
  saveOutcome: 'idle',
  publishedDefinitionId: null,
  previewCount: null,
  previewFailed: false,
  testRun: null,
})

/** 何か入力されているか。空のまま切り替えただけなら控えを残さない。 */
export const formSnapshotHasContent = (snapshot: FormSnapshot): boolean => {
  const triggerConfig = snapshot.triggerConfig && typeof snapshot.triggerConfig === 'object' && !Array.isArray(snapshot.triggerConfig)
    ? snapshot.triggerConfig
    : {}
  const actions = Array.isArray(snapshot.actions) ? snapshot.actions : []
  return Boolean(
    (snapshot.name ?? '').trim()
      || (snapshot.keyword ?? '').trim()
      || !isEmptyCondition(snapshot.condition)
      || snapshot.conditionUnreadable
      || (snapshot.testFriendId ?? '').trim()
      || snapshot.eventType !== EVENTS[0].value
      || Object.keys(triggerConfig).length > 0
      || actions.length > 1
      || actions.some(
        (row) => row.type !== 'add_tag' || row.tagId || (row.message ?? '').trim() || row.scenarioId || row.commonActionId,
      ),
  )
}

/** この画面の文面欄で編集できる通常の文章メッセージかどうか。 */
export const isEditableTextSendMessage = (row: Pick<ActionDraft, 'type' | 'kept'>): boolean => {
  if (row.type !== 'send_message') return false
  if (!row.kept) return true
  const rawType = row.kept.messageType
  if (rawType !== undefined && rawType !== 'text') return false
  if (row.kept.templateId !== undefined || row.kept.template_id !== undefined) return false
  return true
}

/** 「すること」1行を、保存で送る形へ直す。指紋とも同じ形を使う。 */
export const actionDraftToPayload = (row: ActionDraft, index: number, rows?: ActionDraft[]): AutomationDraftAction => {
  let id = row.sourceId ?? `step-${index + 1}`
  if (!row.sourceId && rows) {
    const used = new Set(rows.map(item => item.sourceId).filter(Boolean))
    for (let position = 0; position <= index; position += 1) {
      if (rows[position]?.sourceId) continue
      let number = position + 1
      while (used.has(`step-${number}`)) number += 1
      id = `step-${number}`
      used.add(id)
    }
  }
  const onFailure = row.onFailure === 'continue' ? 'continue' as const : 'stop' as const
  return (
  row.type === 'wait'
    ? { id, type: 'wait', params: { ...(row.kept ?? { durationMinutes: 5 }) }, onFailure }
    : row.type === 'notify_staff'
    /* 担当へ知らせる：読んだときの知らせのルール・文面をそのまま戻す（口は F-14 で受け付ける）。 */
    ? { id, type: 'notify_staff', params: { ...(row.kept ?? {}) }, onFailure }
    : row.type === 'add_tag'
    ? { id, type: 'add_tag' as const, params: { tagId: row.tagId }, onFailure }
    : row.type === 'start_scenario'
      ? { id, type: 'start_scenario' as const, params: { scenarioId: row.scenarioId }, onFailure }
      : row.type === 'common_action'
        ? { id, type: 'common_action' as const, params: { commonActionId: row.commonActionId }, onFailure }
        : row.type === 'send_message'
          ? (isEditableTextSendMessage(row)
            ? {
                id,
                type: 'send_message' as const,
                params: {
                  ...(row.kept ?? {}),
                  messageType: typeof row.kept?.messageType === 'string' ? row.kept.messageType : 'text',
                  content: row.message.trim(),
                },
                onFailure,
              }
            : {
                id,
                type: 'send_message' as const,
                params: { ...(row.kept ?? {}) },
                onFailure,
              })
          : {
              id,
              type: row.type,
              params: { ...(row.kept ?? {}) },
              onFailure,
            }
  )
}

/**
 * きっかけの詳しい設定を、保存で送る形へ直す。 */
export const normalizeTriggerConfigFor = (
  eventType: AutomationDraftDetail['eventType'],
  triggerConfig: Record<string, unknown>,
  keyword: string,
): Record<string, unknown> => {
  const plain = Object.fromEntries(Object.entries(triggerConfig).filter(([key]) => key !== 'friendNames'))
  const managed = new Set(AUTOMATION_DRAFT_TRIGGER_OPTIONS.find(option => option.value === eventType)?.configKeys ?? [])
  const kept = Object.fromEntries(Object.entries(plain).filter(([key]) => !managed.has(key)))
  if (eventType === 'message_received') return { ...kept, ...(keyword.trim() ? { keyword: keyword.trim() } : {}) }
  if (eventType === 'tag_change') return {
    ...kept,
    tagId: String(triggerConfig.tagId ?? ''),
    action: triggerConfig.action === 'remove' ? 'remove' : 'add',
  }
  if (eventType === 'datetime') {
    const local = String(triggerConfig.at ?? '').trim()
    const parsedMs = local ? Date.parse(`${local}:00+09:00`) : Number.NaN
    const at = !local ? '' : Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString() : local
    return { ...kept, at, friendIds: normalizeFriendIds(triggerConfig.friendIds) }
  }
  if (eventType === 'daily' || eventType === 'weekly') return {
    ...kept,
    time: String(triggerConfig.time ?? ''),
    friendIds: normalizeFriendIds(triggerConfig.friendIds),
    ...(eventType === 'weekly' ? { weekdays: normalizeWeekdays(triggerConfig.weekdays) } : {}),
  }
  if (eventType === 'link_clicked') {
    const trackedLinkId = String(triggerConfig.trackedLinkId ?? '').trim()
    return { ...kept, ...(trackedLinkId ? { trackedLinkId } : {}) }
  }
  if (eventType === 'calendar_booked') {
    const bookingType = String(triggerConfig.bookingType ?? '')
    const menuId = String(triggerConfig.menuId ?? '').trim()
    const eventId = String(triggerConfig.eventId ?? '').trim()
    return {
      ...kept,
      ...(bookingType === 'salon' || bookingType === 'event' ? { bookingType } : {}),
      ...(menuId ? { menuId } : {}),
      ...(eventId ? { eventId } : {}),
    }
  }
  return plain
}

/**
 * 保存ボタンで送る中身そのものの指紋（DETAIL-15）。
 *
 * 「保存したあとに変えたか」は版の番号ではなく、送る中身の一致で見る。
 * 読み込んだ下書き・保存に成功した内容と同じ形で作るので、画面を往復しても
 * 値が同じなら「変更あり」とは出ない。
 */
export const draftPayloadFingerprint = (form: {
  name: string
  eventType: string
  keyword: string
  condition: SegmentCondition | null
  triggerConfig: Record<string, unknown>
  actions: ActionDraft[]
}): string => canonicalJson({
  name: form.name.trim(),
  eventType: form.eventType,
  triggerConfig: normalizeTriggerConfigFor(
    form.eventType as AutomationDraftDetail['eventType'], form.triggerConfig, form.keyword,
  ),
  conditions: conditionPayload(form.condition),
  actions: form.actions.map(actionDraftToPayload),
})

/** ISOの日時を、画面の datetime-local（日本時間）の文字へ変換する（共通関数を利用）。 */
export const isoToDatetimeLocal = isoToJstDatetimeLocal

/**
 * 保存済みの下書きを、この画面の入力フォーム形式へ変換する。
 * IDだけ復元すると空フォームで上書きする恐れがあるため、名前・きっかけ・条件・処理まで一式を復元する。
 */
export const draftDetailToForm = (detail: AutomationDraftDetail): {
  name: string
  eventType: string
  keyword: string
  condition: SegmentCondition | null
  conditionUnreadable: boolean
  triggerConfig: Record<string, unknown>
  actions: ActionDraft[]
} => {
  if (detail.triggerConfig !== null && detail.triggerConfig !== undefined && (typeof detail.triggerConfig !== 'object' || Array.isArray(detail.triggerConfig))) {
    throw new Error('保存された下書きのきっかけ設定を読み込めませんでした。')
  }
  if (!Array.isArray(detail.actions)) {
    throw new Error('保存された下書きの「すること」を読み込めませんでした。')
  }
  if (detail.actions.some((step) => !step || typeof step !== 'object' || !step.params || typeof step.params !== 'object' || Array.isArray(step.params))) {
    throw new Error('保存された下書きの「すること」の内容を読み込めませんでした。')
  }
  const storedCondition = storedConditionToForm(detail.conditions)
  const config = detail.triggerConfig ?? {}
  /* R21・R22: 曜日と対象の友だちは配列で持つ。古い文字列の控えも正規化する。 */
  const friendNames = friendNamesOf(config as Record<string, unknown>)
  const triggerConfig = ((): Record<string, unknown> => {
    switch (detail.eventType) {
      case 'tag_change':
        return {
          ...config,
          tagId: String(config.tagId ?? ''),
          action: config.action === 'remove' ? 'remove' : 'add',
        }
      case 'form_submitted':
        return { ...config, formId: String(config.formId ?? '') }
      case 'link_clicked':
        return { ...config, trackedLinkId: String(config.trackedLinkId ?? '') }
      case 'calendar_booked':
        return {
          ...config,
          bookingType: String(config.bookingType ?? ''),
          menuId: String(config.menuId ?? ''),
          eventId: String(config.eventId ?? ''),
        }
      case 'datetime':
        return { ...config, at: isoToDatetimeLocal(String(config.at ?? '')), friendIds: normalizeFriendIds(config.friendIds), friendNames }
      case 'daily':
        return { ...config, time: String(config.time ?? ''), friendIds: normalizeFriendIds(config.friendIds), friendNames }
      case 'weekly':
        return {
          ...config,
          time: String(config.time ?? ''),
          friendIds: normalizeFriendIds(config.friendIds),
          friendNames,
          weekdays: normalizeWeekdays(config.weekdays),
        }
      default:
        return { ...config }
    }
  })()
  const actions: ActionDraft[] = detail.actions.length === 0
    ? [newActionDraft()]
    : detail.actions.map((step) => {
        const keepRawParams = !['add_tag', 'start_scenario', 'common_action'].includes(step.type)
        const plainTextSend = step.type === 'send_message'
          && (step.params.messageType === undefined || step.params.messageType === 'text')
          && step.params.templateId === undefined
          && step.params.template_id === undefined
        return {
          key: ++actionKeySeed,
          sourceId: step.id,
          type: step.type,
          tagId: String(step.params.tagId ?? ''),
          message: plainTextSend ? String(step.params.content ?? '') : '',
          scenarioId: String(step.params.scenarioId ?? ''),
          commonActionId: String(step.params.commonActionId ?? ''),
          onFailure: step.onFailure === 'continue' ? 'continue' : 'stop',
          kept: keepRawParams ? { ...step.params } : undefined,
        }
      })
  return {
    name: typeof detail.name === 'string' ? detail.name : '',
    eventType: detail.eventType,
    keyword: detail.eventType === 'message_received' ? String(config.keyword ?? '') : '',
    condition: storedCondition.condition,
    conditionUnreadable: storedCondition.unreadable,
    triggerConfig,
    actions,
  }
}

/** 保存した時刻の表示（DETAIL-15）。分まであれば「いつ保存したか」は読める。 */
export const formatClock = (time: number): string =>
  Number.isFinite(time) ? formatTime(time) : '—'

/**
 * 「この内容で送る」実行前に確定した送信内容の控え。
 *
 * 画面の状態ではなくこの控えだけを送信に使い、送る直前にサーバー側の最新状態と照合して
 * 差分があれば送信せず 409 として扱う。
 */
export interface TestConfirmation {
  accountId: string
  draftId: string
  draftVersionId: string
  fingerprint: string
  /** 画面の入力とのずれを出すためだけの、すること部分の指紋。 */
  actionsFingerprint: string
  friendId: string
  contents: string[]
  effects: string[]
  /**
   * 確認画面で表示した共通アクションの版一覧。実行要求に添え、
   * 確認後に利用版が切り替わっていた場合に Worker 側で 409 停止させる。
   */
  commonActionExpectations: Array<{ stepId: string; commonActionId: string; versionId: string }>
  /**
   * この確認セッション専用の冪等キー。応答紛失後の再試行でも同じキーを送り、
   * 重複実行を防ぐ。確認ダイアログを開くたびに新しく発行する。
   */
  operationKey: string
}

/**
 * 受け付けた1人テストの実行記録。状態を日本語表示しつつ結果詳細へ遷移できるよう実行IDを保持する。
 */
export interface TestRunRecord {
  runId: string
  /** Worker が返したままの状態（queued/waiting/success/...）。 */
  status: string
  accountId: string
  at: number
}

/** 1人テストの実行状態を日本語へ変換する（生の英語ステータスは画面に出さない）。 */
export const TEST_RUN_STATUS_LABEL: Record<string, string> = {
  queued: '受け付け済み',
  running: '動いています',
  waiting: '待機中',
  success: '終わりました',
  partial: '一部だけ終わりました',
  // 失敗の文は立て直し方まで書く（error-copy-recovery-contract）。次の手は下の「実行の結果を見る」。
  failed: '失敗しました。実行の結果を見てください。',
  cancelled: '取りやめました',
  skipped_condition: '条件に外れて動きませんでした',
  busy: '混み合っています',
}

export const testRunStatusLabel = (status: string): string =>
  Object.prototype.hasOwnProperty.call(TEST_RUN_STATUS_LABEL, status) ? TEST_RUN_STATUS_LABEL[status] : '確認中'
