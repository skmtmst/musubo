import { logger } from '@line-crm/shared/server';
/*
 * シナリオのアクション。
 *
 * Lステップの「アクション設定」にあたる。発火する場所が3つある。
 *   step_sent          … その通を送ったあと
 *   scenario_completed … 最終コンテンツを配り終えたあと
 *   choice_selected    … 質問の選択肢が押されたとき
 *
 * どこから呼んでも同じ形で動かせるように、実行はこの1か所に置く。
 * 配信の本流（step-delivery）から呼ばれるので、**1つのアクションが失敗しても
 * 残りと配信そのものは続ける**。タグが1つ付かなかったせいでメッセージが
 * 止まるほうが、運用上はよほど困る。
 */
import {
  addTagToFriend,
  enrollFriendInScenario,
  getFriendFieldById,
  collectActionResources,
  findOtherTenantResource,
  isResourceInScenarioAccount,
  jstNow,
  ownedResourceCondition,
  sameTenantResourceCondition,
  allConditions,
  conditionHolds,
  abortFieldWriteUnless,
  canResumePreviousScenario,
  friendCanReadScenario,
  friendOfOwnerCondition,
  friendFieldValueStatements,
  validateFriendFieldValue,
  type PinnedScenarioAction,
  type ScenarioReferenceOwner,
  type WriteCondition,
} from '@line-crm/db'

import { detachTagAndFireSideEffects } from '../friends/friend-tag-attach/index.js'
import { LineClient } from '@line-crm/line-sdk'
import { sendScenarioMessages, type ScenarioRecipient } from '../../services/scenario-send.js'
import { AutomationActionError } from '../automations/automation-engine/index.js'
import { executeConfiguredAction } from '../../services/action-execution-context.js'
import type { AutomationActionExecutorDependencies } from '../automations/automation-action-executors/index.js'
import { runEventBookingAction, validEventBookingAction } from '../../services/event-booking-action.js'
import { matchesCondition, parseCondition } from '../../services/segment-query.js'

export type ScenarioActionHook = 'step_sent' | 'scenario_completed' | 'choice_selected'

export type ScenarioActionType =
  | 'tag'
  | 'friend_field'
  | 'support_mark'
  | 'scenario'
  | 'common_var'
  | 'send_message'
  | 'send_template'
  | 'reminder'
  | 'event_booking'

export interface ScenarioActionRow {
  id: string
  scenario_id: string
  hook: ScenarioActionHook
  step_id: string | null
  choice_index: number | null
  sort_order: number
  action_type: ScenarioActionType
  config_json: string
  condition_json: string | null
  repeat_on_refire: number
  /**
   * 「2回目以降は実行しない」の鍵（版固定の実行で使う）。版に固定された
   * アクションの `id` は版ごとに変わるので、そのまま鍵にすると
   * 「1回だけ」が「版ごとに1回」になる。公開時点の live のアクションIDを
   * 入れて、版をまたいでも同じ鍵にする。
   */
  fires_key?: string
}

/**
 * アクションが指す物の持ち主の店。null は全店共通（既定統括の物）。
 * 送信に使う店（accountId）と取り違えないよう、店の ID をそのままは受け取らない。
 */
export interface ActionReferenceOwner { readonly scenarioId: string; readonly ownerAccountId: string | null }

export interface RunActionRowsOptions {
  /**
   * 実行済み台帳をどちらで持つか。
   * - `live`   … scenario_action_fires（下書きのアクション行に外部キーで縛られる）
   * - `pinned` … scenario_pinned_action_fires（版固定の実行用。live 行が消えても書ける）
   */
  fires?: 'live' | 'pinned'
  /** 呼び出し元の工程キー。同じイベントの再送では予約を増やさない。 */
  sourceEventId?: string
  /** 送信に使う LINE 公式アカウント。 */
  accountId?: string | null
  /**
   * タグ・テンプレート・遷移先などを確かめる時の持ち主。渡さなければ accountId の店の物とみなす
   * （自動応答やフォームのように、設定の持ち主と送信する店がいつも同じ呼び出し）。
   */
  referenceOwner?: ActionReferenceOwner
  /** お客さまからの受信をその場で処理している時だけ、その時刻。 */
  customerReceivedAt?: string | null
  executorDependencies?: AutomationActionExecutorDependencies
}

/** config_json の形。action_type ごとに違う。 */
export interface TagActionConfig {
  op: 'add' | 'remove'
  tagIds: string[]
  /** タグフォルダを指定したとき、その中のタグを全部対象にする。 */
  folderId?: string | null
}
export interface FriendFieldActionConfig {
  fieldId: string
  op: 'set' | 'add' | 'sub' | 'clear'
  value: string
}
export interface SupportMarkActionConfig {
  /** null なら対応マークを外す。 */
  markId: string | null
}
export interface ScenarioActionConfig {
  op: 'start' | 'stop' | 'resume_previous'
  scenarioId?: string | null
  /**
   * start のとき、すでに読んだことがある人をどこから始めるか。
   *   from_start … 最初から
   *   from_read  … 読んだところから（再開）
   */
  restart?: 'from_start' | 'from_read'
  /** start のとき、いま読んでいるシナリオを控えて後で戻せるようにする。 */
  rememberPrevious?: boolean
}
export interface CommonVarActionConfig {
  varKey: string
  op: 'add' | 'sub'
  value: string
}

