export class HqMediaError extends Error {
  constructor(readonly code: string, readonly status: 400 | 404 | 409 | 422, message: string, readonly fields: string[] = []) { super(message); }
}
