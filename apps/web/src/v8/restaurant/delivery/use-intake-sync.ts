'use client'

/*
 * 受付がそろうまでの読み直しと、［確かめました］の記録。
 * 読み直しは確認中のサービスがある間だけ短い間隔で行い、そろったら止める。
 */

import { useCallback, useEffect, useRef } from 'react'
import { ApiError } from '@/lib/api'
import {
  DELIVERY_SERVICE_LABELS,
  DELIVERY_SERVICES,
  restaurantDeliveryApi,
  type DeliveryIntakeAutoSendingData,
  type DeliveryOrdersData,
  type DeliveryService,
} from '@/lib/restaurant-delivery-api'
import type { DeliveryNoticeState } from './bulk-accept'
import { errorMessage } from './format'
import type { IntakeAction } from './intake-access'
import { intakeConflictNotice, intakeDirection, intakeSettledNotice } from './intake-sync'

/** 確認中の間の読み直しの間隔。 */
export const SYNC_POLL_MS = 5_000
/** 短い間隔で読むのは1分まで。まだそろわない時は、一覧の30秒ごとの読み直しに任せる。 */
export const SYNC_POLL_LIMIT = 12

export function isIntakeConflict(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && err.code === 'STALE_INTAKE'
}

/** 自動の再開を送っている間に押した時（409 INTAKE_AUTO_SENDING）。押したサービスの一部は送っていることがある。 */
export function intakeAutoSendingOf(err: unknown): DeliveryIntakeAutoSendingData | null {
  if (!(err instanceof ApiError) || err.status !== 409 || err.code !== 'INTAKE_AUTO_SENDING') return null
  const data = (err.data && typeof err.data === 'object' ? err.data : {}) as Partial<DeliveryIntakeAutoSendingData>
  const services = (value: unknown): DeliveryService[] => Array.isArray(value) ? value.filter((entry): entry is DeliveryService => DELIVERY_SERVICES.includes(entry as DeliveryService)) : []
  return {
    autoSending: services(data.autoSending),
    stopped: services(data.stopped),
    resumed: services(data.resumed),
    failed: Array.isArray(data.failed) ? data.failed.filter((entry) => DELIVERY_SERVICES.includes(entry?.service as DeliveryService)) : [],
    unsure: services(data.unsure),
    sync: data.sync && typeof data.sync === 'object' ? data.sync : {},
  }
}

/** data は、いま選んでいる店の物だけを渡す（切り替え中は null）。 */
export function useIntakeSync({ data, enabled, reload, notice, setNotice }: {
  data: DeliveryOrdersData | null
  enabled: boolean
  reload: (silent?: boolean) => Promise<DeliveryOrdersData | null>
  notice: DeliveryNoticeState | null
  setNotice: (notice: DeliveryNoticeState | null) => void
}) {
  /* 送り直し・状態の変化があれば版が変わるので、数え直す。 */
  const sendingKey = enabled && data
    ? data.services.filter((state) => state.sync === 'sending').map((state) => `${state.service}:${state.version ?? ''}`).join(',')
    : ''
  useEffect(() => {
    if (!sendingKey) return
    let ended = false
    let count = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    /* 返事を待ってから次を数える。遅い時に読み直しを重ねない。 */
    const next = () => {
      if (ended || count >= SYNC_POLL_LIMIT) return
      timer = setTimeout(() => {
        count += 1
        void reload(true).then(next, next)
      }, SYNC_POLL_MS)
    }
    next()
    return () => {
      ended = true
      clearTimeout(timer)
    }
  }, [sendingKey, reload])

  /* 「確認中です」の知らせは、そろったら置き換える。別の知らせに変わっていたら触らない。 */
  const waiting = useRef<{ notice: DeliveryNoticeState; services: DeliveryService[]; direction: IntakeAction; before: DeliveryOrdersData | null } | null>(null)
  const waitFor = useCallback((next: DeliveryNoticeState, services: DeliveryService[], direction: IntakeAction, before: DeliveryOrdersData | null) => {
    waiting.current = services.length > 0 ? { notice: next, services, direction, before } : null
    setNotice(next)
  }, [setNotice])
  useEffect(() => {
    const current = waiting.current
    if (!current || !data || notice !== current.notice || data === current.before) return
    const states = data.services.filter((state) => current.services.includes(state.service))
    if (states.some((state) => state.sync === 'sending' && intakeDirection(state, Date.now()) === current.direction)) return
    waiting.current = null
    const settled = states.length === current.services.length
      && states.every((state) => state.sync === 'confirmed' && intakeDirection(state, Date.now()) === current.direction)
    setNotice(settled ? intakeSettledNotice(current.direction, current.services) : null)
  }, [data, notice, setNotice])

  return waitFor
}

