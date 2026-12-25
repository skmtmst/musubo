import { PRESSABLE } from './surroundings'

export interface PressedElement {
  label: string
  /** 囲んでいる窓や欄の題。同じ文字のボタンを見分ける手がかり。 */
  around: string[]
  /** 管理画面の別の画面を開くリンクなら、その道。 */
  opens: string | null
}

const LONGEST_LABEL = 60

function wordsOf(element: Element): string {
  const text = element.getAttribute('aria-label') || element.textContent || element.getAttribute('title') || element.getAttribute('placeholder') || ''
  return text.replace(/\s+/g, ' ').trim()
}

function labelOf(element: Element): string {
  const own = wordsOf(element)
  if (own) return own
  // スイッチや入力欄は、となりの見出しが名前になる。
  const id = element.getAttribute('id')
  const caption = element.closest('label') ?? (id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null)
  return caption ? wordsOf(caption) : ''
}

function headingsAround(element: Element): string[] {
  const headings: string[] = []
  for (let box = element.closest('[role="dialog"], [role="alertdialog"], section, form, main'); box; box = box.parentElement?.closest('[role="dialog"], [role="alertdialog"], section, form, main') ?? null) {
    const heading = box.getAttribute('aria-label') || box.querySelector('h1, h2, h3')?.textContent?.trim()
    if (heading) headings.push(heading)
  }
  const tab = document.querySelector('main [role="tab"][aria-selected="true"]')?.textContent?.trim()
  return tab ? [...headings, tab] : headings
}

/** 同じ管理画面の中で、別の画面を開くリンクだけ。メール・電話・外のページ・別のタブは入れない。 */
function screenOpenedBy(element: Element): string | null {
  if (!(element instanceof HTMLAnchorElement) || !element.href || element.hasAttribute('download')) return null
  if (element.target && element.target !== '_self') return null
  const { origin, pathname } = new URL(element.href, window.location.href)
  return origin === window.location.origin && pathname !== window.location.pathname ? pathname : null
}

export function pressableOf(element: Element | null): Element | null {
  return element?.closest(PRESSABLE) ?? null
}

export function describePressed(element: Element): PressedElement {
  return {
    label: labelOf(element).slice(0, LONGEST_LABEL),
    around: headingsAround(element),
    opens: screenOpenedBy(element),
  }
}
