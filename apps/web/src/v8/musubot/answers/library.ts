import type { ButtonAnswer, ButtonSource, QuestionAnswer, UnexplainedButton } from './answer-types'
import { AnswerFinder } from './finder'
import buttonScreens from './data/button-screens.json'

export interface QuestionLibrary {
  rows: QuestionAnswer[]
  finder: AnswerFinder
}

/** 読めなかった時は控えを捨て、次に聞かれた時にもう一度読む。 */
function remember<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  const kept = cache.get(key)
  if (kept) return kept
  const loading = load().catch((error: unknown) => {
    cache.delete(key)
    throw error
  })
  cache.set(key, loading)
  return loading
}

const questionCache = new Map<string, Promise<QuestionLibrary>>()
const buttonCache = new Map<string, Promise<ButtonSource[]>>()

/** 回答は、むすぼんを開くまで読み込まない（ふだんの画面を重くしない）。 */
export function loadQuestions(): Promise<QuestionLibrary> {
  return remember(questionCache, 'questions', async () => {
    const rows = (await import('./data/questions.json')).default as QuestionAnswer[]
    return { rows, finder: new AnswerFinder(rows) }
  })
}

const groupsByScreen: Record<string, string[] | undefined> = buttonScreens

function loadGroup(name: string): Promise<ButtonSource[]> {
  return remember(buttonCache, name, async () => {
    const group = (await import(`./data/buttons/${name}.json`)).default as { sources: ButtonSource[] }
    return group.sources
  })
}

const unexplainedCache = new Map<string, Promise<UnexplainedButton[]>>()

function loadUnexplained(): Promise<UnexplainedButton[]> {
  return remember(unexplainedCache, 'unexplained', async () => (await import('./data/unexplained-buttons.json')).default as UnexplainedButton[])
}

export interface ScreenButtons {
  explained: ButtonAnswer[]
  unexplained: UnexplainedButton[]
}

const appearsOn = (screens: string[] | '*', screen: string) => screens === '*' || screens.includes(screen)

/** いまの画面に出るボタンの説明だけを読む。 */
export async function loadScreenButtons(screen: string): Promise<ScreenButtons> {
  const names = new Set([...(groupsByScreen[screen] ?? []), ...(groupsByScreen['*'] ?? [])])
  const [unexplained, ...groups] = await Promise.all([loadUnexplained(), ...[...names].map(loadGroup)])
  const explained = groups.flat()
    .filter((source) => appearsOn(source.screens, screen))
    // その画面だけの説明を、全画面共通の説明より先に見る。
    .sort((a, b) => Number(a.screens === '*') - Number(b.screens === '*'))
    .flatMap((source) => source.buttons)
  return { explained, unexplained: unexplained.filter((button) => appearsOn(button.screens, screen)) }
}
