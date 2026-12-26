'use client'

import { useEffect, useState, type Attributes, type ComponentType } from 'react'
import { loadComponentAssets } from '@/lib/load-component-assets'

type Loaded<P> = ComponentType<P> | { default: ComponentType<P> }
type Options = { loading?: ComponentType; ssr?: boolean; cssFailure?: 'reject' }

/** コードと付随CSSを描画の外で読み終え、入力の描画を止めずに表示する。 */
export default function deferredComponent<P = Record<string, never>>(loader: () => Promise<Loaded<P>>, options: Options = {}): ComponentType<P> {
  let cached: ComponentType<P> | null = null
  let pending: Promise<ComponentType<P>> | null = null
  const load = () => pending ??= loadComponentAssets(loader, options).then(module => {
    cached = 'default' in module ? module.default : module
    return cached
  }).catch(error => { pending = null; throw error })

  return function DeferredComponent(props: P) {
    const [Component, setComponent] = useState(() => cached)
    const [failure, setFailure] = useState<{ error: unknown } | null>(null)
    useEffect(() => {
      let active = true
      if (cached) setComponent(() => cached)
      else void load().then(loaded => { if (active) setComponent(() => loaded) }, error => { if (active) setFailure({ error }) })
      return () => { active = false }
    }, [])
    if (failure) throw failure.error
    if (Component) return <Component {...props as P & Attributes} />
    const Loading = options.loading
    return Loading ? <Loading /> : null
  }
}
