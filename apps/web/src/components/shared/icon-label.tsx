import type { ComponentType, CSSProperties, ReactNode } from 'react'
import styles from './icon-label.module.css'

/** 小さな印＋文字（種類・所属など）。通常は灰色の印、フォルダの所属はiconColorで印だけに色を付ける。 */
export default function IconLabel({ icon: Icon, children, 'aria-label': ariaLabel, iconColor }: {
  icon: ComponentType<{ size?: number; className?: string; 'aria-hidden'?: boolean | 'true' }>
  iconColor?: string
  children: ReactNode
  'aria-label'?: string
}) {
  return <span className={styles.label} aria-label={ariaLabel} data-icon-label="" style={iconColor ? { '--icon-label-color': iconColor } as CSSProperties : undefined}><Icon size={14} aria-hidden="true" className={styles.icon} />{children}</span>
}
