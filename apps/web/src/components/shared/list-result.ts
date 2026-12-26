/** 一覧の返事が `{ success: true, data: [...] }` の形か。成功の印があっても配列でなければ、読めなかった時と同じに扱う。 */
export const isListResult = (value: unknown): value is { success: true; data: unknown[] } =>
  typeof value === 'object' && value !== null && (value as { success?: unknown }).success === true && Array.isArray((value as { data?: unknown }).data)
