import { duplicatedMessage } from '@/components/shared/duplicate-request'

/** 複製できた時の知らせ。公開した内容から作った時は、下書きができたことを伝える。 */
export const reminderDuplicatedMessage = (copied: { copiedFrom?: 'draft' | 'published'; folderCleared: boolean }): string =>
  duplicatedMessage(copied.copiedFrom === 'published' ? '公開した内容を写して、下書きを作りました' : '複製しました', copied.folderCleared)
