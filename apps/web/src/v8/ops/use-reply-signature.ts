'use client'

import { useCallback, useEffect, useState } from 'react'
import { api, type OpsReplySignature } from '@/lib/api'
import { opsCall } from '@/components/ops/ops-ui'

/** 署名の中で、送る人の名前に置き換わる印。 */
export const SENDER_MARK = '{担当者名}'
export const SIGNATURE_MAX = 1000
/** 送る文の長さの上限（署名を含む）。 */
export const REPLY_MAX = 4000
export const SIGNATURE_SAMPLE = `――――――――――\nmusubo（ムスボ）\n担当：${SENDER_MARK}\nメール：contact@musubo.jp\nhttps://musubo.jp/\n――――――――――`

export const fillSignature = (text: string, senderName: string): string => text.split(SENDER_MARK).join(senderName).trim()
export const withSignature = (body: string, signature: string): string => signature ? `${body.trimEnd()}\n\n${signature}` : body

/** 新規のお客さまへの返信に付ける署名。運営で1つ。 */
export function useReplySignature(enabled: boolean) {
  const [value, setValue] = useState<OpsReplySignature | null>(null)
  const [failed, setFailed] = useState(false)
  const load = useCallback(async () => {
    setFailed(false)
    const res = await opsCall(api.ops.support.signature())
    if (res.success) setValue(res.data)
    else { setValue(null); setFailed(true) }
  }, [])
  useEffect(() => { if (enabled) void load() }, [enabled, load])
  return { value, failed, load, setValue, text: value ? fillSignature(value.text, value.senderName) : '' }
}
