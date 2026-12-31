'use client'

import { useCallback, useState, type ReactNode } from 'react'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { restaurantTestApi } from '@/lib/restaurant-test-api'

/*
 * Google とつなぐ前の確かめ（A04。Pen 1204-1205-guide-a04-a06-hours-gourmet.pen の③）。
 *
 * 予約枠・在庫の「営業時間」に手で時間を入れた店が Google とつなぐと、営業時間は Google の値に置き換わり、
 * 手では直せなくなる。つなぐ前にそのことを伝えて、続けるかを選んでもらう。
 * 手で入れた時間が無い店・確かめられなかったときは、今までどおりそのままつなぐ。
 */
export function useManualHoursConnectConfirm(accountId: string | null | undefined, storeId?: string | null): {
  /** つなぐ操作の前に呼ぶ。手で入れた時間があれば窓を出し、「つなぐ」で `proceed` を呼ぶ。 */
  confirmThenConnect: (proceed: () => void) => Promise<void>
  dialog: ReactNode
} {
  const [pending, setPending] = useState<{ proceed: () => void } | null>(null)
  const confirmThenConnect = useCallback(async (proceed: () => void) => {
    let manual = false
    try {
      let id = storeId ?? null
      if (!id && accountId) {
        const context = await restaurantTestApi.storeContext(accountId)
        id = context.success ? context.data.selectedStore?.id ?? null : null
      }
      if (id && accountId) {
        const hours = (await restaurantTestApi.openingHours(accountId, id)).data
        manual = hours.googleStatus === null && Boolean(hours.hours?.some(day => day.periods.length > 0))
      }
    } catch { manual = false }
    if (manual) setPending({ proceed })
    else proceed()
  }, [accountId, storeId])
  const dialog = pending ? (
    <ConfirmDialog
      open
      title="Googleとつなぎますか？"
      description="つなぐと、手で入れた営業時間はGoogleの営業時間に置き換わります。"
      confirmLabel="つなぐ"
      cancelLabel="キャンセル"
      onConfirm={() => { const { proceed } = pending; setPending(null); proceed() }}
      onCancel={() => setPending(null)}
    />
  ) : null
  return { confirmThenConnect, dialog }
}
