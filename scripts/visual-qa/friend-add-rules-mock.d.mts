export function friendAddRuleWriteMock(
  method: string,
  pathname: string,
  query: URLSearchParams,
  publishFixture: Record<string, unknown>,
): Record<string, unknown> | null

export function friendAddRuleReadMock(
  pathname: string,
  rules: ReadonlyArray<{ id: string; [key: string]: unknown }>,
  options: Record<string, unknown>,
): Record<string, unknown> | null
