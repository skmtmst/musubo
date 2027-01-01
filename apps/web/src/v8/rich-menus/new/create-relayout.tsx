'use client'

import { createAreaDrafts, isAreaActionConfigured } from '@/components/rich-menus/action-drafts'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import type { RichMenuTemplate } from '@/lib/rich-menu-templates'
import type { Page } from './create-types'

type Areas = Page['areas']

/** 面の分け方を変える。同じ順番の面は、名前と押したときの動きを引き継ぐ。 */
export function relayoutAreas(areas: Areas, layout: RichMenuTemplate): Areas {
  return createAreaDrafts(layout).map((draft, index) => {
    const kept = areas[index]
    if (!kept) return { ...draft, id: crypto.randomUUID() }
    return { ...kept, boundsX: draft.boundsX, boundsY: draft.boundsY, boundsWidth: draft.boundsWidth, boundsHeight: draft.boundsHeight }
  })
}

/** 面が減って、決めた動きが消えるボタンの名前。 */
export function lostButtonNames(areas: Areas, layout: RichMenuTemplate): string[] {
  return areas.slice(layout.areas.length)
    .map((area, index) => ({ area, letter: String.fromCharCode(65 + layout.areas.length + index) }))
    .filter(({ area }) => isAreaActionConfigured(area))
    .map(({ area, letter }) => (area.label ? `${letter}「${area.label}」` : letter))
}

export function RelayoutConfirm({ layout, areas, onApply, onCancel }: {
  layout: RichMenuTemplate | null
  areas: Areas
  onApply: (layout: RichMenuTemplate) => void
  onCancel: () => void
}) {
  const names = layout ? lostButtonNames(areas, layout) : []
  return (
    <ConfirmDialog
      open={layout !== null}
      title="面の数を減らしますか？"
      description={`${names.join('・')}のボタンの動きは消えます。残る面の動きは、そのままです。`}
      confirmLabel="面を減らす"
      destructive
      onConfirm={layout ? () => onApply(layout) : undefined}
      onCancel={onCancel}
    />
  )
}
