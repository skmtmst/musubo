'use client'

import MediaSlot, { type MediaSlotProps } from './media-slot'
import styles from './image-frame.module.css'

/**  mUGhx/symCA：画像の枠。取り込み・失敗・権限はMediaSlotを共有する。 */
export default function ImageFrame({ presentation, ...props }: Omit<MediaSlotProps, 'kind' | 'size' | 'aspectRatio'> & { presentation?: 'attachment' }) {
  return <div className={styles.frame} data-presentation={presentation}><MediaSlot {...props} kind="image" size="compact" controlsBelow={presentation !== 'attachment'} framePart="image-frame" aspectRatio={presentation === 'attachment' ? undefined : 'var(--tpl-image-frame-ratio)'} /></div>
}
