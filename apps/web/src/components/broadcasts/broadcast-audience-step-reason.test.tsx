// @vitest-environment happy-dom
/*
 * 送る相手の段には、押せない項目を置かない。人数が出せない時は、
 * 直せる人には数え直し、直せない人には理由だけを出す。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

import { BroadcastAudienceStep } from './broadcast-audience-step'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root | null = null

afterEach(() => {
  if (root) {
    act(() => root!.unmount())
    root = null
  }
  host?.remove()
})

async function mount(over: Partial<React.ComponentProps<typeof BroadcastAudienceStep>> = {}) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <BroadcastAudienceStep
        audienceDisplayCount={null}
        audienceNotice={null}
        condition={null}
        excludeTagId=""
        exclusionNote={null}
        onRetryTags={undefined}
        openConditionDialog={() => {}}
        preflight={null}
        preflightStatus="idle"
        runPreflight={async () => {}}
        scenarioId=""
        scenarios={[]}
        scenariosStatus="ready"
        selectedAccountId="acc-1"
        setCondition={() => {}}
        setExcludeTagId={() => {}}
        setScenarioId={() => {}}
        setTagId={() => {}}
        setTargetMode={() => {}}
        shows={() => true}
        tagId=""
        tags={[]}
        tagsStatus="ready"
        targetMode="all"
        preflightForbidden={false}
        {...over}
      />,
    )
  })
}

describe('送る相手の段', () => {
  it('押せない項目を置かず、除くタグは選べる', async () => {
    await mount()
    expect(host.querySelector('input:disabled')).toBeNull()
    expect(host.querySelector('[aria-label="除くタグ"]')).not.toBeNull()
  })

  it('数えられなかった時は、もう一度数えるを押せる', async () => {
    const runPreflight = vi.fn(async () => {})
    await mount({ preflightStatus: 'error', runPreflight })
    const again = [...host.querySelectorAll('button')].find((button) => button.textContent === 'もう一度数える')!
    await act(async () => { again.click() })
    expect(runPreflight).toHaveBeenCalledTimes(1)
  })

  it('人数を見る権限が無い時は、押しても直らないボタンを出さずに理由を出す', async () => {
    await mount({ preflightStatus: 'error', preflightForbidden: true })
    expect(host.textContent).toContain('人数は、送る権限のある人に見えます')
    expect([...host.querySelectorAll('button')].some((button) => button.textContent === 'もう一度数える')).toBe(false)
  })
})
