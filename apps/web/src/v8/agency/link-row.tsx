import CopyTextButton from '@/components/shared/copy-text-button'
import { TextField } from '@/components/shared/text-field'
import styles from './agency.module.css'

export default function LinkRow({ link }: { link: string }) {
  return <div className={styles.link}>
    <TextField aria-label="登録リンク" value={link} readOnly onFocus={(event) => event.currentTarget.select()} />
    <CopyTextButton value={link} label="リンクをコピー" aria-label="登録リンクをコピー" variant="secondary" />
  </div>
}