/**
 * 中身が埋まっているか。
 *
 * 画面はカードを1枚置いてから埋める作りなので、**埋まっていない状態でも
 * 保存できる**。そのまま実行すると「タグを1つも指定していないタグ操作」が
 * 黙って何もしないだけになり、設定したつもりで効いていないことに
 * 気づけない。実行の直前でここを見て、飛ばしたことをログに残す。
 *
 * 画面側もこれと同じ判定で「未完成」と出す（API が complete を返す）。
 */
export function isScenarioActionComplete(actionType: string, config: unknown): boolean {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) return false
  const c = config as Record<string, unknown>
  switch (actionType) {
    case 'tag':
      return (
        (c.op === 'add' || c.op === 'remove') &&
        ((Array.isArray(c.tagIds) && c.tagIds.length > 0) ||
          (typeof c.folderId === 'string' && c.folderId !== ''))
      )
    case 'friend_field':
      return (
        typeof c.fieldId === 'string' &&
        c.fieldId !== '' &&
        ['set', 'add', 'sub', 'clear'].includes(String(c.op))
      )
    case 'support_mark':
      // null は「対応マークを外す」という意味のある指定。
      return c.markId === null || (typeof c.markId === 'string' && c.markId !== '')
    case 'scenario':
      if (c.op === 'resume_previous') return true
      if (c.op === 'stop') return true
      return c.op === 'start' && typeof c.scenarioId === 'string' && c.scenarioId !== ''
    case 'common_var':
      return (
        typeof c.varKey === 'string' && c.varKey !== '' && (c.op === 'add' || c.op === 'sub')
      )
    case 'send_message':
      return typeof c.content === 'string' && c.content.trim() !== ''
    case 'send_template':
      return typeof c.templateId === 'string' && c.templateId !== ''
    case 'reminder':
      return typeof c.reminderId === 'string' && c.reminderId !== ''
    case 'event_booking':
      return validEventBookingAction(c)
    default:
      return false
  }
}

/** 参照の持ち主はシナリオの行から決めるので、呼び出し側からは渡せない。 */
export interface RunActionsInput extends Omit<RunActionRowsOptions, 'referenceOwner'> {
  scenarioId: string
  hook: ScenarioActionHook
  friendId: string
  stepId?: string | null
  choiceIndex?: number | null
}

export interface RunActionsResult {
  /** 実行したアクションの数。 */
  executed: number
  /** 条件に合わずに飛ばした数。 */
  skippedByCondition: number
  /** 「2回目以降は実行しない」で飛ばした数。 */
  skippedByOnce: number
  /** 失敗した数。失敗しても配信は続ける。 */
  failed: number
  /** 空き・申込なしは理由を記録し、この処理だけを止める。 */
  eventBookingFailure?: { code: string; reason: string }
  /** 中身が埋まっていないため飛ばした数。 */
  skippedIncomplete: number
  /** ブロック中のため送らなかった数。実行した数にも、1回だけの記録にも入れない。 */
  notSent?: number
  /**
   * このアクションでシナリオの購読状態を触ったか。
   * 呼び出し側（step-delivery）が、そのあとの進行判断に使う。
   */
  scenarioTouched: boolean
}

export async function loadScenarioActions(
  db: D1Database,
  input: RunActionsInput,
): Promise<ScenarioActionRow[]> {
  // step_id / choice_index は NULL のことがあるので IS 比較にする。
  // = で比べると NULL 同士が一致せず、シナリオ完了時のアクションが
  // 1つも拾えなくなる。
  const rows = await db
    .prepare(
      `SELECT id, scenario_id, hook, step_id, choice_index, sort_order,
              action_type, config_json, condition_json, repeat_on_refire
         FROM scenario_actions
        WHERE scenario_id = ?
          AND hook = ?
          AND step_id IS ?
          AND choice_index IS ?
        ORDER BY sort_order ASC, id ASC`,
    )
    .bind(input.scenarioId, input.hook, input.stepId ?? null, input.choiceIndex ?? null)
    .all<ScenarioActionRow>()
  return rows.results ?? []
}

/**
 * アクションを順に実行する。
 *
 * 並び順は画面で決めた順。タグを付けてから、そのタグを条件にした次の
 * アクションを動かす、という書き方ができるように、**逐次**で実行する。
 * 並列にすると同じ画面の見た目どおりに動かない。
 */
export async function runScenarioActions(
  db: D1Database,
  input: RunActionsInput,
): Promise<RunActionsResult> {
  let actions: ScenarioActionRow[]
  let referenceOwner: ActionReferenceOwner = { scenarioId: input.scenarioId, ownerAccountId: null }
  try {
    actions = await loadScenarioActions(db, input)
    if (actions.length > 0) {
      const scenario = await db.prepare('SELECT line_account_id FROM scenarios WHERE id = ?').bind(input.scenarioId)
        .first<{ line_account_id: string | null }>()
      referenceOwner = { scenarioId: input.scenarioId, ownerAccountId: scenario?.line_account_id ?? null }
    }
  } catch (err) {
    logger.error("services_scenario_actions_failed")
    return emptyActionsResult()
  }
  return runActionRows(db, actions, input.friendId, { ...input, referenceOwner })
}

