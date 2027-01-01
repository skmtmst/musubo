'use client'

import { api } from '@/lib/api'
import { isGroupResponse } from './create-draft'
import { savedSignature } from './create-hydration'
import type { Group, Page } from './create-types'

/**
 * 公開中のメニューを直すための控えを開く。LINE に出ている形は、公開し直すまで変わらない。
 * 控えの面とタブの番号は、元の番号に決まった印が付いた物。入力中の内容は、その番号へ付け替えて残す。
 */
export async function openWorkingCopy(group: Group, pages: Page[]): Promise<{ group: Group; pages: Page[]; signature: string; rename: (id: string) => string }> {
  const res = await api.richMenuGroups.openEdit(group.id, group.version)
  if (!res.success || !isGroupResponse(res.data)) throw new Error('公開中のメニューを直す準備ができませんでした。もう一度お試しください。')
  const copy = res.data
  const mark = copy.id.slice(0, copy.id.length - group.id.length)
  const known = new Set(copy.pages.flatMap((page) => [page.id, ...page.areas.map((area) => area.id)]))
  const rename = (id: string) => known.has(mark + id) ? mark + id : id
  return {
    group: copy, rename, signature: savedSignature(copy),
    pages: pages.map((page) => ({
      ...page, id: rename(page.id),
      areas: page.areas.map((area) => ({
        ...area, id: rename(area.id),
        actionData: typeof area.actionData?.targetPageId === 'string' ? { ...area.actionData, targetPageId: rename(area.actionData.targetPageId) } : area.actionData,
      })),
    })),
  }
}
