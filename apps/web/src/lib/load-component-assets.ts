import { flushSync } from 'react-dom'

type StyleLoader = (href: string) => Promise<void>
type StyleRuntime = typeof globalThis & { _N_E_STYLE_LOAD?: StyleLoader }

function styleSource(href: string): string {
  return href + (process.env.NEXT_DEPLOYMENT_ID ? `?dpl=${process.env.NEXT_DEPLOYMENT_ID}` : '')
}

function loadStyle(href: string, requested?: HTMLLinkElement): Promise<void> {
  const source = styleSource(href)
  const url = new URL(source, document.baseURI).href
  const existing = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].find(link => link.href === url && link.sheet)
  if (existing) return Promise.resolve()
  const link = requested ?? document.createElement('link')
  // Webpackの受け口はPromiseの完了時に呼ばれる。DOMの通知との二重呼出しを防ぐ。
  link.onload = null
  link.onerror = null
  return new Promise<void>((resolve, reject) => {
    let applying = false
    const cleanup = () => { clearTimeout(timer); link.removeEventListener('load', ready); link.removeEventListener('error', failed) }
    const ready = () => {
      if (!applying) { applying = true; link.removeAttribute('as'); link.rel = 'stylesheet'; return }
      cleanup()
      resolve()
    }
    const failed = () => { cleanup(); if (!requested) link.remove(); reject(new Error('Component stylesheet could not be loaded')) }
    const timer = setTimeout(failed, 12000)
    link.addEventListener('load', ready)
    link.addEventListener('error', failed)
    // 読込中のstylesheetをWebpackが「取得済み」と誤認しないよう、まず先読みする。
    link.rel = 'preload'
    link.as = 'style'
    link.href = source
    document.head.append(link)
  })
}

/** NextのCSS登録は取得前に解決するため、先に読み終えてから登録する。 */
export function loadComponentAssets<T>(loader: () => Promise<T>, options: { cssFailure?: 'reject' } = {}): Promise<T> {
  const runtime = globalThis as StyleRuntime
  const original = runtime._N_E_STYLE_LOAD
  if (!original || typeof document === 'undefined') return loader()
  const create = document.createElement
  const descriptor = Object.getOwnPropertyDescriptor(document, 'createElement')
  const links: HTMLLinkElement[] = []
  // Webpack自身のlinkを使うことで、失敗時の除去と再試行も元の経路で完了する。
  document.createElement = new Proxy(create, { apply(target, receiver, args) {
    const element = Reflect.apply(target, receiver, args) as HTMLElement
    if (element instanceof HTMLLinkElement) links.push(element)
    return element
  } })
  runtime._N_E_STYLE_LOAD = href => {
    const url = new URL(href, document.baseURI)
    const link = links.findLast(candidate => candidate.rel === 'stylesheet' && new URL(candidate.href).pathname === url.pathname)
    return loadStyle(href, link).then(() => original(href), error => {
      if (options.cssFailure === 'reject') throw error
      link?.remove()
      // CSS待ちを緊急の描画で渡し、入力の確定を再び保留しない。
      const result = flushSync(() => original(href))
      // 期限を超えたCSSは取得失敗として通知する。遅れて取得できればCSS自体は適用される。
      const source = new URL(styleSource(href), document.baseURI).href
      for (const stylesheet of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"],link[rel="preload"][as="style"]')) {
        if (stylesheet.href === source && !stylesheet.sheet) stylesheet.dispatchEvent(new Event('error'))
      }
      return result
    })
  }
  // importはこの同期呼出し中に資産を要求する。非同期の処理へ差し替えを残さない。
  try { return loader() }
  catch (error) { return Promise.reject(error) }
  finally {
    runtime._N_E_STYLE_LOAD = original
    if (descriptor) Object.defineProperty(document, 'createElement', descriptor)
    else delete (document as Partial<Document>).createElement
  }
}
