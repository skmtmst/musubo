import type { ServerResponse } from 'node:http'

type InboxMockResponse = Pick<ServerResponse, 'setHeader' | 'writeHead'>

export function writeInboxMockResponse(
  response: InboxMockResponse,
  result: { status: number; body: unknown } | null | undefined,
): boolean

export function respondToInboxOrPreflight(
  method: string,
  url: URL,
  response: InboxMockResponse,
): boolean
