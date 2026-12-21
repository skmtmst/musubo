const RESULT_CHANNEL = 'musubo:instagram-connection-result'

type InstagramResult = { attemptId: string; result: 'connected' | 'failed'; code?: string }

function resultFrom(value: unknown): InstagramResult | undefined {
  if (typeof value !== 'object' || value === null) return
  const data = value as Partial<InstagramResult>
  if (typeof data.attemptId !== 'string' || !/^[a-f0-9]{64}$/.test(data.attemptId)) return
  if (data.result !== 'connected' && data.result !== 'failed') return
  return { attemptId: data.attemptId, result: data.result, code: typeof data.code === 'string' && /^[a-z_]{1,64}$/.test(data.code) ? data.code : undefined }
}

export function publishInstagramResult(params: Pick<URLSearchParams, 'get'>): void {
  const result = resultFrom({
    attemptId: params.get('instagram_attempt'),
    result: params.get('instagram'),
    code: params.get('instagram_code') ?? undefined,
  })
  if (!result) return
  if (typeof BroadcastChannel === 'function') {
    const channel = new BroadcastChannel(RESULT_CHANNEL)
    try {
      channel.postMessage(result)
    } finally {
      channel.close()
    }
    return
  }
  try {
    localStorage.setItem(RESULT_CHANNEL, JSON.stringify(result))
    localStorage.removeItem(RESULT_CHANNEL)
  } catch { /* The result stays visible in the Instagram return tab. */ }
}

export function subscribeToInstagramResult(onResult: (result: InstagramResult) => void): () => void {
  if (typeof BroadcastChannel === 'function') {
    const channel = new BroadcastChannel(RESULT_CHANNEL)
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const result = resultFrom(event.data)
      if (result) onResult(result)
    }
    return () => channel.close()
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key !== RESULT_CHANNEL || !event.newValue) return
    try {
      const result = resultFrom(JSON.parse(event.newValue))
      if (result) onResult(result)
    } catch { /* Ignore unrelated or malformed values. */ }
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}
