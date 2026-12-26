import { COLLECT_SCREENS } from './screens/collect.js'
import { DELIVERY_SCREENS } from './screens/delivery.js'
import { STORE_SCREENS } from './screens/store.js'
import type { AiScreen } from './types.js'

export type { AiChoiceSource, AiField, AiScreen, AiValue, AiValues } from './types.js'
export { aiInputIsPast, checkAiInput, countAiFields, type AiCheckResult, type AiChoices } from './check.js'
export { describeAiScreen } from './describe.js'

/** 外の AI が欄を埋められる画面。リッチメニュー・お金・権限・鍵の画面は入れない。 */
export const AI_SCREENS: readonly AiScreen[] = [...STORE_SCREENS, ...DELIVERY_SCREENS, ...COLLECT_SCREENS]
