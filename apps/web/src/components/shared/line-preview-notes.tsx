import type { ReactNode } from 'react'
import styles from './line-preview-notes.module.css'

export interface LinePreviewNote { id: string; text: string }

/** スマホの見本と、その下に並べる読み方の文。見本の幅はそのまま、文は長くても折り返して全部出す。 */
export default function LinePreviewNotes({ children, notes }: { children: ReactNode; notes: LinePreviewNote[] }) {
  return <div className={styles.stack}>
    {children}
    {notes.map(note => <p key={note.id} className={styles.note} data-line-preview-note={note.id}>{note.text}</p>)}
  </div>
}
