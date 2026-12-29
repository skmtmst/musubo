import { useEffect, useRef, useState } from 'react'
import type { DeliveryOrderSummary } from '@/lib/restaurant-delivery-api'

const KEY = 'musubo:delivery-sound'
const CHANGED = 'musubo:delivery-sound-changed'
const read = () => { try { return localStorage.getItem(KEY) === 'on' } catch { return false } }
let audio: AudioContext | null = null

/** 高い音を2回（新しい注文）、低い音を1回（配達パートナーが着いた）。 */
export function playSound(kind: 'new' | 'arrived') {
  try {
    audio ??= new AudioContext()
    void audio.resume()
    const now = audio.currentTime
    const tones: Array<[number, number]> = kind === 'new' ? [[880, 0], [1175, 0.25], [880, 0.6], [1175, 0.85]] : [[587, 0], [587, 0.35]]
    for (const [hz, at] of tones) {
      const tone = audio.createOscillator(); const gain = audio.createGain()
      tone.frequency.value = hz
      gain.gain.setValueAtTime(0.3, now + at); gain.gain.exponentialRampToValueAtTime(0.001, now + at + 0.22)
      tone.connect(gain).connect(audio.destination); tone.start(now + at); tone.stop(now + at + 0.24)
    }
  } catch { /* 音が出せない端末では、画面の知らせだけにする。 */ }
}

/** この端末で音を鳴らすか。ブラウザーの決まりで、一度は人が押さないと鳴らせない。 */
export function useSoundOn(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(true)
  useEffect(() => { const load = () => setOn(read()); load(); window.addEventListener(CHANGED, load); return () => window.removeEventListener(CHANGED, load) }, [])
  return [on, (next) => { try { localStorage.setItem(KEY, next ? 'on' : 'off') } catch { /* 残せない時は、この画面の間だけ。 */ } setOn(next); window.dispatchEvent(new Event(CHANGED)); if (next) playSound('new') }]
}

/** 前に読んだ時から増えた新着と、着いた配達パートナーを音で知らせる。 */
export function useOrderSound(orders: DeliveryOrderSummary[], enabled: boolean) {
  const known = useRef<Set<string> | null>(null)
  useEffect(() => {
    const keys = orders.flatMap((order) => [...(order.status === 'new' ? [`new:${order.id}`] : []), ...(order.courier?.stage === 'at_store' ? [`arrived:${order.id}`] : [])])
    const before = known.current
    known.current = new Set([...(before ?? []), ...keys])
    if (!enabled || !before) return
    const added = keys.filter((key) => !before.has(key))
    if (added.some((key) => key.startsWith('new:'))) playSound('new')
    else if (added.length > 0) playSound('arrived')
  }, [orders, enabled])
}
