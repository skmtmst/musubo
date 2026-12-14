/** 長い見本の文章・URL・タグを作り、識別子と状態は保つ。 */
const LONG_TEXT_KEYS = new Set(['displayName', 'name', 'title', 'description', 'realName', 'content', 'label', 'subject'])
const LONG_URL_KEYS = new Set(['url', 'originalUrl', 'linkUrl'])
export function lengthen(value, key = '') {
  if (Array.isArray(value)) {
    const items = value.map((v) => lengthen(v))
    if (key === 'tags' && items.length > 0 && items.length < 10) {
      return Array.from({ length: 10 }, (_, i) => {
        const base = items[i % items.length]
        return typeof base === 'object' && base ? { ...base, id: `${base.id ?? 'tag'}-long-${i}` } : base
      })
    }
    return items
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, lengthen(v, k)]))
  }
  if (typeof value === 'string') {
    if (LONG_TEXT_KEYS.has(key) && value.length > 0 && value.length <= 40) return `${value}（とても長い名前のサンプルです・全角で三十文字を超えます）`
    if (LONG_URL_KEYS.has(key) && /^https?:\/\//.test(value)) return `${value}${value.includes('?') ? '&' : '?'}utm_source=line&utm_medium=message&utm_campaign=autumn-new-products-2026-very-long-campaign-name`
  }
  return value
}