/**
 * 版に固定されたアクションを、実行できる形へ直す。
 *
 * `id` は版所有のアクションID（ログ用）。「1回だけ」の鍵は公開時点の
 * live のアクションID（fires_key）を使う。版をまたいでも同じ鍵にする。
 */
export function pinnedActionsToRows(actions: PinnedScenarioAction[]): ScenarioActionRow[] {
  return actions.map((a) => ({
    id: a.id,
    fires_key: a.action_key,
    scenario_id: a.scenario_id,
    hook: a.hook as ScenarioActionHook,
    step_id: a.version_step_id,
    choice_index: a.choice_index,
    sort_order: a.sort_order,
    action_type: a.action_type as ScenarioActionType,
    config_json: a.config_json,
    condition_json: a.condition_json,
    repeat_on_refire: a.repeat_on_refire,
  }))
}

export interface RunPinnedActionsInput extends RunActionRowsOptions {
  /** 版に固定されたアクション一式（版の写しをそのまま渡す）。 */
  actions: PinnedScenarioAction[]
  hook: ScenarioActionHook
  friendId: string
  /** 版所有の通ID。通に紐づかないアクション（完了時など）は null。 */
  versionStepId?: string | null
  choiceIndex?: number | null
  /** 版の持ち主のシナリオの店。 */
  referenceOwner: ActionReferenceOwner
}

/**
 * 購読が固定している版のアクションだけを実行する。live の scenario_actions を読むと、公開後の追加・削除・変更が別の版の購読へ混入する。
 */
export async function runPinnedScenarioActions(
  db: D1Database,
  input: RunPinnedActionsInput,
): Promise<RunActionsResult> {
  const stepId = input.versionStepId ?? null
  const choiceIndex = input.choiceIndex ?? null
  const rows = pinnedActionsToRows(input.actions)
    .filter(
      (a) =>
        a.hook === input.hook &&
        (a.step_id ?? null) === stepId &&
        (a.choice_index ?? null) === choiceIndex,
    )
    .sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id))
  return runActionRows(db, rows, input.friendId, {
    ...input,
    fires: 'pinned',
    accountId: input.accountId ?? null,
  })
}

function emptyActionsResult(): RunActionsResult {
  return {
    executed: 0,
    skippedByCondition: 0,
    skippedByOnce: 0,
    failed: 0,
    skippedIncomplete: 0,
    scenarioTouched: false,
  }
}

/**
 * 並べたアクションを順に実行する。
 *
 * シナリオは `scenario_actions` の行を読んでここへ渡す。自動応答は
 * `auto_replies.actions_json` を読んで同じ形に組み立てて渡す。**実行そのものは
 * 1か所しかない。** 呼び出し元ごとに実装を分けると、タグ操作の細かい挙動
 * （フォルダ指定、条件付き、1回だけ）がすぐに食い違う。
 *
 * 並び順は画面で決めた順のまま逐次で動かす。タグを付けてから、そのタグを
 * 条件にした次のアクションを動かす、という書き方ができるようにするため。
 * 並列にすると画面の見た目どおりに動かない。
 *
 * 1つ失敗しても残りは続ける。タグが1つ付かなかったせいでメッセージが
 * 止まるほうが、運用上はよほど困る。
 */
