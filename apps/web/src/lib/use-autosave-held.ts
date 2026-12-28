import { useSyncExternalStore } from 'react'
import { isAutosaveHeld, subscribeAutosaveHold } from '@/lib/api/transport/mutation-gate'

/** AI が入れた内容を、人が最初に保存するまで自動で残さないための合図。ふだんは偽。 */
export const useAutosaveHeld = (): boolean => useSyncExternalStore(subscribeAutosaveHold, isAutosaveHeld, () => false)
