'use client'

import { useEffect, useRef } from 'react'
import { registerStepUpHost } from '@/lib/api/transport/step-up-window'
import { useStepUpGate } from './step-up-prompt'

/** 自分の窓を持たない操作（CSV の書き出しや一括配信など）のための、共通の本人確認の窓。 */
export default function StepUpHost() {
  const { gate, prompt } = useStepUpGate()
  const latest = useRef(gate)
  latest.current = gate
  useEffect(() => registerStepUpHost((purpose, action) => latest.current(purpose, action)), [])
  return prompt
}
