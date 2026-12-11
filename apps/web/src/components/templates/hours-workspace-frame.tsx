import type { ReactNode } from 'react'
import { PageFrame } from './page-frame'
import SettingsNavigation, { SettingsBody } from './settings-navigation'
import styles from './hours-workspace-frame.module.css'

export default function HoursWorkspaceFrame({ context, children, navigation }: { context: ReactNode; children: ReactNode; navigation?: ReactNode }) {
 return <div className={styles.workspace} data-google-hours-page><div className={styles.context}>{context}</div><div className={styles.board}><PageFrame kind={navigation ? "settings" : "list"} boardId="tYbl8" standalone>{navigation ? <SettingsBody><SettingsNavigation className={styles.settingsNav}>{navigation}</SettingsNavigation><div className={styles.settingsContent}>{children}</div></SettingsBody> : children}</PageFrame></div></div>
}
