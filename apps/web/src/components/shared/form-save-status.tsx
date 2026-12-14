import styles from './form-save-status.module.css'

export type FormSaveLocation = 'page-end' | 'sections' | 'comparison-table'
export function formSaveHelp(location: FormSaveLocation = 'page-end') {
  return location === 'sections' ? '変更した欄の保存ボタンで保存してください。' : location === 'comparison-table' ? '判断は比べの表のすぐ下の［判断を保存する］で保存します。' : '保存はページのいちばん下です。'
}
/** 1行分の場所は保ち、未保存のときだけ見出しの右に知らせる。 */
export function FormSaveStatus({ dirty, location = 'page-end' }: { dirty: boolean; location?: FormSaveLocation }) {
  const text = `未保存の変更があります・${location === 'sections' ? '変更した欄で保存' : location === 'comparison-table' ? '比べの表の下で判断を保存' : '保存はページのいちばん下'}`
  return <span className={`${styles.status} text-caption`} data-form-save-status data-dirty={dirty} role="status" aria-label={text} aria-hidden={!dirty} title={dirty ? text : undefined}>{text}</span>
}