export async function runActionRows(
  db: D1Database,
  actions: ScenarioActionRow[],
  friendId: string,
  options: RunActionRowsOptions = {},
): Promise<RunActionsResult> {
  const result = emptyActionsResult()
  if (actions.length === 0) return result

  const input = { friendId }
  const pinned = options.fires === 'pinned'

  for (const action of actions) {
    try {
      /*
       * 中身が埋まっていないアクションは実行しない。
       *
       * 「タグを1つも選んでいないタグ操作」を実行しても何も起きないが、
       * 設定したつもりで効いていないことに気づけない。飛ばしたことを
       * 残しておけば、あとから追える。
       */
      let parsedConfig: unknown
      try {
        parsedConfig = JSON.parse(action.config_json)
      } catch {
        logger.error("services_scenario_actions_failed")
        result.failed++
        continue
      }
      if (!isScenarioActionComplete(action.action_type, parsedConfig)) {
        logger.warn("services_scenario_actions_warn")
        result.skippedIncomplete++
        continue
      }

      if (action.repeat_on_refire === 0) {
        // 版固定の実行は、版の台帳と（版へ移す前に記録した）下書きの台帳を
        // 両方見る。片方だけ見ると、公開版へ移した瞬間に全員の「1回だけ」が
        // 戻ってしまう。
        const firesKey = action.fires_key ?? action.id
        const fired = pinned
          ? await db
              .prepare(
                `SELECT 1 AS ok FROM scenario_pinned_action_fires
                  WHERE action_key = ? AND friend_id = ?
                 UNION ALL
                 SELECT 1 AS ok FROM scenario_action_fires
                  WHERE action_id = ? AND friend_id = ?
                 LIMIT 1`,
              )
              .bind(firesKey, input.friendId, firesKey, input.friendId)
              .first<{ ok: number }>()
          : await db
              .prepare(`SELECT 1 AS ok FROM scenario_action_fires WHERE action_id = ? AND friend_id = ?`)
              .bind(action.id, input.friendId)
              .first<{ ok: number }>()
        if (fired) {
          result.skippedByOnce++
          continue
        }
      }

      const condition = parseCondition(action.condition_json)
      if (action.condition_json && !condition) {
        // 保存されている条件が読めない。全員に実行するより、飛ばして
        // ログに残すほうが安全側。
        logger.error("services_scenario_actions_failed")
        result.failed++
        continue
      }
      if (!(await matchesCondition(db, input.friendId, condition))) {
        result.skippedByCondition++
        continue
      }

      const touched = await executeAction(db, action, input.friendId, options)
      if (touched === 'not_sent') {
        result.notSent = (result.notSent ?? 0) + 1
        continue
      }
      if (touched) result.scenarioTouched = true
      result.executed++

      if (action.repeat_on_refire === 0) {
        const firesKey = action.fires_key ?? action.id
        await db
          .prepare(
            pinned
              ? `INSERT OR IGNORE INTO scenario_pinned_action_fires (action_key, friend_id, fired_at) VALUES (?, ?, ?)`
              : `INSERT OR IGNORE INTO scenario_action_fires (action_id, friend_id, fired_at) VALUES (?, ?, ?)`,
          )
          .bind(pinned ? firesKey : action.id, input.friendId, jstNow())
          .run()
      }
    } catch (err) {
      // 1つ失敗しても残りは続ける。配信も止めない。
      logger.error("services_scenario_actions_failed")
      result.failed++
      if (action.action_type === 'event_booking' && err instanceof Error && 'code' in err &&
        (err.code === 'event_booking_unavailable' || err.code === 'event_booking_missing')) {
        result.eventBookingFailure = { code: err.code, reason: err.message }
      }
    }
  }

  return result
}

/** アクションのメッセージも、シナリオから送る口を通す。送る中身と記録は、アクションの実行器の決まりのまま。 */
function sendThroughScenario(
  db: D1Database, recipient: ScenarioRecipient, dependencies: AutomationActionExecutorDependencies = {},
): AutomationActionExecutorDependencies {
  const create = dependencies.createLineClient ?? ((token: string) => new LineClient(token))
  return {
    ...dependencies,
    createLineClient: (token) => {
      const client = create(token)
      return {
        linkRichMenuToUser: (userId, menuId) => client.linkRichMenuToUser(userId, menuId),
        unlinkRichMenuFromUser: (userId) => client.unlinkRichMenuFromUser(userId),
        pushMessage: async (to, messages, retryKey) => {
          const sent = await sendScenarioMessages(db, recipient, messages, { via: 'push', client, to, retryKey })
          if (!sent) throw new AutomationActionError('line_request_rejected', '友だちのLINEアカウントでは、このシナリオを使えません', false)
          return sent.response
        },
      }
    },
  }
}

