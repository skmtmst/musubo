import { ChevronUp, X } from 'lucide-react'
import Button from '@/components/shared/button'
import IconButton from '@/components/shared/icon-button'
import styles from './musubot.module.css'
import { SmallFace } from './small-face'

/** 小さくたたんだ会話。画面を見ながら進められるよう、続きは残したまま場所を空ける。 */
export function FoldedBar({ onOpen, onClose }: { onOpen: () => void; onClose: () => void }) {
  return (
    <section className={styles.folded} aria-label="たたんだむすぼんとの会話">
      <Button variant="text" textTone="ink" className={styles.foldedOpen} onClick={onOpen}>
        <SmallFace />
        <span>会話の続きを開く</span>
        <ChevronUp aria-hidden="true" className={styles.icon} />
      </Button>
      <IconButton variant="plain" aria-label="会話を閉じる" onClick={onClose}><X aria-hidden="true" /></IconButton>
    </section>
  )
}
