// @vitest-environment happy-dom
import { render, screen, cleanup } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import Step1Precheck from './step1-precheck'
import { toV06CheckRows } from './check-rows'
import type { LineAccountConnectData } from '@/lib/api'
afterEach(cleanup)
it('事前確認は最初の質問だけを出し、手順の一覧や補足の説明を並べない', () => {
  render(<Step1Precheck draftRestored={false} onCloseDraftNotice={()=>{}} precheckAt="q1" precheck={{}} onAnswer={()=>{}} acks={{}} onToggleAck={()=>{}} />)
  expect(screen.getAllByRole('group')).toHaveLength(1)
  expect(screen.getByRole('heading', { name: 'お店のLINE公式アカウントはありますか？' })).toBeTruthy()
  expect(screen.queryByText(/この5段でやること/)).toBeNull()
})
it('Webhookをオンにする手順の場所を正しく案内する', () => {
  const connection = {steps:[1,2,3,4,5].map(order=>({order,state:order===3?'failed':'passed',message:''})), verification:{tokenOk:true,loginOk:true,sameProvider:true,webhook:{active:false}}} as unknown as LineAccountConnectData
  const row=toV06CheckRows(connection,{running:false,cursor:5}).find(row=>row.key==='webhook')!
  expect(row.phase).toBe('error')
  expect(row.detail).toContain('LINE Developers で「Webhook の利用」がオフです')
  expect(row.detail).not.toMatch(/[上下]の案内/)
})
