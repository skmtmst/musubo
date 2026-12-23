'use client'

import MediaSlot from '@/components/shared/media-slot'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import {
api
} from '@/lib/api'
import type { RichMenuCreateHost } from '@/lib/rich-menu-create-host'
import {
RICH_MENU_DIMENSIONS
} from '@line-crm/shared'
import {
BookOpen
} from 'lucide-react'
import type { Dispatch,SetStateAction } from 'react'
import { type Group,type Page,type PendingImage } from './create-types'
import styles from '../../../app/rich-menus/new/create-v8.module.css'
import Button from '@/components/shared/button'
import { ImageCropPanel } from './image-crop'
import { CROP_SOURCE_MAX_BYTES } from './image-crop-model'
import type { ImageCrop } from './use-image-crop'

type Guide = { left: number; top: number; width: number; height: number }

/** 1MB 以下にするため画質を下げたときの知らせ（止めずに知らせる）。 */
function SoftNotice({ crop, index }: { crop: ImageCrop; index: number }) {
  if (!crop.softened(index)) return null
  return (
    <div className={styles.softNotice} role="status">
      <p className={styles.softNoticeTitle}>文字がぼやけるかもしれません</p>
      <span>LINE の決まりの重さに収めるため画質を下げました。決まった画像で文字が読めるか見てください。</span>
      <span className={styles.softNoticeActions}>
        <Button type="button" variant="primary" size="compact" onClick={() => crop.dismissSoftened(index)}>このまま使う</Button>
        {crop.canAdjust(index) ? <Button type="button" size="compact" onClick={() => crop.adjust(index)}>範囲を調整する</Button> : null}
      </span>
    </div>
  )
}

type GetSlotImageContext = {
  accountId: string | null
  group: Group | null
  host: RichMenuCreateHost | undefined
  imageVersion: number
  pages: Page[]
  pendingImages: (PendingImage | null)[]
}

export function getSlotImage({ accountId, group, host, imageVersion, pages, pendingImages }: GetSlotImageContext, index: number): { src: string; name: string; dims: { w: number; h: number } | null; kb: number | null; removable: boolean } | null {
    if (!group) {
      const image = pendingImages[index]
      if (!image) return null
      if (image.media && accountId) {
        return {
          src: api.media.contentUrl(image.media.id, accountId),
          name: image.media.filename,
          dims: image.media.width && image.media.height ? { w: image.media.width, h: image.media.height } : null,
          kb: image.media.sizeBytes !== undefined ? Math.round(image.media.sizeBytes / 1024) : null,
          removable: true,
        }
      }
      if (image.url && image.file) {
        return { src: image.url, name: image.file.name, dims: image.dims, kb: Math.round(image.file.size / 1024), removable: true }
      }
      return null
    }
    const page = pages[index]
    if (!page?.imageR2Key) return null
    const baseUrl = host ? host.imageUrl(page.imageR2Key) : api.richMenuGroups.imageUrl(page.imageR2Key)
    return {
      src: host ? baseUrl : `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}v=${imageVersion}`,
      name: '登録した画像',
      dims: null,
      kb: null,
      removable: false,
    }
  }

type RenderSingleImageSlotContext = {
  accountId: string | null
  busy: boolean
  clearPendingImage: (index: number) => void
  crop: ImageCrop
  cropError?: string | null
  guidesFor: (index: number) => Guide[]
  host: RichMenuCreateHost | undefined
  setImageGuideOpen: Dispatch<SetStateAction<boolean>>
  setImagePickTarget: Dispatch<SetStateAction<number>>
  setMediaPickerOpen: Dispatch<SetStateAction<boolean>>
  size: "large" | "compact"
  slotImage: (index: number) => { src: string; name: string; dims: { w: number; h: number; } | null; kb: number | null; removable: boolean; } | null
}

