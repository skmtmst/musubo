import type { ReactNode } from 'react'
import { PageFrame } from './page-frame'
import SettingsNavigation, { SettingsBody } from './settings-navigation'
import styles from './hours-workspace-frame.module.css'

export default function HoursWorkspaceFrame({ context, heading, children, navigation }: { context?: ReactNode; heading?: ReactNode; children: ReactNode; navigation?: ReactNode }) {
 return <div className={styles.workspace} data-google-hours-page><div className={styles.board}><PageFrame kind={navigation ? "settings" : "list"} boardId="tYbl8" standalone>{heading}{!heading && context ? <div className={styles.context}>{context}</div> : null}{navigation ? <SettingsBody><SettingsNavigation>{navigation}</SettingsNavigation><div className={styles.settingsContent} data-template-region="content">{children}</div></SettingsBody> : children}</PageFrame></div></div>
}
