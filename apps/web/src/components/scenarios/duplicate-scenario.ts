/*
 * シナリオの複製（★V8 一覧の「…→複製する」と詳細画面の「複製」で共用する手順）。
 *
 * 一覧からの複製は ★V8 の複製ダイアログ（）が入口。
 * 詳細画面（scenario-detail-client.tsx）には同じ手順がまだ内蔵されており、
 * 途中止まりの続きから再開する（duplicateRemainder）まで担っている。
 * どちらも、途中で止まったら作りかけのコピーを取り消す（discardPartialCopy）。
 * 一覧は「作りかけを続きから」を持たず、どこで止まったかと
 * 取り消せたかどうかを DuplicateAborted で伝える。
 *
 * 手順は詳細画面と同じ：
 *   1. 止めた状態のコピーを作る（isActive: false）
 *   2. 配信対象・終了後の処理を update で写す（create は受けない）
 *   3. 通を順に足す（まとめて入れる口が無い。時刻は方式に合う欄だけ送る）
 *   4. 開始のきっかけを写す
 *   5. アクションを写す（通にぶら下がるものは写した先の通へ張り替える）
 */
import { describeApiFailure } from '@/components/shared/api-error-message'
import type { DeliveryMode } from '@line-crm/shared'
import { api } from '@/lib/api'
import type { SegmentCondition } from '@/components/shared/condition-builder'
import type { ScenarioQuestion } from '@/components/scenarios/question-editor'

/** 複製が途中で止まったことを、作りかけのコピーと一緒に運ぶ印。 */
export class DuplicateAborted extends Error {
  constructor(
    /** 途中まで作成されたコピーのID（一覧には残る）。 */
    readonly copyId: string,
    /** どの段階で止まったか（運用者の言葉）。 */
    readonly stage: string,
    cause?: unknown,
    /** 作りかけのコピーを取り消せたか。false なら一覧に残っている。 */
    readonly discarded = false,
  ) {
    super(describeApiFailure(cause, '複製'))
  }
}

/** 作りかけのコピーを取り消す。取り消せたときだけ true。元のシナリオには触らない。 */
export async function discardPartialCopy(copyId: string): Promise<boolean> {
  try {
    return (await api.scenarios.delete(copyId)).success
  } catch {
    return false
  }
}

/** 作りかけのコピーを取り消したときに出す文。 */
export function duplicateDiscardedMessage(stage: string, reason: string): string {
  return `「${stage}」を写せなかったため、複製を取り消しました。${reason}`
}

/** 一覧で出す文。取り消せなかったときは、コピーが残っていることを伝える。 */
export function duplicateAbortedMessage(error: DuplicateAborted): string {
  return error.discarded
    ? duplicateDiscardedMessage(error.stage, error.message)
    : `複製が「${error.stage}」で止まりました。作成済みのコピーを一覧で確認してください。`
}

/*
 * 複製で送る時刻の欄は、配信方式ごとに必要なものだけにする。
 * 全部送ると口（validateStepSchedule）が余分な欄を見て 400 で止める
 * （詳細画面の stepScheduleForClone と同じ分け方）。
 */
function stepScheduleForClone(
  mode: DeliveryMode,
  step: { delayMinutes?: number | null; offsetDays?: number | null; offsetMinutes?: number | null; deliveryTime?: string | null },
): { delayMinutes?: number; offsetDays?: number; offsetMinutes?: number; deliveryTime?: string } {
  if (mode === 'relative') return { delayMinutes: step.delayMinutes ?? undefined }
  if (mode === 'elapsed') {
    return {
      offsetDays: step.offsetDays ?? 0,
      offsetMinutes: step.offsetMinutes ?? 0,
    }
  }
  return {
    offsetDays: step.offsetDays ?? 0,
    deliveryTime: step.deliveryTime ?? '09:00',
  }
}

/**
 * シナリオを丸ごと複製し、作ったコピーのIDを返す。
 * 途中で止まったら作りかけのコピーを取り消し、DuplicateAborted を投げる。
 *
 * @param sourceId 写す元のシナリオID
 * @param copyName コピーの名前（呼び出し側のダイアログが決める）
 * @param canWriteNow 実行直前の本人・セッション・対象を照合する口。未指定は従来どおり。
 */
export async function duplicateScenario(
  sourceId: string,
  copyName: string,
  canWriteNow?: () => boolean,
): Promise<string> {
  try {
    return await copyScenario(sourceId, copyName, canWriteNow)
  } catch (cause) {
    // 権限が変わったあとは消す操作も送らず、コピーが残っていることを伝える。
    if (!(cause instanceof DuplicateAborted) || (canWriteNow && !canWriteNow())) throw cause
    throw new DuplicateAborted(cause.copyId, cause.stage, cause, await discardPartialCopy(cause.copyId))
  }
}