/** @returns シナリオの購読状態を触ったか。ブロック中で送らなかった時は `not_sent`。 */
async function executeAction(
  db: D1Database,
  action: ScenarioActionRow,
  friendId: string,
  options: RunActionRowsOptions = {},
): Promise<boolean | 'not_sent'> {
  const config = JSON.parse(action.config_json) as unknown
  const accountId = options.accountId ?? null
  // undefined は店が分からない呼び出し。推測で断らず、これまでの検査だけにする。
  const referenceAccountId = options.referenceOwner ? options.referenceOwner.ownerAccountId : options.accountId
  if (referenceAccountId !== undefined && action.action_type !== 'tag' && action.action_type !== 'scenario'
    && await findOtherTenantResource(db, referenceAccountId, collectActionResources(action.action_type, config))) {
    throw new Error('scenario action reference belongs to another tenant')
  }
  // 確かめてから書くまでの間に持ち主が変わっても使わないよう、書き込みの文にも同じ条件を付ける。
  const owner: ScenarioReferenceOwner | null = options.referenceOwner ? { scenarioId: options.referenceOwner.scenarioId }
    : options.accountId === undefined ? null : { accountId: options.accountId }
  // 友だちが別の統括の店へ移っていたら、参照する物が無いアクションでも友だちへ書かず、送らない。
  const friendAllowed = owner && friendOfOwnerCondition(friendId, owner)
  const numericEffectKey = action.repeat_on_refire === 0
    ? `once:${action.fires_key ?? action.id}`
    : options.sourceEventId ? JSON.stringify([options.sourceEventId, action.id]) : undefined

  switch (action.action_type) {
    case 'tag': {
      const c = config as TagActionConfig
      let refused = false
      for (const tagId of await resolveTagIds(db, c)) {
        // 別のアカウントのタグは飛ばす。ID を直接渡せば付けられる、という抜けを塞ぐ（画面で選べないだけでは足りない）。
        const onlyIf = owner ? ownedResourceCondition('tag', tagId, owner, friendId) : undefined
        if (c.op === 'remove') refused = Boolean((await detachTagAndFireSideEffects(db, friendId, tagId, numericEffectKey ? `${numericEffectKey}:remove:${tagId}` : undefined, onlyIf)).refused) || refused
        else if (!await addTagToFriend(db, friendId, tagId, { onlyIf }) && onlyIf) refused = !await conditionHolds(db, onlyIf) || refused
      }
      // 使えるタグは全部動かした上で失敗にする。「1回だけ」の控えを使わず、使えるようになれば次に動く。
      if (refused) throw new Error('tag is no longer available')
      return false
    }

    case 'friend_field': {
      const c = config as FriendFieldActionConfig
      await applyFriendField(db, friendId, c, numericEffectKey, owner && c.fieldId ? sameTenantResourceCondition('friend_field', c.fieldId, owner, friendId) : null)
      return false
    }

    case 'support_mark': {
      const c = config as SupportMarkActionConfig
      const onlyIf = owner && c.markId ? sameTenantResourceCondition('support_mark', c.markId, owner, friendId) : allConditions(friendAllowed)
      const { meta } = await db
        .prepare(`UPDATE friends SET support_mark_id = ?, updated_at = ? WHERE id = ? AND ${onlyIf.sql}`)
        .bind(c.markId ?? null, jstNow(), friendId, ...onlyIf.binds)
        .run()
      if (!meta?.changes && !await conditionHolds(db, onlyIf)) throw new Error('support mark is no longer available')
      return false
    }

    case 'scenario': {
      const c = config as ScenarioActionConfig
      // 遷移先が別の LINE 公式アカウントのシナリオなら動かさない。ID を
      // 直接渡せば他アカウントの人を動かせる、という抜けを塞ぐ。
      if (
        c.scenarioId && referenceAccountId !== undefined &&
        !(await isResourceInScenarioAccount(db, 'scenario', c.scenarioId, referenceAccountId))
      ) {
        throw new Error('scenario is no longer available')
      }
      await runScenarioOp(db, friendId, action.scenario_id, c, owner && ((id) => ownedResourceCondition('scenario', id, owner, friendId)), options.sourceEventId)
      return true
    }

    case 'common_var': {
      await applyCommonVar(db, friendId, config as CommonVarActionConfig, numericEffectKey, allConditions(friendAllowed))
      return false
    }

    case 'send_template':
    case 'send_message':
    case 'event_booking':
    case 'reminder': {
      if (friendAllowed && !await conditionHolds(db, friendAllowed)) throw new Error('friend belongs to another tenant')
      const c = config as Record<string, unknown>
      const type = action.action_type === 'reminder'
        ? (c.op === 'stop' || c.op === 'cancel' ? 'stop_reminder' : 'start_reminder')
        : action.action_type === 'event_booking' ? 'event_booking' : 'send_message'
      const outcome = await executeConfiguredAction(db, { friendId, accountId, source: 'scenario-action',
        sourceEventId: options.sourceEventId ?? (action.repeat_on_refire === 0 ? `once:${action.fires_key ?? action.id}` : crypto.randomUUID()),
        actionId: action.id, type, params: c, customerReceivedAt: options.customerReceivedAt,
        writeGuard: options.referenceOwner ? friendAllowed ?? undefined : undefined,
        dependencies: options.referenceOwner
          ? sendThroughScenario(db, { scenarioId: options.referenceOwner.scenarioId, friendId }, options.executorDependencies)
          : options.executorDependencies })
      return outcome?.notSent ? 'not_sent' : false
    }
    default: {
      const exhaustive: never = action.action_type
      throw new Error(`Unknown action type: ${String(exhaustive)}`)
    }
  }
}

/**
 * タグフォルダ指定なら、その中のタグを全部返す。
 */
async function resolveTagIds(
  db: D1Database,
  c: TagActionConfig,
): Promise<string[]> {
  const ids = new Set<string>(Array.isArray(c.tagIds) ? c.tagIds : [])
  if (c.folderId) {
    const rows = await db
      .prepare(`SELECT id FROM tags WHERE group_id = ?`)
      .bind(c.folderId)
      .all<{ id: string }>()
    for (const row of rows.results ?? []) ids.add(row.id)
  }
  return [...ids]
}

/**
 * 友だち情報欄を書き換える。
 *
 * 加算・減算は数として扱う。値が数でなければ 0 とみなす。ここで例外にすると、
 * 1人ぶんの値が壊れているだけで以降の配信が全部止まる(呼び出し側が
 * 失敗数に数え、残りのアクションと配信は続ける)。
 *
 * 書き込む値は項目の型で検証し、合わなければ保存せず例外にする。
 * 設定値が型に合わないまま配信されると、不正値が情報欄へ残るため。
 */
