/** 撮影用の応答に必要なHTTP出力だけを受ける。 */
export interface InboxMockResponse {
  setHeader(name: string, value: string): unknown
  writeHead(status: number): { end(body?: string): unknown }
}

export function writeInboxMockResponse(
  response: InboxMockResponse,
  result: { status: number; body: unknown } | null | undefined,
): boolean

export function respondToInboxOrPreflight(
  method: string,
  url: URL,
  response: InboxMockResponse,
): boolean