export function renderSingleImageSlot({ accountId, busy, clearPendingImage, crop, cropError, guidesFor, host, setImageGuideOpen, setImagePickTarget, setMediaPickerOpen, size, slotImage }: RenderSingleImageSlotContext) {
    const dims = RICH_MENU_DIMENSIONS[size]
    const image = slotImage(0)
    const imageOk = image?.dims ? image.dims.w === dims.width && image.dims.h === dims.height : null
    const canPick = Boolean(accountId) || Boolean(host)
    const canEdit = canPick && !busy
    const guideLink = (
      <button type="button" className={styles.guideLink} onClick={() => setImageGuideOpen(true)}>
        <BookOpen size={16} aria-hidden />画像の作り方（大きさ・押しやすい余白）
      </button>
    )
    if (crop.open?.index === 0) {
      return (
        <>
          <ImageCropPanel crop={crop} dims={dims} guides={guidesFor(0)} disabled={!canEdit} error={cropError} />
          {guideLink}
        </>
      )
    }
    return (
      <>
        <div className={styles.imageRow}>
          <div className={styles.imageSlot}>
            <SaveErrorField names={["src","image?.src"]}><MediaSlot
              size="compact"
              fit="contain"
              previewActionsBelow
              title="画像を追加"
              previewAlt={image ? `選択中の画像: ${image.name}` : undefined}
              value={image?.src ?? null}
              accept="image/png,image/jpeg"
              maxBytes={CROP_SOURCE_MAX_BYTES}
              aspectRatio={`${dims.width} / ${dims.height}`}
              disabled={!canEdit || crop.working}
              removable={Boolean(image?.removable)}
              replaceLabel="選び直す"
              extraActions={crop.canAdjust(0) ? [{ label: '範囲を調整する', onClick: () => { if (canEdit) crop.adjust(0) } }] : undefined}
              onFile={(file) => { if (canEdit) void crop.start(0, file) }}
              onRemove={() => { if (canEdit) { crop.forget(0); clearPendingImage(0) } }}
              onMediaPick={host || !accountId || busy ? undefined : () => { if (!busy) { setImagePickTarget(0); setMediaPickerOpen(true) } }}
            /></SaveErrorField>
          </div>
          <div className={styles.imageMeta}>
            {image ? (
              <>
                <span className="font-semibold text-ink">{image.name}</span>
                <span className={imageOk === true ? styles.imageMetaOk : undefined}>
                  {image.dims ? `${image.dims.w}×${image.dims.h}・` : ''}
                  {image.kb !== null ? `${image.kb}KB` : ''}
                  {imageOk === true ? '・大きさは合っています' : imageOk === false ? '・大きさが合いません' : ''}
                </span>
              </>
            ) : null}
            {guideLink}
          </div>
        </div>
        <SoftNotice crop={crop} index={0} />
        {imageOk === false ? (
          <p className={styles.fieldError} role="alert">
            画像の大きさが合いません。{dims.width}×{dims.height}px の画像を選んでください。
          </p>
        ) : null}
      </>
    )
  }

type RenderTabSlotContext = {
  accountId: string | null
  busy: boolean
  clearPendingImage: (index: number) => void
  crop: ImageCrop
  group: Group | null
  host: RichMenuCreateHost | undefined
  pages: Page[]
  setImagePickTarget: Dispatch<SetStateAction<number>>
  setMediaPickerOpen: Dispatch<SetStateAction<boolean>>
  size: "large" | "compact"
  slotImage: (index: number) => { src: string; name: string; dims: { w: number; h: number; } | null; kb: number | null; removable: boolean; } | null
  tabNameAt: (index: number) => string
}

export function renderTabSlot({ accountId, busy, clearPendingImage, crop, group, host, pages, setImagePickTarget, setMediaPickerOpen, size, slotImage, tabNameAt }: RenderTabSlotContext, index: number) {
    const dims = RICH_MENU_DIMENSIONS[size]
    const image = slotImage(index)
    const imageOk = image?.dims ? image.dims.w === dims.width && image.dims.h === dims.height : null
    const tabName = group ? pages[index]?.name ?? '' : tabNameAt(index)
    const unsaved = Boolean(group && !host && pages[index]?.id.startsWith('tmp-'))
    const canPick = (Boolean(accountId) || Boolean(host)) && !unsaved && !busy
    return (
      <div key={index} className={styles.tabImageSlot}>
        <span className={styles.tabImageHead}>{`タブ${index + 1}「${tabName}」`}</span>
        <SaveErrorField names={["src","image?.src"]}><MediaSlot
          size="compact"
          fit="contain"
          previewActionsBelow
          title={`タブ${index + 1}の画像を追加`}
          previewAlt={image ? `タブ${index + 1}の画像: ${image.name}` : undefined}
          value={image?.src ?? null}
          accept="image/png,image/jpeg"
          maxBytes={CROP_SOURCE_MAX_BYTES}
          aspectRatio={`${dims.width} / ${dims.height}`}
          disabled={!canPick || Boolean(crop.open) || crop.working}
          removable={Boolean(image?.removable)}
          replaceLabel="選び直す"
          extraActions={crop.canAdjust(index) ? [{ label: '範囲を調整する', onClick: () => { if (canPick) crop.adjust(index) } }] : undefined}
          onFile={(file) => { if (canPick) void crop.start(index, file) }}
          onRemove={() => { if (canPick) { crop.forget(index); clearPendingImage(index) } }}
          onMediaPick={host || !accountId || !canPick ? undefined : () => { if (canPick) { setImagePickTarget(index); setMediaPickerOpen(true) } }}
        /></SaveErrorField>
        {unsaved ? <p className={styles.fieldHint}>下書きを保存すると、このタブの画像を入れられます。</p> : null}
        <SoftNotice crop={crop} index={index} />
        {imageOk === false ? (
          <p className={styles.fieldError} role="alert">
            大きさが合いません。{dims.width}×{dims.height}px の画像を選んでください。
          </p>
        ) : null}
      </div>
    )
  }

/** タブがあるときの「使う範囲を選ぶ」。タブの枠の並びの下に、カードの幅で出す。 */
export function renderTabCropPanel({ busy, crop, cropError, guidesFor, size, tabLabel }: { busy: boolean; crop: ImageCrop; cropError?: string | null; guidesFor: (index: number) => Guide[]; size: 'large' | 'compact'; tabLabel: (index: number) => string }) {
  if (!crop.open) return null
  return <ImageCropPanel crop={crop} dims={RICH_MENU_DIMENSIONS[size] ?? RICH_MENU_DIMENSIONS.large} guides={guidesFor(crop.open.index)} label={tabLabel(crop.open.index)} disabled={busy} error={cropError} />
}