async function copyScenario(sourceId: string, copyName: string, canWriteNow?: () => boolean): Promise<string> {
  const requireWrite = () => {
    if (canWriteNow && !canWriteNow()) throw new Error('権限が変わったため、複製を中止しました。')
  }
  requireWrite()
  const source = await api.scenarios.get(sourceId)
  requireWrite()
  if (!source.success) throw new Error(source.error)
  const scenario = source.data
  const steps = [...scenario.steps].sort((a, b) => a.stepOrder - b.stepOrder)
  const mode = scenario.deliveryMode ?? 'relative'

  // 1. 止めた状態のコピーを作る。作った直後に配信が始まると、確かめる前に届く。
  const created = await api.scenarios.create({
    name: copyName,
    description: scenario.description,
    triggerType: scenario.triggerType,
    triggerTagId: scenario.triggerTagId,
    lineAccountId: scenario.lineAccountId,
    isActive: false,
    deliveryMode: scenario.deliveryMode,
    allowConcurrent: scenario.allowConcurrent,
    folderId: scenario.folderId ?? null,
  })
  if (!created.success) throw new Error(created.error)
  const copyId = created.data.id

  // 2. 配信対象・終了後の処理。create は受けないので直後の update で入れる。
  try {
    requireWrite()
    const updated = await api.scenarios.update(copyId, {
      audienceCondition: scenario.audienceCondition ?? null,
      copiedFromScenarioId: sourceId,
      onCompleteMode: scenario.onCompleteMode ?? 'pause',
      onCompleteScenarioId: scenario.onCompleteScenarioId ?? null,
    })
    requireWrite()
    if (!updated.success) throw new Error(updated.error)
  } catch (cause) {
    throw new DuplicateAborted(copyId, 'シナリオ全体の設定（配信対象・終了後の処理）', cause)
  }

  // 3. 通を順に足す。途中で止めて通が欠けた別物の流れを残さない。
  const stepIdMap = new Map<string, string>()
  for (const step of steps) {
    const requireStepWrite = () => {
      try { requireWrite() } catch (cause) {
        throw new DuplicateAborted(copyId, `${step.stepOrder}通目のコピー`, cause)
      }
    }
    requireStepWrite()
    const copied = await api.scenarios
      .addStep(copyId, {
        stepOrder: step.stepOrder,
        ...stepScheduleForClone(mode, step),
        messageType: step.messageType,
        messageContent: step.messageContent,
        templateId: step.templateId ?? null,
        onReachTagId: step.onReachTagId ?? null,
        // 複製先でも同じところで止まる。止まる位置が変わると流れが別物になる。
        afterSend: step.afterSend ?? 'continue',
        targetCondition: (step.targetCondition as SegmentCondition | null) ?? null,
        copiedFromScenarioId: sourceId,
        question: (step.question as ScenarioQuestion | null) ?? null,
        isDraft: step.isDraft === true,
      })
      .catch((cause) => ({
        success: false as const,
        error: describeApiFailure(cause, '複製'),
      }))
    requireStepWrite()
    if (!copied.success) {
      throw new DuplicateAborted(copyId, `${step.stepOrder}通目のコピー`, new Error(copied.error))
    }
    stepIdMap.set(step.id, copied.data.id)
  }

  // 4. 開始のきっかけ。写さないと「複製したのに始まらない」コピーになる。
  try {
    requireWrite()
    const [sourceTriggers, copyTriggers] = await Promise.all([
      api.scenarios.triggers.list(sourceId),
      api.scenarios.triggers.list(copyId),
    ])
    requireWrite()
    if (!sourceTriggers.success) throw new Error(sourceTriggers.error)
    if (!copyTriggers.success) throw new Error(copyTriggers.error)
    const have = new Set(copyTriggers.data.map((t) => `${t.kind}:${t.tagId ?? ''}`))
    for (const trigger of sourceTriggers.data) {
      if (have.has(`${trigger.kind}:${trigger.tagId ?? ''}`)) continue
      requireWrite()
      const added = await api.scenarios.triggers.add(copyId, trigger.kind, trigger.tagId)
      requireWrite()
      if (!added.success) throw new Error(added.error)
    }
  } catch (cause) {
    throw new DuplicateAborted(copyId, '開始のきっかけ', cause)
  }

  // 5. アクション。通にぶら下がるものは写した先の通へ張り替える。
  try {
    requireWrite()
    const [sourceActions, copyActions] = await Promise.all([
      api.scenarios.actions.list(sourceId),
      api.scenarios.actions.list(copyId),
    ])
    requireWrite()
    if (!sourceActions.success) throw new Error(sourceActions.error)
    if (!copyActions.success) throw new Error(copyActions.error)
    const keyOf = (
      hook: string,
      stepId: string | null,
      choiceIndex: number | null,
      actionType: string,
      sortOrder: number,
    ) => `${hook}:${stepId ?? ''}:${choiceIndex ?? ''}:${actionType}:${sortOrder}`
    const have = new Set(
      copyActions.data.map((a) => keyOf(a.hook, a.stepId, a.choiceIndex, a.actionType, a.sortOrder)),
    )
    for (const action of sourceActions.data) {
      const mappedStepId = action.stepId === null ? null : stepIdMap.get(action.stepId) ?? null
      if (action.stepId !== null && mappedStepId === null) {
        // 写せなかった通にぶら下がるアクションは足さない。
        continue
      }
      const key = keyOf(action.hook, mappedStepId, action.choiceIndex, action.actionType, action.sortOrder)
      if (have.has(key)) continue
      requireWrite()
      const createdAction = await api.scenarios.actions.create(copyId, {
        hook: action.hook,
        stepId: mappedStepId,
        choiceIndex: action.choiceIndex,
        actionType: action.actionType,
        config: action.config,
        condition: action.condition,
        copiedFromScenarioId: sourceId,
        repeatOnRefire: action.repeatOnRefire,
        sortOrder: action.sortOrder,
      })
      requireWrite()
      if (!createdAction.success) throw new Error(createdAction.error)
      have.add(key)
    }
  } catch (cause) {
    throw new DuplicateAborted(copyId, 'アクション', cause)
  }

  return copyId
}