async function applyFriendField(
  db: D1Database,
  friendId: string,
  c: FriendFieldActionConfig,
  effectKey: string | undefined,
  onlyIf: WriteCondition | null,
): Promise<void> {
  if (!c.fieldId) throw new Error('friend_field action requires fieldId')
  const target = await getFriendFieldById(db, c.fieldId)
  if (!target) throw new Error(`friend_field action: field not found: ${c.fieldId}`)

  if (c.op === 'clear') {
    await db.batch([
      ...(onlyIf ? [abortFieldWriteUnless(db, c.fieldId, onlyIf)] : []),
      db.prepare(`DELETE FROM friend_field_values WHERE friend_id = ? AND field_id = ?`).bind(friendId, c.fieldId),
    ])
    return
  }

  let raw: unknown = c.value ?? ''
  if (c.op === 'add' || c.op === 'sub') {
    const current = await db
      .prepare(`SELECT value FROM friend_field_values WHERE friend_id = ? AND field_id = ?`)
      .bind(friendId, c.fieldId)
      .first<{ value: string | null }>()
    const base = Number(current?.value ?? 0)
    const delta = Number(c.value ?? 0)
    const safeBase = Number.isFinite(base) ? base : 0
    const safeDelta = Number.isFinite(delta) ? delta : 0
    raw = String(c.op === 'add' ? safeBase + safeDelta : safeBase - safeDelta)
  }

  const checked = validateFriendFieldValue(target, raw)
  if (!checked.ok) throw new Error(`invalid friend field value: ${checked.error}`)
  const input = { friendId, fieldId: c.fieldId, value: checked.value, updatedBy: 'scenario', field: target }
  const statements = [...(onlyIf ? [abortFieldWriteUnless(db, c.fieldId, onlyIf)] : []), ...friendFieldValueStatements(db, input)]
  if (effectKey && (c.op === 'add' || c.op === 'sub')) await commitNumericEffect(db, friendId, effectKey, statements)
  else await db.batch(statements)
}

/**
 * シナリオの購読を動かす。
 *
 * start のとき rememberPrevious が立っていれば、いま読んでいるシナリオを
 * 控えてから移す。控えた先が「1つ前のシナリオを再開」で戻ってくる。
 * guard は、動かすシナリオごとに、書き込む瞬間にも成り立っていなければならない条件を返す。
 * 持ち主の決まりが無い呼び出し（フォーム）だけが null を渡す。書き忘れないよう、省けない引数にする。
 */