export function useIntakeCheck({ reload, setNotice }: {
  reload: (silent?: boolean) => Promise<DeliveryOrdersData | null>
  setNotice: (notice: DeliveryNoticeState | null) => void
}) {
  const live = useRef({ reload, setNotice })
  live.current = { reload, setNotice }

  /* isCurrent は、押した時と同じ店・同じ権限で画面を見ているか。離れていたら何も知らせない。 */
  return useCallback(async (accountId: string, service: DeliveryService, seen: { expectedVersion: number; checkMark: number }, isCurrent: () => boolean) => {
    const label = DELIVERY_SERVICE_LABELS[service]
    try {
      const result = await restaurantDeliveryApi.confirmIntakeChecked(accountId, service, seen)
      if (!isCurrent()) return
      await live.current.reload(true)
      if (!isCurrent()) return
      live.current.setNotice(result.sync === 'confirmed'
        ? { tone: 'success', text: `${label}の受付を確認済みにしました。` }
        : result.sync === 'needs_check'
          ? { tone: 'warn', text: `${label}の画面で確かめたことを記録しました。まだ確かめることが残っているので、案内をご覧ください。` }
          : { tone: 'info', text: `${label}の画面で確かめたことを記録しました。受付の状態はまだ確認中です。` })
    } catch (err) {
      if (!isCurrent()) return
      if (!(err instanceof ApiError)) {
        await live.current.reload(true)
        if (isCurrent()) live.current.setNotice({ tone: 'warn', text: `通信が途切れたため、${label}の確認を記録できたか分かりません。案内が残っていたら、もう一度［確かめました］を押してください。` })
        return
      }
      if (err.status !== 409) {
        live.current.setNotice({ tone: 'danger', text: errorMessage(err, '確かめたことを記録できませんでした。もう一度お試しください。') })
        return
      }
      const latest = await live.current.reload(true)
      if (!isCurrent()) return
      live.current.setNotice(err.code === 'INTAKE_SENDING'
        ? { tone: 'warn', text: `${label}へまだ送っている途中です。少し待ってから、もう一度${label}の画面で確かめてください。` }
        : err.code === 'NOTHING_TO_CHECK'
          ? { tone: 'info', text: `${label}には、確かめる必要のある操作がもうありません。` }
          /* 開いている間に停止の時間が過ぎた時。記録ではそろわないので、次に押す物が書かれたサーバーの文を出す。 */
          : err.code === 'INTAKE_AUTO_BLOCKED'
            ? { tone: 'warn', text: `${label}：${errorMessage(err, `停止の時間が過ぎています。${label}の画面で確かめ、［再開］を押してください。`)}` }
            /* 届いた操作を画面に記録できていない時。確かめただけではそろわないので、サーバーの文を出す。 */
            : err.code === 'INTAKE_REDO'
              ? { tone: 'warn', text: `${label}：${errorMessage(err, '送った操作がこの画面に記録できていません。配達サービスの画面で確かめ、もう一度［止める］か［再開］を押してください。')}` }
              : intakeConflictNotice([service], latest?.services ?? null))
    }
  }, [])
}
