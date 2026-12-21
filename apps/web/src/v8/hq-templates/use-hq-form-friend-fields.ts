'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { hqTemplatesApi, type TemplateType } from '@/lib/hq-templates-api'

type FriendFieldCatalogRow = {
  id: string
  name: string
  template_type?: string
  manual_assignment_allowed?: boolean | null
}

/** 統括の回答フォームで保存先に選べる統括の友だち情報欄（field_ref:<definitionId>）を揃える。 */
export function useHqFormFriendFields(type: TemplateType, loadSeq: number, catalog: ReadonlyArray<FriendFieldCatalogRow> | null) {
  const [reloadTick, setReloadTick] = useState(0)
  const [rows, setRows] = useState<FriendFieldCatalogRow[] | null>(null)

  useEffect(() => {
    if (type !== 'form') {
      setRows(null)
      return
    }
    let current = true
    void hqTemplatesApi.list('friend_field').then(
      (loaded) => { if (current) setRows(loaded) },
      () => { if (current) setRows(null) },
    )
    return () => { current = false }
  }, [type, loadSeq, reloadTick])

  const reloadFriendFieldCatalog = useCallback(() => {
    if (type === 'form') setReloadTick((value) => value + 1)
  }, [type])

  const friendFieldOptions = useMemo(() => {
    const merged = new Map<string, { id: string; name: string; ecIsMaster: boolean }>()
    const collect = (list: ReadonlyArray<FriendFieldCatalogRow> | null) => {
      for (const item of list ?? []) {
        if (item.template_type !== 'friend_field') continue
        const refId = `field_ref:${item.id}`
        if (!merged.has(refId)) {
          merged.set(refId, {
            id: refId,
            name: item.name,
            ecIsMaster: item.manual_assignment_allowed === false,
          })
        }
      }
    }
    collect(rows)
    collect(catalog)
    return [...merged.values()]
  }, [rows, catalog])

  return { friendFieldOptions, reloadFriendFieldCatalog }
}