export async function runScenarioOp(
  db: D1Database,
  friendId: string,
  currentScenarioId: string,
  c: ScenarioActionConfig,
  guard: ((scenarioId: string) => WriteCondition) | null,
  sourceEventId?: string,
): Promise<void> {
  const now = jstNow()

  if (c.op === 'stop') {
    const targetId = c.scenarioId || currentScenarioId
    const onlyIf = allConditions(guard?.(targetId))
    const { meta } = await db
      .prepare(
        `UPDATE friend_scenarios SET confirmation_revision = confirmation_revision + 1, status = 'paused', updated_at = ?
          WHERE friend_id = ? AND scenario_id = ? AND status IN ('active','delivering') AND ${onlyIf.sql}`,
      )
      .bind(now, friendId, targetId, ...onlyIf.binds)
      .run()
    if (!meta?.changes && !await conditionHolds(db, onlyIf)) throw new Error('シナリオを止められませんでした')
    return
  }

  if (c.op === 'resume_previous') {
    await resumePreviousScenario(db, friendId, currentScenarioId)
    return
  }

  // start
  if (!c.scenarioId) throw new Error('scenario action requires scenarioId to start')
  const onlyIf = allConditions(guard?.(c.scenarioId), friendCanReadScenario(friendId, c.scenarioId))

  let previousScenarioId: string | null = null
  if (c.rememberPrevious) {
    const running = await db
      .prepare(
        `SELECT scenario_id FROM friend_scenarios
          WHERE friend_id = ? AND scenario_id != ? AND status IN ('active','delivering')
          ORDER BY updated_at DESC LIMIT 1`,
      )
      .bind(friendId, c.scenarioId)
      .first<{ scenario_id: string }>()
    previousScenarioId = running?.scenario_id ?? null
  }

  // 元の購読を止めるのは、移動先への登録が成功した後だけ。
  const transitionCondition = (id: string, fromRead: boolean): WriteCondition => ({
    sql: `EXISTS(SELECT 1 FROM friend_scenarios target JOIN scenarios s ON s.id=target.scenario_id
      WHERE target.id=? AND ${fromRead ? "target.status='active' AND target.updated_at=?" : "target.status IN ('active','delivering')"}
      AND target.previous_scenario_id IS ? AND s.is_active=1 AND s.current_published_version_id IS NOT NULL) AND ${onlyIf.sql}`,
    binds: [id, ...(fromRead ? [now] : []), previousScenarioId, ...onlyIf.binds],
  })
  const pausePrevious = (condition: WriteCondition) => previousScenarioId ? [db.prepare(
    `UPDATE friend_scenarios SET confirmation_revision = confirmation_revision + 1, status='paused', updated_at=?
      WHERE friend_id=? AND scenario_id=? AND status IN ('active','delivering')
        AND json(CASE WHEN ${condition.sql} THEN '{}' ELSE 'SCENARIO_NOT_STARTED' END) IS NOT NULL`,
  ).bind(now, friendId, previousScenarioId, ...condition.binds)] : []

  if (c.restart === 'from_read') {
    // 「読んだところから」。止まっている行があれば起こすだけで済む。
    const paused = await db
      .prepare(
        `SELECT id FROM friend_scenarios
          WHERE friend_id = ? AND scenario_id = ? AND status = 'paused' LIMIT 1`,
      )
      .bind(friendId, c.scenarioId)
      .first<{ id: string }>()
    if (paused) {
      const available = await db.prepare(`SELECT 1 FROM scenarios WHERE id=? AND is_active=1 AND current_published_version_id IS NOT NULL`)
        .bind(c.scenarioId).first()
      if (!available) throw new Error('移動先のシナリオを開始できませんでした。元のシナリオは継続しています')
      const transitioned = transitionCondition(paused.id, true)
      const [moved] = await db.batch([
        db.prepare(`UPDATE friend_scenarios SET confirmation_revision = confirmation_revision + 1, status='active', previous_scenario_id=COALESCE(?,previous_scenario_id), updated_at=?
          WHERE id=? AND status='paused' AND EXISTS(SELECT 1 FROM scenarios WHERE id=? AND is_active=1 AND current_published_version_id IS NOT NULL) AND ${onlyIf.sql}`)
          .bind(previousScenarioId, now, paused.id, c.scenarioId, ...onlyIf.binds),
        ...pausePrevious(transitioned),
      ])
      if (!moved?.meta?.changes) throw new Error('移動先のシナリオを開始できませんでした。元のシナリオは継続しています')
      return
    }
  }

  const enrollmentId = sourceEventId ? `scenario-action:${JSON.stringify([friendId, sourceEventId, c.scenarioId])}` : undefined
  const enrolled = await enrollFriendInScenario(db, friendId, c.scenarioId, enrollmentId, {
    replacingScenarioId: previousScenarioId, restart: c.restart !== 'from_read', onlyIf,
  })
  if (!enrolled) {
    // 元々稼働中の同じ購読は重複開始。新しい移動とは扱わない。
    const active = await db.prepare(`SELECT 1 FROM friend_scenarios WHERE friend_id=? AND scenario_id=? AND status IN ('active','delivering')`)
      .bind(friendId, c.scenarioId).first()
    if (active && !previousScenarioId && await conditionHolds(db, onlyIf)) return
    throw new Error('移動先のシナリオを開始できませんでした。元のシナリオは継続しています')
  }
  if (previousScenarioId) {
    const transitioned = transitionCondition(enrolled.id, false)
    const [moved] = await db.batch([
      db.prepare(`UPDATE friend_scenarios SET confirmation_revision = confirmation_revision + 1, previous_scenario_id=COALESCE(?,previous_scenario_id)
        WHERE id=? AND status IN ('active','delivering') AND EXISTS(SELECT 1 FROM scenarios WHERE id=? AND is_active=1 AND current_published_version_id IS NOT NULL)`)
        .bind(previousScenarioId, enrolled.id, c.scenarioId),
      ...pausePrevious(transitioned),
    ])
    if (!moved?.meta?.changes) throw new Error('移動先のシナリオを開始できませんでした。元のシナリオは継続しています')
  }
}

/**
 * 割り込む前に読んでいたシナリオへ戻す。
 *
 * 戻り先は friend_scenarios.previous_scenario_id に控えてある。控えが無ければ
 * 何もしない。**適当なシナリオを選んで再開しない**。意図しない配信が始まる。
 * 友だち・いまのシナリオ・戻り先のどれかが別の統括の物なら、書かずに例外にする。
 */
