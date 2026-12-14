/** Flex の保存値を、題・本文の冒頭・ボタン数で読める1行にする。保存値は変更しない。 */
export function flexSummary(content: string, limit = 120): string {
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 120
  const clip = (text: string, budget = max): string => {
    if (text.length <= budget) return text
    if (budget < 1) return ''
    let prefix = ''
    for (const char of text) { if (prefix.length + char.length > budget - 1) break; prefix += char }
    return prefix + '…'
  }
  const invalid = () => clip('カード（内容を読み取れません）')
  let raw: unknown
  try { raw = JSON.parse(content) } catch { return invalid() }
  const record = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  let root = record(raw)
  let alt = ''
  for (let depth = 0; root && depth < 8; depth++) {
    if (!alt && typeof root.altText === 'string') alt = root.altText.replace(/\s+/g, ' ').trim()
    if (root.type === 'bubble' || root.type === 'carousel') break
    if (root.flexJson !== undefined) {
      try { root = record(typeof root.flexJson === 'string' ? JSON.parse(root.flexJson) : root.flexJson) } catch { return invalid() }
    } else if (root.type === 'flex' || (!root.type && record(root.contents))) root = record(root.contents)
    else return invalid()
  }
  if (!root || !['bubble', 'carousel'].includes(String(root.type))) return invalid()
  if (root.type === 'carousel' && (!Array.isArray(root.contents) || !root.contents.length || root.contents.some(card => record(card)?.type !== 'bubble'))) return invalid()
  const cards = root.type === 'carousel' ? root.contents as unknown[] : [root]
  const texts: string[] = []
  let buttons = 0
  let images = 0
  let visited = 0
  const walk = (node: unknown, depth = 0) => {
    if (depth > 40 || ++visited > 10000) return
    if (Array.isArray(node)) { for (const item of node) walk(item, depth + 1); return }
    const obj = record(node)
    if (!obj) return
    if (obj.type === 'button') { buttons++; return }
    if (obj.type === 'image') images++
    if (obj.type === 'text') {
      const rich = Array.isArray(obj.contents) ? obj.contents.map(span => record(span)?.text).filter(text => typeof text === 'string').join('') : ''
      const text = (rich || (typeof obj.text === 'string' ? obj.text : '')).replace(/\s+/g, ' ').trim()
      if (text && texts.length < 2) texts.push(text)
      return
    }
    // action の送信文・URL・説明以外の内部値は拾わない。
    for (const key of ['header', 'body', 'footer', 'hero', 'contents']) if (obj[key]) walk(obj[key], depth + 1)
  }
  walk(cards)
  const prefix = cards.length > 1 ? `カード${cards.length}枚：` : 'カード：'
  const suffix = [images ? `画像${images}枚` : '', buttons ? `ボタン${buttons}つ` : ''].filter(Boolean)
  const snippets = texts.length ? texts : alt ? [alt] : []
  const budget = Math.max(1, Math.floor((max - prefix.length - suffix.join('・').length - 4) / Math.max(1, snippets.length)))
  const parts = [...snippets.map(text => clip(text, budget)), ...suffix]
  return clip(parts.length ? prefix + parts.join('・') : 'カード（本文なし）')
}
