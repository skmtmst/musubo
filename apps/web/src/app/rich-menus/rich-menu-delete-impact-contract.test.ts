import path from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, expectTypeOf, test, vi } from 'vitest'
import { ApiError, api, fetchApi, type RichMenuDeleteImpact } from '../../lib/api'
import { audienceText, NOT_AVAILABLE } from '../../v8/rich-menus/delete-impact'
import {
  RICH_MENU_DELETE_IMPACT,
  RICH_MENU_DELETE_IMPACT_EMPTY,
  RICH_MENU_DELETE_IMPACT_ERROR,
} from '../../../../../scripts/visual-qa/fixtures.mjs'

function stubOk() {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ success: true, data: null }), { status: 200 }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

afterEach(() => vi.unstubAllGlobals())

describe('rich menu delete-impact handoff contract', () => {
  test('distinguishes available, partial, unavailable, and zero audience states and enforces nullable type contract', () => {
    expectTypeOf<RichMenuDeleteImpact['currentAudience']['value']>().toEqualTypeOf<number | null>()
    expectTypeOf<RichMenuDeleteImpact['currentAudience']['state']>().toEqualTypeOf<'available' | 'partial' | 'unavailable' | undefined>()
    expectTypeOf<RichMenuDeleteImpact['currentAudience']['reason']>().toEqualTypeOf<'preexisting_assignments_not_backfilled' | 'assignment_ledger_unavailable' | null>()

    // apps/web/tsconfig.json は *.test.ts を除外するため、Vitest 実行時にも TypeScript コンパイラで型契約を検査する。
    const pubDir = path.resolve(import.meta.dirname, '../../lib/api/types')
    const virtualFile = path.join(pubDir, '__rich-menu-delete-impact-type-check.ts')
    const virtualCode = `
      import type { RichMenuDeleteImpact } from './publication'
      type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never
      const checkValue: Exact<RichMenuDeleteImpact['currentAudience']['value'], number | null> = true
      const checkState: Exact<RichMenuDeleteImpact['currentAudience']['state'], 'available' | 'partial' | 'unavailable' | undefined> = true
      const checkReason: Exact<RichMenuDeleteImpact['currentAudience']['reason'], 'preexisting_assignments_not_backfilled' | 'assignment_ledger_unavailable' | null> = true
      export const verified = [checkValue, checkState, checkReason]
    `
    const options: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true,
    }
    const baseHost = ts.createCompilerHost(options)
    const host: ts.CompilerHost = {
      ...baseHost,
      fileExists: (fileName) => fileName === virtualFile || baseHost.fileExists(fileName),
      readFile: (fileName) => (fileName === virtualFile ? virtualCode : baseHost.readFile(fileName)),
      getSourceFile: (fileName, languageVersion) =>
        fileName === virtualFile
          ? ts.createSourceFile(fileName, virtualCode, languageVersion)
          : baseHost.getSourceFile(fileName, languageVersion),
    }
    const program = ts.createProgram([virtualFile], options, host)
    const diagnostics = program.getSemanticDiagnostics(program.getSourceFile(virtualFile))
    expect(diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([])

    const partial: RichMenuDeleteImpact['currentAudience'] = {
      value: 12,
      state: 'partial',
      reason: 'preexisting_assignments_not_backfilled',
    }
    const unavailable: RichMenuDeleteImpact['currentAudience'] = {
      value: null,
      state: 'unavailable',
      reason: 'assignment_ledger_unavailable',
    }
    const zero: RichMenuDeleteImpact['currentAudience'] = {
      value: 0,
      state: 'available',
      reason: null,
    }
    expect(audienceText(partial)).toContain('12')
    expect(audienceText(unavailable)).toBe(NOT_AVAILABLE)
    expect(audienceText(zero)).toBe('0 人')
  })

  test('reads impact from the delete-impact route of the same menu before deletion', async () => {
    const fetch = stubOk()
    await api.richMenuGroups.deleteImpact('group-1')
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit | undefined]
    expect(new URL(String(url), 'http://localhost').pathname).toBe('/api/rich-menu-groups/group-1/delete-impact')
    expect(init?.method ?? 'GET').toBe('GET')
  })

  test('deletes with a plain DELETE of the menu, without any force query', async () => {
    const fetch = stubOk()
    await api.richMenuGroups.delete('group-1')
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit | undefined]
    const parsed = new URL(String(url), 'http://localhost')
    expect(parsed.pathname).toBe('/api/rich-menu-groups/group-1')
    expect(parsed.search).toBe('')
    expect(parsed.searchParams.has('force')).toBe(false)
    expect(init?.method).toBe('DELETE')
  })

  test('keeps the fresh 409 impact available without showing its message directly', async () => {
    const impact = { currentAudience: { value: 3, reason: null }, references: [] }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: false, data: impact, error: {
      code: 'RICH_MENU_IN_USE', message: 'D1_ERROR: SELECT private_value FROM customer',
      requestId: 'ab9daa00-9761-40a9-a9ee-a2c21bbe62c0', fieldErrors: [],
    } }), { status: 409 })))
    const error = await fetchApi('/api/rich-menu-groups/group', { method: 'DELETE' }).catch(error => error)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 409, code: 'RICH_MENU_IN_USE', data: impact })
    expect(error.message).not.toMatch(/D1_ERROR|SELECT|private_value|customer/)
  })

  test('ships normal and zero-reference fixtures without inventing an audience count', () => {
    expect(RICH_MENU_DELETE_IMPACT.currentAudience.value).toEqual(expect.any(Number))
    expect(RICH_MENU_DELETE_IMPACT_EMPTY.currentAudience).toMatchObject({ value: null, reason: 'assignment_ledger_unavailable' })
    expect(RICH_MENU_DELETE_IMPACT_EMPTY.incomingSwitches).toEqual([])
    expect(RICH_MENU_DELETE_IMPACT_EMPTY.operationalReferences).toEqual([])
    expect(audienceText(RICH_MENU_DELETE_IMPACT_EMPTY.currentAudience as never)).toBe(NOT_AVAILABLE)
    expect(RICH_MENU_DELETE_IMPACT_ERROR).toMatchObject({ success: false })
  })
})