export async function resumePreviousScenario(
  db: D1Database,
  friendId: string,
  currentScenarioId: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT previous_scenario_id FROM friend_scenarios
        WHERE friend_id = ? AND scenario_id = ?
        ORDER BY updated_at DESC LIMIT 1`,
    )
    .bind(friendId, currentScenarioId)
    .first<{ previous_scenario_id: string | null }>()
  const previousId = row?.previous_scenario_id ?? null
  if (!previousId) return false

  const onlyIf = canResumePreviousScenario(friendId, currentScenarioId, previousId)
  const updated = await db
    .prepare(
      `UPDATE friend_scenarios SET confirmation_revision = confirmation_revision + 1, status = 'active', updated_at = ?
        WHERE friend_id = ? AND scenario_id = ? AND status = 'paused' AND ${onlyIf.sql}`,
    )
    .bind(jstNow(), friendId, previousId, ...onlyIf.binds)
    .run()
  if (updated.meta?.changes) return true
  if (!await conditionHolds(db, onlyIf)) throw new Error('前のシナリオを再開できませんでした')
  return false
}

/**
 * 共通情報の加算・減算。在庫や残席のような、店ぜんたいで1つの数に使う。
 *
 * 読み→計算→書き込みを分けると、同時実行で片方の増減が消える。
 * 読み直しの再試行で吸収する作りも、上限を使い切ると失敗として
 * 握りつぶされ、加減算が永久に消える。そこで値・版番号・履歴を
 * 1つの batch で書き、計算は SQL の中で今の値に足す。D1 の batch は
 * 原子的なので、並んだ更新は必ず1件ずつ順に当たり、負けも再試行も
 * 上限もない。版番号と履歴を進めるのは画面編集・予約適用と同じ契約
 * にするためで、古い版のままの上書きを防ぐ。
 *
 * 数の読み方は SQLite の数値化に従う。整数・小数・空・ただの文字は
 * 従来どおり（文字は0とみなす）。'12abc' のような先頭数字つき文字列は
 * 先頭の数として読む点だけ、従来の Number 扱いと違う。
 */
async function applyCommonVar(
  db: D1Database,
  friendId: string,
  c: CommonVarActionConfig,
  effectKey: string | undefined,
  onlyIf: WriteCondition,
): Promise<void> {
  if (!c.varKey) throw new Error('common_var action requires varKey')
  const delta = Number(c.value ?? 0)
  const safeDelta = Number.isFinite(delta) ? delta : 0
  const signed = c.op === 'add' ? safeDelta : -safeDelta
  const now = jstNow()
  const statements = [
    db.prepare(
      `UPDATE common_vars
          SET value = CASE
                WHEN (COALESCE(CAST(value AS REAL), 0.0) + ?)
                   = CAST(COALESCE(CAST(value AS REAL), 0.0) + ? AS INTEGER)
                THEN CAST(CAST(COALESCE(CAST(value AS REAL), 0.0) + ? AS INTEGER) AS TEXT)
                ELSE CAST(COALESCE(CAST(value AS REAL), 0.0) + ? AS TEXT)
              END,
              version = version + 1,
              updated_at = ?
        WHERE var_key = ?
          AND line_account_id = (SELECT line_account_id FROM friends WHERE id = ?)
          AND archived_at IS NULL AND ${onlyIf.sql}`,
    ).bind(signed, signed, signed, signed, now, c.varKey, friendId, ...onlyIf.binds),
    // 履歴は更新後の行から取るので、版・値・名前が今の行と必ず一致する。
    // 既存の履歴に欠番があっても、負けた側が誤った行を補うことはない。
    // batch が原子的なので、敗者がいることもない。
    db.prepare(
      `INSERT INTO common_var_versions
         (id, common_var_id, version_no, name, value, memo, change_reason, actor_id, created_at)
       SELECT ?, cv.id, cv.version, cv.name, cv.value, cv.memo, ?, NULL, ?
         FROM common_vars cv
        WHERE cv.var_key = ?
          AND cv.line_account_id = (SELECT line_account_id FROM friends WHERE id = ?)
          AND cv.archived_at IS NULL AND ${onlyIf.sql}`,
    ).bind(
      crypto.randomUUID(),
      c.op === 'add' ? 'シナリオ加算' : 'シナリオ減算',
      now,
      c.varKey,
      friendId,
      ...onlyIf.binds,
    ),
  ]
  if (effectKey) {
    await commitNumericEffect(db, friendId, effectKey, statements, {
      sql: `EXISTS(SELECT 1 FROM common_vars WHERE var_key=?
        AND line_account_id=(SELECT line_account_id FROM friends WHERE id=?) AND archived_at IS NULL) AND ${onlyIf.sql}`,
      binds: [c.varKey, friendId, ...onlyIf.binds],
    })
  } else {
    const results = await db.batch(statements)
    if ((results[0]?.meta?.changes ?? 0) === 0) throw new Error(`common_var not found: ${c.varKey}`)
  }
}

/** DB内の数値更新と受領記録を同じbatchへ入れる。工程記録を失っても加算し直さない。 */
async function commitNumericEffect(
  db: D1Database, friendId: string, effectKey: string, statements: D1PreparedStatement[],
  onlyIf?: WriteCondition,
): Promise<void> {
  const sourceId = JSON.stringify([friendId, effectKey])
  const recorded = () => db.prepare('SELECT 1 FROM audit_events WHERE source_kind=? AND source_id=?')
    .bind('scenario_numeric_action', sourceId).first()
  if (await recorded()) return
  try {
    const results = await db.batch([
      db.prepare(`INSERT INTO audit_events(id,source_kind,source_id,tenant_id,line_account_id,category,actor_role,action,target_kind,target_id,result)
        SELECT ?,'scenario_numeric_action',?,COALESCE(a.tenant_id,'00000000-0000-4000-8000-000000000001'),f.line_account_id,
          'business','system','scenario.numeric','friend',f.id,'success'
        FROM friends f LEFT JOIN line_accounts a ON a.id=f.line_account_id WHERE f.id=?${onlyIf ? ` AND json(CASE WHEN ${onlyIf.sql} THEN '{}' ELSE 'MISSING_COMMON_VAR' END) IS NOT NULL` : ''}`)
        .bind(crypto.randomUUID(), sourceId, friendId, ...(onlyIf?.binds ?? [])),
      ...statements,
    ])
    if (onlyIf && !results[0]?.meta?.changes) throw new Error('common_var not found')
  } catch (error) {
    // 同じ出来事の並行実行だけは成功済みとして収束する。その他のDB失敗は返す。
    if (!await recorded()) throw error
  }
}
