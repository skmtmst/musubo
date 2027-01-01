'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PREVIEW_READY } from '@line-crm/shared'
import styles from './customer-booking-preview.module.css'

/**
 * 本物のお客さまの画面を、通信できない枠の中で動かす。スマホの枠（LiffPhoneFrame）の中に置く。
 * 渡す内容が変わったら、枠を作り直さずに送り直す。
 */
export default function CustomerPreviewFrame({ payload, title, onMessage }: {
  payload: object
  title: string
  /** この枠の中からの知らせだけを受ける。 */
  onMessage?: (data: unknown) => void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const loaded = useRef(false)
  const latest = useRef({ payload, onMessage })
  latest.current = { payload, onMessage }
  const [size, setSize] = useState({ width: 310, height: 0 })
  useLayoutEffect(() => {
    const node = viewport.current
    if (!node) return
    const measure = () => setSize({ width: node.clientWidth || 310, height: node.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const send = useCallback(() => {
    loaded.current = true
    frame.current?.contentWindow?.postMessage(latest.current.payload, '*')
  }, [])
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.origin !== 'null' || event.source !== frame.current?.contentWindow) return
      if (event.data?.type === PREVIEW_READY) send()
      else latest.current.onMessage?.(event.data)
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [send])
  useEffect(() => { if (loaded.current) send() }, [payload, send])
  const scale = size.width / 390
  return <div ref={viewport} className={styles.viewport}>
    <iframe ref={frame} onLoad={send} title={title} src="/customer-booking-preview/index.html" sandbox="allow-scripts" className={styles.frame}
      style={{ width: 390, height: Math.ceil(size.height / scale), transform: `scale(${scale})` }} />
  </div>
}
