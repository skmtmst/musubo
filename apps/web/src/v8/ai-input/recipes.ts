import type { AiInputRecipe } from './recipe'
import { COLLECT_RECIPES } from './screens/collect'
import { DELIVERY_RECIPES } from './screens/delivery'
import { STORE_RECIPES } from './screens/store'

export const AI_INPUT_RECIPES: Record<string, AiInputRecipe> = { ...STORE_RECIPES, ...DELIVERY_RECIPES, ...COLLECT_RECIPES }
